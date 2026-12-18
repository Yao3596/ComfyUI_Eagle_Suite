"""Exercise skill payloads without using credentials, a real model or the user's library."""

import base64
import hashlib
import io
import json
from unittest.mock import Mock

import pytest
import torch
from PIL import Image

import test_regressions  # Register the isolated package with the installed ComfyUI runtime.
from comfy_execution.validation import validate_node_input
from eagle_suite_test_package.eagle_suite import api_model_loader as api
from eagle_suite_test_package.eagle_suite import local_llm_node as local
from eagle_suite_test_package.eagle_suite import prompt_format
from eagle_suite_test_package.eagle_suite.director_skill_node import EagleDirectorSkillNode
from eagle_suite_test_package.eagle_suite.execution_isolation import make_prompt_filter
from eagle_suite_test_package.eagle_suite.h3_director_node import _OFFICIAL_H3_SKILL_REF

SKILL = ("## Framing\n\n> id: test-one | tasks: shots\n\n---\nname: framing\n---\n"
         "描述主体 {x|y} 与光线。\n\n---\n\n## Color\n\nKeep the color names exact.")
API = api.EagleAPIUnifiedNode
LOCAL = local.EagleLocalLLMNode
SERVER = local.EagleLocalLLMServerNode
BACKENDS = ("api", "server", "transformers", "llama.cpp", "qwen_model")
ANSWER = {"choices": [{"message": {"content": "A blue cup."}}]}


def test_library_can_feed_multiple_consumers_without_changing_existing_output():
    node = EagleDirectorSkillNode()
    assert node.RETURN_NAMES == ("director_skill", "any")
    assert node.RETURN_TYPES == ("STRING", "*")
    assert validate_node_input(node.RETURN_TYPES[1], "CUSTOM_TEXT")
    assert validate_node_input(node.RETURN_TYPES[1], "QWEN_TE_SKILL")
    text, generic = node.process(SKILL, ui_state='{"private": "not for the model"}')
    assert text == generic == SKILL
    assert node.process() == ("", "")


def te_input(text, index=1):
    payload = {"prompt": {
        "skills": {"class_type": "EagleDirectorSkillNode", "inputs": {"director_skill": text}},
        "te": {"class_type": "QwenTE_ImageInfer", "inputs": {"skill加载器": ["skills", index]}},
    }}
    result = make_prompt_filter({"EagleDirectorSkillNode": EagleDirectorSkillNode})(payload)["prompt"]
    assert set(result) <= {"skills", "te"}
    return result["te"]["inputs"].get("skill加载器")


def test_inline_skill_matches_te_contract_including_legacy_workflows():
    qwen = te_input(SKILL)
    assert te_input(SKILL, 2) == qwen
    assert qwen["selected"] == "" and qwen["skills"] == []
    inline = qwen["inline_file"]
    assert inline["content"] == SKILL and inline["name"].endswith(".md")
    assert inline["id"] == hashlib.sha256((inline["name"] + "\0" + SKILL).encode()).hexdigest()[:16]
    assert inline["id"] != te_input(SKILL + "!")["inline_file"]["id"]
    assert te_input("") is None and te_input(" \n") is None


@pytest.mark.parametrize("kind", ["QwenTE_ImageInfer", "QwenTE_MultiTurnChat"])
def test_wildcard_routes_only_te_skill_links_without_mutating_graph(kind):
    filter_prompt = make_prompt_filter({"EagleDirectorSkillNode": EagleDirectorSkillNode})
    payload = {"prompt": {
        "skills": {"class_type": "EagleDirectorSkillNode", "inputs": {"director_skill": SKILL}},
        "te": {"class_type": kind, "inputs": {"skill加载器": ["skills", 1], "提示词": ["skills", 1]}},
        "other": {"class_type": "Custom", "inputs": {"skill加载器": ["skills", 1]}},
        "loader": {"class_type": "Custom", "inputs": {}},
        "native": {"class_type": kind, "inputs": {"skill加载器": ["loader", 1]}},
    }}
    result = filter_prompt(payload)["prompt"]
    assert result["te"]["inputs"] == {"skill加载器": te_input(SKILL), "提示词": ["skills", 1]}
    assert result["other"]["inputs"]["skill加载器"] == ["skills", 1]
    assert result["native"]["inputs"]["skill加载器"] == ["loader", 1]
    assert payload["prompt"]["te"]["inputs"]["skill加载器"] == ["skills", 1]
    assert filter_prompt({"prompt": result})["prompt"] == result


@pytest.mark.parametrize("node", (API, LOCAL, SERVER))
def test_skill_socket_is_optional_and_appended_after_the_original_ports(node):
    fields = node.INPUT_TYPES()
    assert "director_skill" not in fields["required"]
    assert list(fields["optional"])[-2:] == ["image_9", "director_skill"]
    kind, attrs = fields["optional"]["director_skill"]
    assert kind == "STRING" and attrs["forceInput"]
    assert node.RETURN_NAMES[:3] == ("输出结果", "状态信息", "对话历史")


@pytest.fixture
def invoke(monkeypatch):
    monkeypatch.setattr(api, "_load_config", lambda: {})
    monkeypatch.setattr(api, "_save_api_config", Mock())
    monkeypatch.setattr(api._cfg, "get_profile", lambda *_: {})
    monkeypatch.setattr(local, "_scan_local_models", lambda: [])

    def run(backend, **extra):
        node = (API if backend == "api" else SERVER if backend == "server" else LOCAL)()
        args = {name: spec[1]["default"] for name, spec in node.INPUT_TYPES()["required"].items()}
        args.update(system_template="custom", system_prompt="Base instructions.", user_prompt="Describe the cup.",
                    history=json.dumps([{"role": "user", "content": "Earlier question"}]))
        if backend in ("api", "server"):
            node._request = Mock(return_value=(True, ANSWER, "", 0.1))
            if backend == "api":
                args.update(api_config=("fixture", "https://example.invalid/v1", "fixture-llm"))
            else:
                args.update(model="fixture-llm")
        elif backend == "transformers":
            processor = Mock()
            processor.apply_chat_template.return_value = "fixture chat"
            processor.return_value = {"input_ids": torch.tensor([[1, 2]])}
            processor.batch_decode.return_value = ["A blue cup."]
            generator = Mock(device=torch.device("cpu"), spec=["generate", "device"])
            generator.generate.return_value = torch.tensor([[1, 2, 3]])
            args["model"] = {"model": generator, "processor": processor}
        else:
            llm = Mock()
            llm.create_chat_completion.return_value = ANSWER
            if backend == "qwen_model":
                args["qwen_model"] = Mock(llm=llm, path="fixture.gguf", settings={})
            else:
                args["model"] = {"backend": "llama.cpp", "llm": llm}
        result = node.process(**{**args, **extra})
        assert result[0] == "A blue cup.", result[1]
        if backend in ("api", "server"):
            messages = node._request.call_args.args[2]["messages"]
        elif backend == "transformers":
            messages = processor.apply_chat_template.call_args.args[0]
        else:
            messages = llm.create_chat_completion.call_args.kwargs["messages"]
        return messages, json.loads(result[2])
    return run


@pytest.mark.parametrize("backend", BACKENDS)
def test_skill_is_applied_once_with_both_templates_and_never_saved_to_history(invoke, backend):
    messages, history = invoke(backend, director_skill=SKILL, image_9=torch.zeros(1, 10, 12, 3))
    assert [msg["role"] for msg in messages].count("system") == 1
    system = messages[0]["content"]
    assert "Base instructions." in system
    assert system.count(SKILL) == 1 and prompt_format.get_system_prompt("自然语言") in system
    user = messages[-1]["content"]
    assert len(user) == 2 and user[0]["type"] in ("image", "image_url")
    assert user[1]["text"].startswith("Describe the cup.") and "Framing" not in user[1]["text"]
    assert history == [{"role": "user", "content": "Earlier question"},
                       {"role": "user", "content": "Describe the cup."},
                       {"role": "assistant", "content": "A blue cup."}]
    preset, _ = invoke(backend, director_skill=SKILL, system_template="image_expert")
    assert SKILL in preset[0]["content"] and "Base instructions." not in preset[0]["content"]


@pytest.mark.parametrize("backend", BACKENDS)
def test_unconnected_and_empty_skills_leave_prompt_unchanged(invoke, backend):
    original = invoke(backend)
    assert original[0][0]["content"] == "Base instructions.\n" + prompt_format.get_system_prompt("自然语言")
    assert original == invoke(backend, director_skill=" \n ")
    assert original == invoke(backend, director_skill=None)


def test_official_ref_is_expanded_without_duplicate_h3_instructions(invoke):
    marker = _OFFICIAL_H3_SKILL_REF
    text, generic = EagleDirectorSkillNode().process(marker)
    te = te_input(marker)
    assert text == marker and marker not in generic and "# H3 Prompt Writing" in generic
    assert generic == te["inline_file"]["content"]
    assert prompt_format.get_system_prompt(prompt_format.H3_PROMPT_STYLE, director_skill=generic) == (
        prompt_format.get_system_prompt(prompt_format.H3_PROMPT_STYLE))
    for style in (prompt_format.H3_PROMPT_STYLE, "自然语言"):
        messages, _ = invoke("api", director_skill=marker + "\n\n---\n\n" + SKILL,
                             prompt_model_type=style, user_prompt="mode: Ref2VA\nTwo cups")
        system = messages[0]["content"]
        assert marker not in system and system.count("# H3 Prompt Writing") == 1
        assert system.count(SKILL) == 1 and "Full-Reference Mode Rewrite Output Format Guide" in system


def test_local_server_accepts_embedded_image_but_does_not_open_links(monkeypatch):
    node = SERVER()
    image = io.BytesIO()
    Image.new("RGB", (8, 6), "blue").save(image, format="PNG")
    text = "![link](https://example.invalid/p.png)\ndata:image/png;base64," + base64.b64encode(image.getvalue()).decode()
    download = Mock()
    monkeypatch.setattr(api, "_download_image", download)
    node._request = Mock(return_value=(True, {"choices": [{"message": {"content": text}}]}, "", 0.1))
    args = {name: spec[1]["default"] for name, spec in node.INPUT_TYPES()["required"].items()}
    args.update(model="fixture", user_prompt="Test", director_skill=SKILL)
    result = node.process(**args)
    assert result[0].split() == text.split(), result[1]
    assert result[3].shape == (1, 6, 8, 3)
    download.assert_not_called()

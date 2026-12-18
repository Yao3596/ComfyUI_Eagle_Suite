"""Offline scope tests: background annotation never executes a generation graph."""
import ast
from copy import deepcopy
import importlib.util
import json
from pathlib import Path

import pytest


REPO = Path(__file__).resolve().parents[1]


def policy():
    spec = importlib.util.spec_from_file_location("danbooru_scope_under_test", REPO / "eagle_suite/execution_isolation.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class DanbooruNode:
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"selection_data": ("STRING", {})}}


class OtherNode:
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}}


def node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


def graph(controls):
    return {
        "model_root": node("ModelSettings"),
        "local": node("LocalLoader", settings=["model_root", 0]),
        "clip": node("CLIPLoader"),
        "api": node("APIConfig"),
        "sampler": node("Sampler"),
        "image": node("PreviewImage", images=["sampler", 0]),
        "output": node("SaveImage", images=["sampler", 0]),
        "db": node("DanbooruVueSearchNode", selection_data=json.dumps(controls),
                   local_model=["local", 0], clip=["clip", 0], api_config=["api", 0],
                   reference_image=["image", 0], character_tags=["sampler", 0], enable_language_model=True),
        "downstream": node("SaveImage", images=["db", 0]),
    }


def run_filter(payload):
    module = policy()
    eagle = {"DanbooruVueSearchNode": DanbooruNode, "EagleDanbooruAnnotationBatch": OtherNode}
    registry = {entry["class_type"]: OtherNode for entry in payload["prompt"].values()}
    return module.make_prompt_filter(eagle, registry)(payload)


@pytest.mark.parametrize("ports,selected,expected", [
    ({"local_model", "clip", "api_config"}, "local_model", {"db", "local", "model_root"}),
    ({"clip", "api_config"}, "clip", {"db", "clip"}),
    ({"api_config"}, "api_config", {"db", "api"}),
])
@pytest.mark.parametrize("targets", [None, ["db"], ["output"]])
def test_background_control_keeps_only_preferred_model_and_never_images_or_other_outputs(ports, selected, expected, targets):
    request = {"id": "explicit-user-request", "node_id": "db", "action": "resume", "scope": "all", "batch": 20}
    prompt = graph({"library_background_request": request, "reverse_enabled": True, "auto_gacha": True,
                    "selected_tags": [{"tag": "black_hair"}]})
    for name in {"local_model", "clip", "api_config"} - ports:
        del prompt["db"]["inputs"][name]
    payload = {"prompt": prompt, "extra_data": {"extra_pnginfo": {"workflow": {"nodes": ["saved graph"]}}}}
    if targets is not None:
        payload["partial_execution_targets"] = targets
    before = deepcopy(payload)
    filtered = run_filter(payload)
    assert set(filtered["prompt"]) == expected
    assert filtered["partial_execution_targets"] == ["db"]
    inputs = filtered["prompt"]["db"]["inputs"]
    assert set(inputs) == {"selection_data", selected}
    assert json.loads(inputs["selection_data"]) == {"library_background_request": request}
    assert filtered["extra_data"] == before["extra_data"]
    assert payload == before, "isolating an execution must not modify the saved workflow"


@pytest.mark.parametrize("control_request", [{"id": "wrong-node", "node_id": "other"}, {}, "not an object"])
def test_invalid_or_stale_controls_cannot_load_any_model_branch(control_request):
    payload = {"prompt": graph({"library_background_request": control_request})}
    result = run_filter(payload)
    assert set(result["prompt"]) == {"db"}
    assert set(result["prompt"]["db"]["inputs"]) == {"selection_data"}
    assert result["partial_execution_targets"] == ["db"]


@pytest.mark.parametrize("controls", [{}, {"reverse_enabled": True}, {"selected_tags": [{"tag": "blue_eyes"}]}])
def test_ordinary_danbooru_execution_retains_existing_prompt_behavior(controls):
    payload = {"prompt": graph(controls)}
    assert run_filter(payload) is payload


def test_internal_annotation_terminal_is_registered_without_review_editor_dependency():
    tree = ast.parse((REPO / "eagle_suite/nodes.py").read_text("utf-8-sig"))
    imports = [entry for entry in tree.body if isinstance(entry, ast.ImportFrom)]
    assert any(entry.module == "danbooru_background" and any(alias.name == "EagleDanbooruAnnotationBatch" for alias in entry.names)
               for entry in imports)
    mapping = next(entry.value for entry in tree.body if isinstance(entry, ast.Assign)
                   and any(isinstance(target, ast.Name) and target.id == "NODE_CLASS_MAPPINGS" for target in entry.targets))
    registration = {key.value: value.id for key, value in zip(mapping.keys, mapping.values)
                    if isinstance(key, ast.Constant) and isinstance(value, ast.Name)}
    # Internal nodes may be added after the public node dictionary is declared.
    for entry in tree.body:
        if not isinstance(entry, ast.Assign) or not isinstance(entry.value, ast.Name):
            continue
        for target in entry.targets:
            if (isinstance(target, ast.Subscript) and isinstance(target.value, ast.Name)
                    and target.value.id == "NODE_CLASS_MAPPINGS" and isinstance(target.slice, ast.Constant)):
                registration[target.slice.value] = entry.value.id
    assert registration["EagleDanbooruAnnotationBatch"] == "EagleDanbooruAnnotationBatch"


def test_internal_native_batch_prompt_is_already_scoped_and_not_rewritten():
    payload = {"prompt": {"api": node("APIConfig"),
        "batch": node("EagleDanbooruAnnotationBatch", job_id="job", ticket="ticket", api_config=["api", 0])},
        "partial_execution_targets": ["batch"]}
    assert run_filter(payload) is payload

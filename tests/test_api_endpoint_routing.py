"""Capture real node request URLs without loading ComfyUI, user settings or credentials."""
import importlib
from pathlib import Path
import sys
from types import ModuleType
from unittest.mock import Mock

import pytest
import requests
import torch


package = ModuleType("eagle_endpoint_test_package")
package.__path__ = [str(Path(__file__).resolve().parents[1] / "eagle_suite")]
sys.modules[package.__name__] = package
api = importlib.import_module(f"{package.__name__}.api_model_loader")
search = importlib.import_module(f"{package.__name__}.danbooru_search")


@pytest.mark.parametrize("base, expected", [
    ("https://example.invalid/v1", "https://example.invalid/v1/chat/completions"),
    ("http://localhost:11434/v1/", "http://localhost:11434/v1/chat/completions"),
    ("https://example.invalid/openai/chat/completions", "https://example.invalid/openai/chat/completions"),
    ("https://example.invalid/proxy/v2?version=1&route=a%2Fb#ignored",
     "https://example.invalid/proxy/v2/chat/completions?version=1&route=a%2Fb"),
    ("https://example.invalid/tenant/chat/completions?version=2",
     "https://example.invalid/tenant/chat/completions?version=2"),
    ("https://example.invalid/v1/?route=assets/", "https://example.invalid/v1/chat/completions?route=assets/"),
])
def test_openai_compatible_request_urls(monkeypatch, base, expected):
    response = Mock(status_code=200, ok=True)
    response.json.return_value = {"choices": [{"message": {"content": '{"items":[],"scene":["garden"]}'}}]}
    post = Mock(return_value=response)
    monkeypatch.setattr(requests, "post", post)
    monkeypatch.setattr(api, "_load_config", dict)
    monkeypatch.setattr(api, "_save_api_config", Mock())
    monkeypatch.setattr(api, "_decode_api_key", lambda value: value)
    profile = {"base_url": base, "model": "model", "model_type": "llm", "api_key": "fixture"}
    monkeypatch.setattr(api._cfg, "get_profile", lambda _: profile)
    monkeypatch.setattr(api._cfg, "decode_api_key", lambda value: value)
    monkeypatch.setattr(search, "load_settings", dict)
    monkeypatch.setattr(search, "_normalize_llm_card", lambda *_: {})

    config = ("fixture", base, "model")
    api.EagleAPIUnifiedNode().process(
        *config, prompt_model_type="自然语言", system_template="custom", system_prompt="", user_prompt="hello",
        filter_intro=False, temperature=0.1, max_tokens=16, seed=-1, top_p=1.0,
        response_format="text", batch_mode="first", max_image_size=256, timeout=10,
    )
    search._library_model([], {"enable_model_calls": True, "library_model_provider": "local_openai",
                               "gacha_local_url": base, "gacha_local_model": "model"})
    search._library_model([], {"enable_model_calls": True, "library_model_provider": "api_profile",
                               "gacha_api_profile": "test"})
    search._library_model_from_ports([], api_config=config)
    search._generate_text_from_ports("", "hello", api_config=config)
    search._llm_gacha("", "local_openai", "", base, "model")
    search._llm_gacha("", "api_profile", "test", "", "")
    assert [call.args[0] for call in post.call_args_list] == [expected] * 7

    image = torch.zeros((1, 64, 64, 3))
    node = api.EagleAPIImageNode()
    monkeypatch.setattr(node, "_parse_images", Mock(return_value=(image, "", [])))
    for reference, suffix in [(None, "images/generations"), (image, "images/edits")]:
        node.process(
            *config, prompt="hello", mode="自动", size="auto", quality="auto", background="auto",
            output_format="png", batch_count=1, timeout=10, aspect_ratio="1:1", resolution="1K",
            custom_width=64, custom_height=64, input_resize_mode="不缩放", image_1=reference,
        )
        assert post.call_args.args[0] == expected.replace("chat/completions", suffix)

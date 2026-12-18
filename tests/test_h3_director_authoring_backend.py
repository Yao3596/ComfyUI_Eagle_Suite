# -*- coding: utf-8 -*-
"""Synthetic tests for H3 story continuation and scene authoring modes."""

import base64
import copy
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from PIL import Image
from PIL.PngImagePlugin import PngInfo
import requests
import torch

from test_h3_pipeline import h3_director, h3_routes, h3_state
from eagle_suite_test_package.eagle_suite import local_llm_node


class H3DirectorAuthoringTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(h3_routes.folder_paths, "get_output_directory", return_value=str(self.root)))
        self.enterContext(patch.object(h3_routes.folder_paths, "get_temp_directory", return_value=str(self.root / "temp")))
        self.scene = {
            "id": 17, "title": "Existing scene", "defaultSeconds": 12,
            "preamble": "ORIGINAL_PREMISE: Kai carries a lantern.",
            "shots": [{"content": "OLD_SHOT", "camera": "OLD_ANGLE"}],
            "dialogues": [{"role": "Kai", "text": "OLD_DIALOGUE"}],
            "disabledTokens": [],
        }
        self.project = {
            "foundation": "Kai always wears a red cape.",
            "mediaRefs": [{"id": "kai", "type": "image", "name": "Kai", "filename": "kai.png"}],
            "storyOutline": "FUTURE_DIRECTION: Reach the pier.",
            "storyMemory": [
                {"runId": "earlier", "index": 0, "revision": 1, "sceneId": 7, "summary": "STALE_MEMORY"},
                {"runId": "earlier", "index": 0, "revision": 2, "sceneId": 7, "summary": "Earlier Kai found a key."},
            ],
        }
        self.api = ("synthetic-key", "https://example.invalid/v1", "synthetic-vision")

    async def stage(self):
        state = h3_state.init_state({
            "version": 2, "run_name": "story", "compatibility": {},
            "shots": [{"id": "source-17", "source_scene_id": "17"}],
        }, self.root)
        clip = Path(state["base_dir"]) / "shots" / "shot_01" / "clip_r0001.mp4"
        clip.parent.mkdir(parents=True)
        clip.write_bytes(b"checkpoint fixture")
        latent = clip.with_suffix(".pt")
        torch.save({"context_frames": torch.tensor([[[[1.0, 0.0, 0.0]]], [[[0.0, 1.0, 0.0]]]])}, latent)
        prompt_path = clip.with_suffix(".prompt.txt")
        prompt_path.write_text("APPROVED_TAKE_PLAN", encoding="utf-8")
        h3_state.record_shot_result(state, clip, 2, meta={"latent": str(latent), "prompt_path": str(prompt_path)})
        h3_state.save_state(state)
        response = await h3_routes.post_continuation_frame(SimpleNamespace(text=AsyncMock(return_value=json.dumps({
            "run_id": "story", "index": 0, "revision": 1,
        }))))
        self.assertEqual(200, response.status, response.text)
        return json.loads(response.body)

    def generate(self, **request):
        arguments = {"sceneId": 17, "tasks": ["script"], "requestId": "round-one", **request}
        return h3_director.run_director_skill(self.project, [self.scene], arguments, api_config=self.api)

    @staticmethod
    def api_response(value):
        return SimpleNamespace(
            raise_for_status=lambda: None,
            json=lambda: {"choices": [{"message": {"content": json.dumps(value)}}]},
        )

    def test_openai_gpt6_vision_uses_default_temperature_and_json_mode(self):
        transport = {
            "key": "synthetic-key", "base": "https://api.openai.com/v1",
            "model": "gpt-6.1-terra",
        }
        with Image.new("RGB", (2, 2), "blue") as image, \
                patch("requests.post", return_value=self.api_response({"preamble": "New beat"})) as post:
            result = h3_director._run_api(transport, "Return JSON.", "Describe this scene.", 0.7, image=image)
        self.assertEqual({"preamble": "New beat"}, json.loads(result))
        post.assert_called_once()
        self.assertEqual("https://api.openai.com/v1/chat/completions", post.call_args.args[0])
        payload = post.call_args.kwargs["json"]
        self.assertNotIn("temperature", payload)
        self.assertEqual("gpt-6.1-terra", payload["model"])
        self.assertEqual({"type": "json_object"}, payload["response_format"])
        parts = payload["messages"][-1]["content"]
        self.assertIn({"type": "text", "text": "Describe this scene."}, parts)
        image_url = next(part["image_url"]["url"] for part in parts if part["type"] == "image_url")
        with Image.open(io.BytesIO(base64.b64decode(image_url.split(",", 1)[1]))) as received:
            self.assertEqual((0, 0, 255), received.getpixel((0, 0)))

    def test_compatible_api_keeps_temperature_and_accepts_complete_endpoint(self):
        transport = {
            "key": "synthetic-key", "base": "https://example.invalid/v1/chat/completions",
            "model": "gpt-6.1-terra",
        }
        with patch("requests.post", return_value=self.api_response({"preamble": "New beat"})) as post:
            h3_director._run_api(transport, "Return JSON.", "Describe a scene.", 0.7)
        post.assert_called_once()
        self.assertEqual(transport["base"], post.call_args.args[0])
        self.assertEqual(0.7, post.call_args.kwargs["json"]["temperature"])

    @staticmethod
    def rejected_option(status, error):
        response = requests.Response()
        response.status_code = status
        response._content = json.dumps({"error": error}).encode("utf-8")
        return response

    def test_compatible_gateways_keep_base_paths_queries_and_profile_credentials(self):
        for base, endpoint, key, model in (
            ("https://generativelanguage.googleapis.com/v1beta/openai/",
             "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "test-google", "gemini-test"),
            ("https://api.deepseek.com/chat/completions",
             "https://api.deepseek.com/chat/completions", "test-deepseek", "deepseek-test"),
            ("https://example.invalid/tenant/api/v3?api-version=preview",
             "https://example.invalid/tenant/api/v3/chat/completions?api-version=preview", "test-tenant", "test-model"),
            ("http://127.0.0.1:8449/api/v1",
             "http://127.0.0.1:8449/api/v1/chat/completions", "", "test-local"),
        ):
            with self.subTest(base=base), patch("requests.post", return_value=self.api_response({"ok": True})) as post:
                kind, transport = h3_director._select_transport((key, base, model), None, "api")
                self.assertEqual("api", kind)
                self.assertEqual({"ok": True}, json.loads(h3_director._run_api(transport, "JSON", "scene", 0.2)))
                post.assert_called_once()
                self.assertEqual(endpoint, post.call_args.args[0])
                self.assertEqual(model, post.call_args.kwargs["json"]["model"])
                self.assertEqual(f"Bearer {key}" if key else None, post.call_args.kwargs["headers"].get("Authorization"))

    def test_director_retries_only_rejected_options_on_the_same_vision_request(self):
        base = "https://api.anthropic.com/v1"
        transport = {"key": "synthetic-key", "base": base, "model": "claude-test"}
        replies = [
            self.rejected_option(400, {"type": "invalid_request_error", "message": "JSON mode is not supported"}),
            self.rejected_option(422, {"code": "unsupported_value", "param": "temperature"}),
            self.api_response({"preamble": "text fallback"}),
        ]
        with Image.new("RGB", (2, 2)) as image, patch("requests.post", side_effect=replies) as post:
            result = h3_director._run_api(transport, "Return JSON", "Describe the image", 0.7, image=image)
        self.assertEqual({"preamble": "text fallback"}, json.loads(result))
        self.assertEqual(3, post.call_count)
        first, second, third = post.call_args_list
        for call in (second, third):
            self.assertEqual(first.args, call.args)
            self.assertEqual(first.kwargs["headers"], call.kwargs["headers"])
            self.assertEqual(first.kwargs["json"]["messages"], call.kwargs["json"]["messages"])
            self.assertEqual(first.kwargs["json"]["model"], call.kwargs["json"]["model"])
        self.assertIn("response_format", first.kwargs["json"])
        self.assertNotIn("response_format", second.kwargs["json"])
        self.assertEqual(0.7, second.kwargs["json"]["temperature"])
        self.assertNotIn("temperature", third.kwargs["json"])

    def test_director_does_not_retry_ambiguous_or_non_validation_errors(self):
        transport = {"key": "synthetic-key", "base": "https://example.invalid/v1", "model": "test-model"}
        for status, error in (
            (400, {"code": "invalid_image", "param": "messages[1]", "message": "image_url is not supported"}),
            (400, {"code": "invalid_parameter", "param": "temperature", "message": "Out of range"}),
            (401, {"code": "unsupported_parameter", "param": "temperature"}),
            (429, {"code": "unsupported_parameter", "param": "temperature"}),
            (503, {"code": "unsupported_parameter", "param": "temperature"}),
        ):
            with self.subTest(status=status, code=error["code"]), \
                    patch("requests.post", return_value=self.rejected_option(status, error)) as post:
                with self.assertRaisesRegex(RuntimeError, f"HTTP {status}"):
                    h3_director._run_api(transport, "JSON", "scene", 0.2)
                post.assert_called_once()

    def test_director_surfaces_missing_profile_before_any_api_request(self):
        kind, transport = h3_director._select_transport(("", "❌ 找不到 API 配置：deleted", ""), None, "api")
        self.assertEqual("api", kind)
        with patch("requests.post") as post:
            with self.assertRaisesRegex(RuntimeError, "找不到 API 配置"):
                h3_director._run_api(transport, "JSON", "scene", 0.2)
            post.assert_not_called()

    def test_director_api_failure_keeps_safe_diagnostics_and_does_not_retry(self):
        transport = {
            "key": "synthetic-key", "base": "https://api.openai.com/v1",
            "model": "gpt-6.1-terra",
        }
        for status, reason, code, param in (
            (400, "Bad Request", "unsupported_value", "temperature"),
            (404, "Not Found", "model_not_found", "model"),
        ):
            with self.subTest(status=status):
                response = requests.Response()
                response.status_code = status
                response.reason = reason
                response.url = transport["base"] + "/chat/completions"
                response._content = json.dumps({"error": {
                    "code": code, "param": param, "message": "private prompt and synthetic-key",
                }}).encode("utf-8")
                with Image.new("RGB", (2, 2), "blue") as image, \
                        patch("requests.post", return_value=response) as post, \
                        self.assertRaises(RuntimeError) as result:
                    h3_director._run_api(transport, "Return JSON.", "private prompt", 0.7, image=image)
                message = str(result.exception)
                self.assertIn(str(status), message)
                self.assertIn(code, message)
                self.assertIn(param, message)
                self.assertNotIn("private prompt", message)
                self.assertNotIn("synthetic-key", message)
                post.assert_called_once()

    async def test_continuation_uses_actual_approved_image_then_refines_new_scene(self):
        continuation = await self.stage()
        self.project["skill"] = {"scheduleMode": "model", "scheduleMinSeconds": 3, "scheduleMaxSeconds": 8}
        with patch("requests.post", side_effect=[
            self.api_response({"preamble": "NEW_BEAT", "sceneTitle": "Pier", "storyRecap": "Kai holds a lantern.", "scheduledSeconds": 6.5}),
            self.api_response({"shots": [{"content": "New shot", "estSeconds": 6.5}]}),
        ]) as post:
            result = self.generate(operation="continue_scene", continuation=continuation, tasks=["shots"])

        self.assertIsNone(result["error"])
        self.assertEqual(("APPROVED_TAKE_PLAN", "Pier", "Kai holds a lantern.", 6.5), (
            continuation["plan_excerpt"], result["sceneTitle"], result["storyRecap"], result["scheduledSeconds"],
        ))
        self.assertEqual((17, "NEW_BEAT", [], "New shot"), (
            result["sceneId"], result["preamble"], result["dialogues"], result["shots"][0]["content"],
        ))
        initial, subsequent = [entry.kwargs["json"]["messages"][-1]["content"] for entry in post.call_args_list]
        image_url = next(part["image_url"]["url"] for part in initial if part["type"] == "image_url")
        self.assertTrue(image_url.startswith("data:image/png;base64,"))
        with Image.open(io.BytesIO(base64.b64decode(image_url.split(",", 1)[1]))) as image:
            self.assertEqual((0, 255, 0), image.getpixel((0, 0)))
        initial_text = next(part["text"] for part in initial if part["type"] == "text")
        for phrase in ("FUTURE_DIRECTION", "Earlier Kai found a key", "APPROVED_TAKE_PLAN", "计划稿", "<Picture 1>", "storyRecap"):
            self.assertIn(phrase, initial_text)
        for phrase in ("STALE_MEMORY", "ORIGINAL_PREMISE", "OLD_DIALOGUE"):
            self.assertNotIn(phrase, initial_text)
        self.assertIn("【场景时长预算】6.5 秒", subsequent)
        self.assertIn("NEW_BEAT", subsequent)

    async def test_rejects_a_staged_frame_rebound_to_another_revision(self):
        continuation = await self.stage()
        with patch("requests.post") as post:
            result = self.generate(operation="continue_scene", continuation={**continuation, "revision": 2})
        self.assertIn("尾帧", result["error"])
        post.assert_not_called()

    async def test_rejects_changes_to_signed_tail_pixels(self):
        continuation = await self.stage()
        frame = continuation["frame"]
        path = self.root / "temp" / frame["subfolder"] / frame["filename"]
        with Image.open(path) as original:
            png_info = PngInfo()
            png_info.add_itxt("eagle_h3_source", original.info["eagle_h3_source"])
            png_info.add_text("eagle_h3_signature", original.info["eagle_h3_signature"])
        Image.new("RGB", (1, 1), (255, 0, 0)).save(path, pnginfo=png_info)

        with patch("requests.post") as post:
            result = self.generate(operation="continue_scene", continuation=continuation)
        self.assertIn("尾帧授权", result["error"])
        post.assert_not_called()

    async def test_text_only_local_handle_cannot_claim_to_see_the_tail(self):
        continuation = await self.stage()
        llm = Mock()
        result = h3_director.run_director_skill(self.project, [self.scene], {
            "sceneId": 17, "operation": "continue_scene", "continuation": continuation,
        }, local_model={"path": "text.gguf", "backend": "llama.cpp", "llm": llm, "mmproj": None})
        self.assertIn("视觉", result["error"])
        llm.create_chat_completion.assert_not_called()

    async def test_local_vision_and_optional_recap(self):
        continuation = await self.stage()
        llm = Mock()
        llm.create_chat_completion.return_value = {"choices": [{"message": {"content": json.dumps({
            "preamble": "NEW_BEAT", "storyRecap": "INADVERTENT_RECAP",
        })}}]}
        result = h3_director.run_director_skill(self.project, [self.scene], {
            "sceneId": 17, "operation": "continue_scene", "continuation": continuation, "includeRecap": False,
        }, local_model={"path": "vision.gguf", "backend": "llama.cpp", "llm": llm, "mmproj": "vision-projection.gguf"})
        self.assertIsNone(result["error"])
        self.assertNotIn("storyRecap", result)
        content = llm.create_chat_completion.call_args.kwargs["messages"][-1]["content"]
        self.assertTrue(any(part["type"] == "image_url" for part in content))
        self.assertNotIn("storyRecap", next(part["text"] for part in content if part["type"] == "text"))

    async def test_local_transformers_sends_the_tail_to_the_image_processor(self):
        continuation = await self.stage()
        processor = Mock(image_processor=object())
        processor.apply_chat_template.return_value = "multimodal prompt"
        processor.return_value = {"input_ids": torch.tensor([[1, 2]]), "pixel_values": torch.ones((1, 3, 1, 1))}
        processor.batch_decode.return_value = ['{"preamble":"New beat"}']
        model = Mock(config=SimpleNamespace(is_encoder_decoder=False))
        model.parameters.return_value = iter([torch.zeros(1)])
        model.generate.return_value = torch.tensor([[1, 2, 3]])
        result = h3_director.run_director_skill(self.project, [self.scene], {
            "sceneId": 17, "operation": "continue_scene", "continuation": continuation,
        }, local_model={"path": "vision-model", "backend": "transformers", "model": model, "processor": processor})

        self.assertIsNone(result["error"])
        self.assertEqual("New beat", result["preamble"])
        self.assertEqual((0, 255, 0), processor.call_args.kwargs["images"][0].getpixel((0, 0)))
        self.assertIn("pixel_values", model.generate.call_args.kwargs)
        self.assertEqual([[3]], processor.batch_decode.call_args.args[0].tolist())

    @staticmethod
    def released_text_handle():
        return {
            "path": "text-model", "backend": "transformers", "released": True,
            "model": None, "processor": None, "validation": {"mode": "load_only", "passed": None},
        }

    async def test_released_load_only_text_model_uses_vision_api(self):
        continuation = await self.stage()
        local_model = self.released_text_handle()

        def restore(handle):
            handle.update(released=False, model=SimpleNamespace(config=SimpleNamespace()), processor=object())

        with patch.object(local_llm_node, "ensure_local_model_handle", side_effect=restore) as reload, \
                patch("requests.post", return_value=self.api_response({"preamble": "New beat"})) as post:
            result = h3_director.run_director_skill(self.project, [self.scene], {
                "sceneId": 17, "operation": "continue_scene", "continuation": continuation,
            }, local_model=local_model, api_config=self.api)

        self.assertIsNone(result["error"])
        self.assertEqual("api", result["transport"])
        reload.assert_called_once_with(local_model)
        message = post.call_args.kwargs["json"]["messages"][-1]
        self.assertTrue(any(part["type"] == "image_url" for part in message["content"]))

    async def test_local_model_reload_error_does_not_switch_provider(self):
        continuation = await self.stage()
        with patch.object(local_llm_node, "ensure_local_model_handle", side_effect=RuntimeError("reload failure")), \
                patch("requests.post") as post:
            result = h3_director.run_director_skill(self.project, [self.scene], {
                "sceneId": 17, "operation": "continue_scene", "continuation": continuation,
            }, local_model=self.released_text_handle(), api_config=self.api)

        self.assertIn("reload failure", result["error"])
        post.assert_not_called()

    async def test_api_preference_does_not_reload_unselected_local_model(self):
        continuation = await self.stage()
        with patch.object(local_llm_node, "ensure_local_model_handle") as reload, \
                patch("requests.post", return_value=self.api_response({"preamble": "New beat"})):
            result = h3_director.run_director_skill(self.project, [self.scene], {
                "sceneId": 17, "operation": "continue_scene", "continuation": continuation, "modelPref": "api",
            }, local_model=self.released_text_handle(), api_config=self.api)

        self.assertIsNone(result["error"])
        self.assertEqual("api", result["transport"])
        reload.assert_not_called()

    async def test_determined_text_capability_survives_handle_release(self):
        continuation = await self.stage()
        local_model = self.released_text_handle()
        local_model.update(released=False, model=SimpleNamespace(config=SimpleNamespace()), processor=object())
        with patch.object(local_llm_node, "generate_local_text", return_value='{"preamble":"Text draft"}'):
            draft = h3_director.run_director_skill(self.project, [self.scene], {
                "sceneId": 17, "tasks": ["script"],
            }, local_model=local_model)
        self.assertEqual("Text draft", draft["preamble"])
        local_model.update(released=True, model=None, processor=None)
        with patch.object(local_llm_node, "ensure_local_model_handle") as reload, \
                patch("requests.post", return_value=self.api_response({"preamble": "Visual draft"})):
            result = h3_director.run_director_skill(self.project, [self.scene], {
                "sceneId": 17, "operation": "continue_scene", "continuation": continuation,
            }, local_model=local_model, api_config=self.api)

        self.assertIsNone(result["error"])
        self.assertEqual("api", result["transport"])
        reload.assert_not_called()

    async def test_variation_keeps_the_premise_and_excludes_story_continuation_memory(self):
        with patch("requests.post", return_value=self.api_response({"preamble": "New take"})) as post:
            result = self.generate(generationMode="variation")
        self.assertIsNone(result["error"])
        content = post.call_args.kwargs["json"]["messages"][-1]["content"]
        self.assertIn("ORIGINAL_PREMISE", content)
        self.assertIn("OLD_ANGLE", content)
        self.assertIn(self.project["storyOutline"], content)
        for phrase in ("【剧情续写】", "STALE_MEMORY", "Earlier Kai found a key", "storyRecap"):
            self.assertNotIn(phrase, content)

    async def test_scheduling_checks_bounds_and_leaves_locked_timing_alone(self):
        self.project["skill"] = {"scheduleMode": "model", "scheduleMinSeconds": 4, "scheduleMaxSeconds": 8}
        with patch("requests.post") as post:
            for proposed, expected in ((3, 4), (9, 8), ("6", 6), (7, 7)):
                with self.subTest(proposed=proposed):
                    post.return_value = self.api_response({"preamble": "New take", "scheduledSeconds": proposed})
                    output = self.generate()
                    self.assertIsNone(output["error"])
                    self.assertEqual(expected, output["scheduledSeconds"])
            self.scene["lockTiming"] = True
            output = self.generate()
            self.assertIsNone(output["error"])
            prompt = post.call_args.kwargs["json"]["messages"][-1]["content"]
            self.assertNotIn("scheduledSeconds", output)
            self.assertNotIn("scheduledSeconds", prompt)
            self.assertIn("【场景时长预算】12 秒", prompt)

    async def test_invalid_model_timing_uses_the_bounded_scene_default(self):
        self.project["skill"] = {"scheduleMode": "model", "scheduleMinSeconds": 4, "scheduleMaxSeconds": 8}
        for proposed in (True, float("inf"), "invalid"):
            for default, expected in ((5.5, 5.5), (12, 8)):
                with self.subTest(proposed=proposed, default=default), patch("requests.post") as post:
                    self.scene["defaultSeconds"] = default
                    post.return_value = self.api_response({"preamble": "New take", "scheduledSeconds": proposed})
                    output = self.generate()
                    self.assertIsNone(output["error"])
                    self.assertEqual(expected, output["scheduledSeconds"])

    async def test_model_timing_is_clamped_to_the_h3_edit_range(self):
        self.project["skill"] = {"scheduleMode": "model", "scheduleMinSeconds": 1, "scheduleMaxSeconds": 30}
        with patch("requests.post") as post:
            for proposed, expected in ((1, 2), (2, 2), (3, 3), (4, 4), (15, 15), (16, 15)):
                with self.subTest(proposed=proposed):
                    post.return_value = self.api_response({"preamble": "New take", "scheduledSeconds": proposed})
                    output = self.generate()
                    self.assertIsNone(output["error"])
                    self.assertEqual(expected, output["scheduledSeconds"])

    async def test_card_mode_draws_a_fresh_card_without_rewriting_project_settings(self):
        before = copy.deepcopy(self.project)
        with patch("requests.post", return_value=self.api_response({"preamble": "New take"})) as post:
            first = self.generate(generationMode="card")
            self.project["skill"] = {"cardHistory": first.get("pvHistory")}
            second = self.generate(generationMode="card", requestId="round-two")
        self.assertIsNone(first["error"])
        self.assertIsNone(second["error"])
        self.assertTrue(first["cardSummary"])
        self.assertNotEqual(first["pvHistory"][-1]["fingerprint"], second["pvHistory"][-1]["fingerprint"])
        self.assertEqual(before["foundation"], self.project["foundation"])
        self.assertNotIn("pv", self.project)
        self.assertEqual(2, post.call_count)
        self.assertIn("创意卡", post.call_args.kwargs["json"]["messages"][-1]["content"])


if __name__ == "__main__":
    unittest.main(verbosity=2)

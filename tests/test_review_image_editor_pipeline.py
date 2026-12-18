"""Review editing applies to retained pixels and scopes explicit model work."""
import asyncio
import copy
import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from test_review_gate_and_numbering import PACKAGE


class ReviewEditorPipelineTests(unittest.TestCase):
    def setUp(self):
        from eagle_suite_review_test_package.eagle_suite import review_gate
        self.module = review_gate
        self.gate = review_gate.EagleReviewGate()
        self.gate.clear_pending_for_tests()

    def tearDown(self):
        self.gate.clear_pending_for_tests()

    def test_disabled_editor_keeps_value_and_never_requests_model(self):
        import torch
        image = torch.full((1, 3, 4, 3), .35)
        recipe = json.dumps({"enabled": False, "upscale": {"enabled": False, "source": "external"}})
        self.assertEqual([], self.gate.check_lazy_status(value=image, 图像编辑设置=recipe))
        result = self.gate.run(image, 需要确认=False, 图像编辑设置=recipe)
        self.assertIs(image, result["result"][0])

    def test_initial_pipeline_is_match_then_grade_then_native_upscale(self):
        import torch
        image = torch.full((1, 3, 4, 3), .35)
        calls = []
        recipe = {"enabled": True, "exposure": 1,
                  "upscale": {"enabled": True, "source": "external"}}
        descriptor = object()
        def color(value, *_args):
            calls.append("color")
            return value + .1
        def grade(value, _recipe):
            calls.append("grade")
            torch.testing.assert_close(value, image + .1)
            return value + .2
        def upscale(value, _recipe, external):
            calls.append("upscale")
            self.assertIs(descriptor, external)
            torch.testing.assert_close(value, image + .3)
            return value
        with mock.patch.object(self.module, "match_reference_colors", side_effect=color), \
             mock.patch.object(self.module, "apply_review_adjustments", side_effect=grade), \
             mock.patch.object(self.module, "upscale_review_image", side_effect=upscale):
            self.gate.run(image, 需要确认=False, 图像编辑设置=json.dumps(recipe), upscale_model=descriptor)
        self.assertEqual(["color", "grade", "upscale"], calls)

    def test_upscale_is_independent_of_manual_grading_and_lazy_model_only_when_external(self):
        import torch
        image = torch.full((1, 3, 4, 3), .35)
        for source, expected in (("local", []), ("external", ["upscale_model"])):
            recipe = {"enabled": False, "upscale": {"enabled": True, "source": source, "model": "a.pth"}}
            self.assertEqual(expected, self.gate.check_lazy_status(value=image, 图像编辑设置=json.dumps(recipe)))
        self.assertEqual([], self.gate.check_lazy_status(确认令牌="cached", 图像编辑设置=json.dumps(recipe)))

    def test_live_grade_needs_explicit_native_apply_for_upscale_and_approval_uses_that_value(self):
        import torch
        import folder_paths
        image = torch.full((1, 3, 4, 3), .2)
        recipe = {"enabled": True, "exposure": 1,
                  "upscale": {"enabled": True, "source": "external", "factor": 2}}
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(folder_paths, "get_temp_directory", return_value=directory):
            pending = self.gate.run(image, unique_id="51")["ui"]["eagle_review"][0]
            candidate_id = pending["candidate_id"]
            with mock.patch.object(self.module, "upscale_review_image", side_effect=AssertionError("HTTP must not run models")):
                payload, status = asyncio.run(self.gate.adjust_color("51", candidate_id, 1, 0., None, recipe))
            self.assertEqual(200, status, payload)
            self.assertFalse(payload["ready"])
            self.assertTrue(payload["upscale_pending"])
            self.assertFalse(payload["token"])
            self.assertEqual("expired", self.gate.run(unique_id="51", 确认令牌=pending["token"])["ui"]["eagle_review"][0]["state"])
            request = json.dumps({"candidate_id": candidate_id, "revision": 2, "editor": recipe})
            self.assertEqual(["upscale_model"], self.module.EagleReviewGateEdit().check_lazy_status(
                unique_id="51", 编辑请求=request))
            descriptor = object()
            upscaled = torch.full((1, 6, 8, 3), .4)
            with mock.patch.object(self.module, "upscale_review_image", return_value=upscaled) as native:
                edited = self.module.EagleReviewGateEdit().run(unique_id="51", 编辑请求=request, upscale_model=descriptor)
            native.assert_called_once()
            self.assertIs(descriptor, native.call_args.args[2])
            current = edited["ui"]["eagle_review"][0]
            self.assertTrue(current["ready"])
            self.assertEqual(candidate_id, current["candidate_id"])
            self.assertEqual(2, current["revision"])
            approved = self.gate.run(unique_id="51", 确认令牌=current["token"])
            self.assertIs(upscaled, approved["result"][0])
            self.assertEqual(current["images"], approved["ui"]["eagle_review"][0]["images"])
            self.assertEqual([], self.module.EagleReviewGateEdit().check_lazy_status(
                unique_id="51", 编辑请求=request))

    def test_model_upscaler_uses_native_rgb_tiling_and_resizes_alpha_once(self):
        import torch
        from types import SimpleNamespace
        from eagle_suite_review_test_package.eagle_suite.review_image_upscale import upscale_review_image
        from comfy_extras.nodes_upscale_model import ImageUpscaleWithModel

        image = torch.zeros((1, 3, 4, 4))
        image[..., :3] = .25
        image[..., 3] = torch.linspace(0, 1, 4)
        descriptor = SimpleNamespace(scale=2)
        recipe = {"upscale": {"enabled": True, "source": "external", "factor": 3}}
        def native(model, pixels):
            self.assertIs(descriptor, model)
            self.assertEqual(3, pixels.shape[-1])
            return SimpleNamespace(result=(torch.ones((1, 6, 8, 3)) * .4,))
        with mock.patch.object(ImageUpscaleWithModel, "execute", side_effect=native) as execute:
            result = upscale_review_image(image, recipe, descriptor)
        execute.assert_called_once()
        self.assertEqual((1, 9, 12, 4), result.shape)
        self.assertAlmostEqual(.4, float(result[..., :3].mean()), places=5)
        self.assertEqual(0, float(result[0, 0, 0, 3]))
        self.assertEqual(1, float(result[0, 0, -1, 3]))
        disabled = {"upscale": {"enabled": False, "source": "local", "model": "missing.pth"}}
        self.assertIs(image, upscale_review_image(image, disabled))

    def test_native_core_validates_and_executes_only_cached_gate_and_external_model(self):
        import torch
        import folder_paths
        import nodes as comfy_nodes
        from types import SimpleNamespace
        from execution import PromptExecutor, validate_prompt
        from eagle_suite_review_test_package.eagle_suite.nodes import NODE_CLASS_MAPPINGS
        from eagle_suite_review_test_package.eagle_suite.execution_isolation import make_prompt_filter
        calls = []
        descriptor = SimpleNamespace(scale=2)
        class ImageSource:
            RETURN_TYPES = ("IMAGE",)
            FUNCTION = "run"
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {}}
            def run(self):
                raise AssertionError("The cached image must not be regenerated")
        class ModelSource:
            RETURN_TYPES = ("UPSCALE_MODEL",)
            FUNCTION = "run"
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"name": ("STRING", {})}}
            def run(self, name):
                calls.append(name)
                return (descriptor,)
        registry = {**comfy_nodes.NODE_CLASS_MAPPINGS, **NODE_CLASS_MAPPINGS,
                    "ReviewImageFixture": ImageSource, "ReviewModelFixture": ModelSource}
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(folder_paths, "get_temp_directory", return_value=directory), \
                mock.patch.dict(comfy_nodes.NODE_CLASS_MAPPINGS, registry):
            original_prompt = {"1": {"class_type": "ReviewImageFixture", "inputs": {}},
                               "2": {"class_type": "ReviewModelFixture", "inputs": {"name": "old-model.pth"}},
                               "51": {"class_type": "EagleReviewGate", "inputs": {"value": ["1", 0]}}}
            pending = self.gate.run(torch.full((1, 3, 4, 3), .2), unique_id="51", prompt=original_prompt)["ui"]["eagle_review"][0]
            recipe = {"upscale": {"enabled": True, "source": "external"}}
            request = json.dumps({"candidate_id": pending["candidate_id"], "revision": 1, "editor": recipe})
            prompt = {**original_prompt, "51": {"class_type": "EagleReviewGate", "inputs": {
                "value": ["1", 0], "需要确认": True, "确认令牌": "", "编辑请求": request,
                "upscale_model": ["2", 0]}}, "2": {"class_type": "ReviewModelFixture", "inputs": {"name": "new-model.pth"}}}
            filtered = make_prompt_filter(NODE_CLASS_MAPPINGS, registry)({"prompt": prompt})
            valid, error, outputs, node_errors = asyncio.run(validate_prompt(
                "review-edit-core", filtered["prompt"], filtered.get("partial_execution_targets")))
            self.assertTrue(valid, (error, node_errors))
            self.assertEqual(["51"], outputs)
            server = SimpleNamespace(client_id=None, last_node_id=None, sockets_metadata={}, send_sync=lambda *_args: None)
            executor = PromptExecutor(server, cache_type=False, cache_args={"ram": 0.0, "ram_inactive": 0.0})
            with mock.patch.object(self.module, "upscale_review_image", return_value=torch.full((1, 6, 8, 3), .4)):
                run = executor.execute(filtered["prompt"], "review-edit-core", {}, execute_outputs=outputs) or executor
            self.assertTrue(run.success, run.status_messages)
            self.assertEqual(["new-model.pth"], calls)
            edited = run.history_result["outputs"]["51"]["eagle_review"][0]
            self.assertTrue(edited["edit_applied"])
            self.assertTrue(edited["ready"])
            stored, extra = self.gate.pending_metadata("51", edited["token"])
            self.assertEqual(original_prompt["1"], stored["1"], "generation provenance remains captured")
            self.assertEqual("old-model.pth", stored["2"]["inputs"]["name"],
                             "the later model branch must not overwrite the original stage")
            provenance = extra["eagle_review_upscale"]
            self.assertEqual("external", provenance["source"])
            self.assertEqual(["2", 0], provenance["model_input"])
            self.assertEqual({"2"}, set(provenance["model_prompt"]))
            self.assertEqual("new-model.pth", provenance["model_prompt"]["2"]["inputs"]["name"])


if __name__ == "__main__":
    unittest.main()

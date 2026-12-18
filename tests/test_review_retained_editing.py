"""Retained generated pixels can be edited without requesting upstream work."""
import asyncio
from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock
from types import SimpleNamespace

import torch

sys.path.insert(0, str(Path(__file__).parent))
from test_review_gate_and_numbering import PACKAGE


class RetainedReviewEditingTests(unittest.TestCase):
    def setUp(self):
        import folder_paths
        from eagle_suite_review_test_package.eagle_suite import review_gate
        self.module = review_gate
        self.gate = review_gate.EagleReviewGate()
        self.gate.clear_pending_for_tests()
        self.addCleanup(self.gate.clear_pending_for_tests)
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        patch = mock.patch.object(folder_paths, "get_temp_directory", return_value=self.temp.name)
        patch.start()
        self.addCleanup(patch.stop)
        self.source = torch.full((1, 8, 8, 3), .25)
        self.reference = torch.full((1, 8, 8, 3), .55)

    def preview(self, candidate, *, strength=0, editor=None, revision=1):
        from aiohttp.test_utils import make_mocked_request
        request = make_mocked_request("POST", "/eagle_review/color_preview",
            headers={"Host": "localhost", "Origin": "http://localhost"})
        request.json = mock.AsyncMock(return_value={"node_id": "diagnostic", "candidate_id": candidate,
            "revision": revision, "strength": strength, "method": "Lab 颜色匹配", **({"editor": editor} if editor is not None else {})})
        response = asyncio.run(self.module.review_color_preview(request))
        return response.status, json.loads(response.text)

    def test_pending_positive_control_changes_pixels_for_match_exposure_and_curve(self):
        cases = ((1, None), (0, {"enabled": True, "exposure": 1}),
                 (0, {"enabled": True, "curves": {"master": [[0, 0], [.25, .65], [1, 1]]}}))
        for strength, recipe in cases:
            with self.subTest(strength=strength, recipe=recipe):
                pending = self.gate.run(self.source, unique_id="diagnostic", 对比图像=self.reference)["ui"]["eagle_review"][0]
                status, live = self.preview(pending["candidate_id"], strength=strength, editor=recipe)
                self.assertEqual(200, status, live)
                value = self.gate.run(unique_id="diagnostic", 确认令牌=live["token"])["result"][0]
                self.assertGreater(float((value - self.source).abs().max()), .08)

    def test_completed_result_can_be_reedited_without_regenerating_pixels(self):
        pending = self.gate.run(self.source, unique_id="diagnostic", 对比图像=self.reference)["ui"]["eagle_review"][0]
        approved = self.gate.run(unique_id="diagnostic", 确认令牌=pending["token"])
        self.assertIs(self.source, approved["result"][0])
        status, response = self.preview(pending["candidate_id"], editor={"enabled": True, "exposure": 1})
        self.assertEqual(200, status, "Completed image is visible, but its original pixels can no longer be edited: " + str(response))
        self.assertEqual("pending", response["state"])
        self.assertNotEqual(pending["token"], response["token"])
        stale = self.gate.run(unique_id="diagnostic", 确认令牌=pending["token"])
        self.assertEqual("expired", stale["ui"]["eagle_review"][0]["state"])
        adjusted = self.gate.run(unique_id="diagnostic", 确认令牌=response["token"])
        self.assertGreater(float((adjusted["result"][0] - self.source).abs().max()), .08)

    def test_bypass_result_retains_an_addressable_image_for_manual_adjustments(self):
        result = self.gate.run(self.source, 需要确认=False, unique_id="diagnostic", 对比图像=self.reference)
        payload = result["ui"]["eagle_review"][0]
        self.assertTrue(payload["images"])
        self.assertTrue(payload.get("candidate_id"), "Bypass displays an image but retains no addressable edit candidate")
        self.assertFalse(payload.get("token"))
        status, live = self.preview(payload["candidate_id"], editor={"enabled": True, "exposure": 1})
        self.assertEqual(200, status, live)
        self.assertEqual([], self.gate.check_lazy_status(需要确认=False, 确认令牌=live["token"], unique_id="diagnostic"))
        adjusted = self.gate.run(需要确认=False, unique_id="diagnostic", 确认令牌=live["token"])
        self.assertEqual("approved", adjusted["ui"]["eagle_review"][0]["state"])
        self.assertGreater(float((adjusted["result"][0] - self.source).abs().max()), .08)

    def test_original_preview_and_pixels_stay_unchanged_after_downstream_inplace_edit(self):
        from PIL import Image
        result = self.gate.run(self.source, 需要确认=False, unique_id="diagnostic",
            图像编辑设置=json.dumps({"enabled": True, "exposure": 1}))
        payload = result["ui"]["eagle_review"][0]
        self.assertTrue(payload.get("original_images"))
        original = payload["original_images"][0]
        corrected = payload["images"][0]
        with Image.open(Path(self.temp.name, original["subfolder"], original["filename"])) as png:
            self.assertEqual((63, 63, 63), png.getpixel((0, 0)))
        with Image.open(Path(self.temp.name, corrected["subfolder"], corrected["filename"])) as png:
            self.assertGreater(png.getpixel((0, 0))[0], 80)
        result["result"][0].fill_(.9)
        self.source.fill_(.8)
        status, live = self.preview(payload["candidate_id"], editor={"enabled": True, "exposure": 1})
        self.assertEqual(200, status, live)
        value = self.gate.run(unique_id="diagnostic", 确认令牌=live["token"])["result"][0]
        self.assertAlmostEqual(.352126, float(value[0, 0, 0, 0]), places=4)
        self.assertEqual(payload["original_images"], live["original_images"])

    def test_new_input_replaces_retained_candidate_and_old_reference_cannot_reopen_it(self):
        old = self.gate.run(self.source, unique_id="diagnostic")["ui"]["eagle_review"][0]
        self.gate.run(unique_id="diagnostic", 确认令牌=old["token"])
        newer = self.gate.run(self.reference, unique_id="diagnostic")["ui"]["eagle_review"][0]
        status, _ = self.preview(old["candidate_id"], editor={"enabled": True, "exposure": 1})
        self.assertEqual(409, status)
        approved = self.gate.run(unique_id="diagnostic", 确认令牌=newer["token"])
        self.assertIs(self.reference, approved["result"][0])

    def test_failed_completed_edit_cannot_restore_consumed_approval_token(self):
        pending = self.gate.run(self.source, unique_id="diagnostic")["ui"]["eagle_review"][0]
        self.gate.run(unique_id="diagnostic", 确认令牌=pending["token"])
        with mock.patch.object(type(self.gate), "_render_color_revision", side_effect=RuntimeError("fixture")), \
             self.assertLogs(level="ERROR"):
            status, _ = self.preview(pending["candidate_id"], editor={"enabled": True, "exposure": 1})
        self.assertEqual(500, status)
        stale = self.gate.run(unique_id="diagnostic", 确认令牌=pending["token"])
        self.assertEqual("expired", stale["ui"]["eagle_review"][0]["state"])
        status, live = self.preview(pending["candidate_id"], revision=2, editor={"enabled": True, "exposure": 1})
        self.assertEqual(200, status, live)
        self.assertTrue(live["token"])
        self.assertNotEqual(pending["token"], live["token"])

    def test_native_edit_reopens_retained_pixels_without_an_upstream_value(self):
        pending = self.gate.run(self.source, unique_id="diagnostic")["ui"]["eagle_review"][0]
        self.gate.run(unique_id="diagnostic", 确认令牌=pending["token"])
        request = json.dumps({"candidate_id": pending["candidate_id"], "revision": 1,
                              "editor": {"enabled": True, "exposure": 1}})
        edit = self.module.EagleReviewGateEdit()
        self.assertEqual([], edit.check_lazy_status(unique_id="diagnostic", 编辑请求=request))
        live = edit.run(unique_id="diagnostic", 编辑请求=request)["ui"]["eagle_review"][0]
        self.assertTrue(live["edit_applied"])
        self.assertEqual(pending["candidate_id"], live["candidate_id"])
        value = self.gate.run(unique_id="diagnostic", 确认令牌=live["token"])["result"][0]
        self.assertGreater(float((value - self.source).abs().max()), .08)

    def test_identity_reset_output_cannot_alias_retained_original_for_http_or_native_edit(self):
        for native in (False, True):
            with self.subTest(native=native):
                image = torch.full((1, 8, 8, 3), .25)
                pending = self.gate.run(image, unique_id="diagnostic")["ui"]["eagle_review"][0]
                self.gate.run(unique_id="diagnostic", 确认令牌=pending["token"])
                if native:
                    request = json.dumps({"candidate_id": pending["candidate_id"], "revision": 1,
                                          "editor": {"enabled": False}})
                    reset = self.module.EagleReviewGateEdit().run(unique_id="diagnostic", 编辑请求=request)["ui"]["eagle_review"][0]
                else:
                    status, reset = self.preview(pending["candidate_id"], editor={"enabled": False})
                    self.assertEqual(200, status, reset)
                output = self.gate.run(unique_id="diagnostic", 确认令牌=reset["token"])["result"][0]
                output.fill_(.9)
                status, revised = self.preview(pending["candidate_id"], revision=2, editor={"enabled": True, "exposure": 1})
                self.assertEqual(200, status, revised)
                corrected = self.gate.run(unique_id="diagnostic", 确认令牌=revised["token"])["result"][0]
                self.assertAlmostEqual(.352126, float(corrected[0, 0, 0, 0]), places=4,
                                       msg="identity/reset output must not share retained source storage")

    def test_rendered_views_do_not_share_storage_with_original_or_reference(self):
        for source_name in ("original", "reference"):
            with self.subTest(source=source_name):
                self.gate.run(self.source.double(), unique_id="diagnostic", 对比图像=self.reference)
                entry = self.gate._pending["diagnostic"]
                baseline = getattr(entry, source_name)
                before = baseline.clone()
                view = baseline[:, :, 1:, :]
                with mock.patch.object(self.module, "match_reference_colors", return_value=view):
                    output, *_metadata = self.gate._render_color_revision(entry, "diagnostic", 1, 0, "Lab 颜色匹配")
                self.assertEqual((view.dtype, view.device), (output.dtype, output.device))
                output.fill_(.9)
                torch.testing.assert_close(before, baseline)

    def test_native_executor_reedit_from_bypass_or_approved_runs_only_cached_gate_and_downstream(self):
        import nodes as comfy_nodes
        from execution import PromptExecutor, validate_prompt
        from eagle_suite_review_test_package.eagle_suite.nodes import NODE_CLASS_MAPPINGS
        from eagle_suite_review_test_package.eagle_suite.execution_isolation import make_prompt_filter
        received = []

        class ImageSource:
            RETURN_TYPES = ("IMAGE",)
            FUNCTION = "run"
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {}}
            def run(self):
                raise AssertionError("Reediting must never reload the original image")

        class Sampler:
            RETURN_TYPES = ("IMAGE",)
            FUNCTION = "run"
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"images": ("IMAGE",), "seed": ("INT", {"default": 0})}}
            def run(self, images, seed):
                raise AssertionError("Reediting must never rerun the sampler")

        class Downstream:
            RETURN_TYPES = ()
            FUNCTION = "run"
            OUTPUT_NODE = True
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"images": ("IMAGE",)}}
            def run(self, images):
                received.append(images.detach().clone())
                return {"ui": {"retained_pixels_received": [True]}, "result": ()}

        registry = {**comfy_nodes.NODE_CLASS_MAPPINGS, **NODE_CLASS_MAPPINGS,
                    "RetainedImageSourceFixture": ImageSource, "RetainedSamplerFixture": Sampler,
                    "RetainedDownstreamFixture": Downstream}
        with mock.patch.dict(comfy_nodes.NODE_CLASS_MAPPINGS, registry):
            for needs_confirmation in (False, True):
                with self.subTest(needs_confirmation=needs_confirmation):
                    self.gate.clear_pending_for_tests()
                    received.clear()
                    original_prompt = {
                        "source": {"class_type": "RetainedImageSourceFixture", "inputs": {}},
                        "sampler": {"class_type": "RetainedSamplerFixture", "inputs": {"images": ["source", 0], "seed": 123}},
                        "diagnostic": {"class_type": "EagleReviewGate", "inputs": {
                            "value": ["sampler", 0], "需要确认": needs_confirmation, "确认令牌": "", "保存后重新开始": False}},
                        "downstream": {"class_type": "RetainedDownstreamFixture", "inputs": {"images": ["diagnostic", 0]}},
                        "unrelated": {"class_type": "RetainedDownstreamFixture", "inputs": {"images": ["sampler", 0]}},
                    }
                    initial = self.gate.run(self.source, 需要确认=needs_confirmation, unique_id="diagnostic",
                                            prompt=original_prompt)["ui"]["eagle_review"][0]
                    if needs_confirmation:
                        self.gate.run(unique_id="diagnostic", 确认令牌=initial["token"])
                    status, live = self.preview(initial["candidate_id"], editor={"enabled": True, "exposure": 1})
                    self.assertEqual(200, status, live)
                    prompt = deepcopy(original_prompt)
                    prompt["diagnostic"]["inputs"]["确认令牌"] = live["token"]
                    prompt["sampler"]["inputs"]["seed"] = 999
                    filtered = make_prompt_filter(NODE_CLASS_MAPPINGS, registry)({"prompt": prompt})
                    self.assertEqual({"diagnostic", "downstream"}, set(filtered["prompt"]))
                    self.assertEqual("EagleReviewGateResume", filtered["prompt"]["diagnostic"]["class_type"])
                    self.assertIs(needs_confirmation, filtered["prompt"]["diagnostic"]["inputs"]["需要确认"])
                    valid, error, outputs, node_errors = asyncio.run(validate_prompt(
                        "retained-edit-fixture", filtered["prompt"], filtered.get("partial_execution_targets")))
                    self.assertTrue(valid, (error, node_errors))
                    server = SimpleNamespace(client_id=None, last_node_id=None, sockets_metadata={}, send_sync=lambda *_args: None)
                    executor = PromptExecutor(server, cache_type=False, cache_args={"ram": 0.0, "ram_inactive": 0.0})
                    run = executor.execute(filtered["prompt"], "retained-edit-fixture", filtered.get("extra_data", {}),
                                           execute_outputs=outputs) or executor
                    self.assertTrue(run.success, run.status_messages)
                    self.assertEqual(1, len(received), "only the intended downstream consumes one edited image batch")
                    self.assertAlmostEqual(.352126, float(received[0][0, 0, 0, 0]), places=4)
                    self.assertGreater(float((received[0] - self.source).abs().max()), .08)
                    self.assertEqual("approved", run.history_result["outputs"]["diagnostic"]["eagle_review"][0]["state"])
                    spent = self.gate.run(unique_id="diagnostic", 确认令牌=live["token"])
                    self.assertEqual("expired", spent["ui"]["eagle_review"][0]["state"])


if __name__ == "__main__":
    unittest.main()

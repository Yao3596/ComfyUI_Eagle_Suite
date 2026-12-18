"""Prompt-style routing and actual API payloads, with every request mocked."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if os.environ.get("COMFYUI_ROOT"):
    sys.path.insert(0, os.environ["COMFYUI_ROOT"])
SPEC = importlib.util.spec_from_file_location("eagle_api_style_test_package", ROOT / "__init__.py",
    submodule_search_locations=[str(ROOT)])
package = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = package
SPEC.loader.exec_module(package)
api = sys.modules[SPEC.name + ".eagle_suite.api_model_loader"]
formats = sys.modules[SPEC.name + ".eagle_suite.prompt_format"]

H3 = "MiniMax H3 官方提示词 Skill"
KREA = "Krea2"
BASE_TITLE = "# Video Prompt Writing Guide (T2VA / I2VA / FL2VA / L2VA)"
REF_TITLE = "# Full-Reference Mode Rewrite Output Format Guide"
BASE_RESULT = '''How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 2) aligns with the 8.00-second mark of the target video.

integrated_multimodal_description: [Shot 1] A woman in a blue coat opens the door.
    She (S1) says: <d>[Chinese] 保留原话，别改标点！</d>
[Shot 2] At 00:04.000, the camera cuts to her hand below the sign "OPEN_LATE".

overall_soundscape: Footsteps, a door latch, and quiet rain.

non_diegetic_music: No background music.'''
REF_RESULT = '''subject_definitions:
<Subject 1> is the woman from <Picture 1>.
<Audio 1> is the supplied voice reference.

summary: A single 8.00-second shot follows <Subject 1>.

retention_analysis:
<Subject 1> (appears in [Shot 1]): fully_preserved - the blue coat and facial identity.

detailed_description: Cinematic, restrained blue and amber lighting.
[Shot 1] <Subject 1> (S1) turns toward the window and says: <d>[Chinese] 现在出发。</d>

overall_soundscape: Quiet footsteps and rain.

non_diegetic_music: No background music.'''


class StylesTests(unittest.TestCase):
    def setUp(self):
        self.node = api.EagleAPIUnifiedNode()
        self.config = dict(api_config_key="fixture-key-never-real", api_config_url="https://example.invalid/v1",
            api_config_model="fixture-llm", system_template="custom", system_prompt="Keep the user's constraints.",
            filter_intro=True, temperature=.1, max_tokens=4096, seed=-1, top_p=1., response_format="text",
            batch_mode="first", max_image_size=1024, timeout=30)

    def invoke(self, style, prompt, reply, **kwargs):
        response = mock.Mock(status_code=200)
        response.json.return_value = {"choices": [{"message": {"content": reply}}], "usage": {"total_tokens": 7}}
        with mock.patch.object(api, "_load_config", return_value={}), \
             mock.patch.object(api, "_save_api_config"), \
             mock.patch.object(api._cfg, "get_profile", return_value={}), \
             mock.patch.object(api.requests, "post", return_value=response) as post, \
             mock.patch.object(api.logger, "debug") as log_debug, \
             mock.patch.object(api, "_tensor_to_base64", return_value=["fixture-base64"]):
            result = self.node.process(prompt_model_type=style, user_prompt=prompt, **{**self.config, **kwargs})
        self.assertNotIn("fixture-key-never-real", "".join(result) + str(log_debug.call_args_list))
        payload = post.call_args.kwargs["json"] if post.called else None
        return result, payload

    def test_api_dropdown_exposes_both_styles_without_changing_local_llm_presets(self):
        choices = api.EagleAPIUnifiedNode.INPUT_TYPES()["required"]["prompt_model_type"][0]
        self.assertIn(H3, choices)
        self.assertIn(KREA, choices)
        self.assertTrue(api.EagleAPIUnifiedNode.VALIDATE_INPUTS(H3))
        self.assertTrue(api.EagleAPIUnifiedNode.VALIDATE_INPUTS(KREA))
        self.assertNotIn(H3, formats.PROMPT_PRESETS)
        self.assertNotIn(KREA, formats.PROMPT_PRESETS)
        self.assertNotIn("SD3", choices)

    def test_h3_base_injects_pinned_guide_and_preserves_output_layout_and_timing(self):
        prompt = 'mode: FL2VA\n8 seconds. Picture 1 is the first frame, Picture 2 the last. 保留原话，别改标点！'
        (text, status, history), payload = self.invoke(H3, prompt, BASE_RESULT)
        self.assertTrue(status.startswith("✅"), status)
        self.assertEqual(BASE_RESULT, text)
        self.assertEqual(BASE_RESULT, json.loads(history)[-1]["content"])
        system = payload["messages"][0]["content"]
        self.assertIn(BASE_TITLE, system)
        self.assertNotIn(REF_TITLE, system)
        self.assertIn("Keep the user's constraints.", system)
        user = payload["messages"][-1]["content"]
        self.assertTrue(user.startswith(prompt))
        self.assertIn("integrated_multimodal_description", user[len(prompt):])
        self.assertIn("non_diegetic_music", user[len(prompt):])

    def test_h3_ref2va_uses_six_sections_and_keeps_reference_labels(self):
        prompt = "mode: Ref2VA\nKeep <Subject 1> from <Picture 1>, use <Audio 1>; 8 seconds."
        (text, status, _), payload = self.invoke(H3, prompt, REF_RESULT)
        self.assertTrue(status.startswith("✅"), status)
        self.assertEqual(REF_RESULT, text)
        system = payload["messages"][0]["content"]
        self.assertIn(REF_TITLE, system)
        self.assertNotIn(BASE_TITLE, system)
        suffix = payload["messages"][-1]["content"][len(prompt):]
        fields = ("subject_definitions", "summary", "retention_analysis", "detailed_description",
                  "overall_soundscape", "non_diegetic_music")
        positions = [suffix.index(field) for field in fields]
        self.assertEqual(sorted(positions), positions)

    def test_explicit_ref_mode_overrides_two_image_keyframe_guess_and_keeps_multimodal_input(self):
        prompt = "mode: Ref2VA\nImage 1 supplies the character; image 2 supplies the drawing style."
        (text, status, _), payload = self.invoke(H3, prompt, REF_RESULT, image_1=object(), image_2=object())
        self.assertTrue(status.startswith("✅"), status)
        self.assertEqual(REF_RESULT, text)
        self.assertIn(REF_TITLE, payload["messages"][0]["content"])
        content = payload["messages"][-1]["content"]
        self.assertEqual(["image_url", "image_url", "text"], [item["type"] for item in content])
        self.assertTrue(content[-1]["text"].startswith(prompt))

    def test_unlabelled_multi_image_h3_request_fails_before_any_request(self):
        (text, status, _), payload = self.invoke(H3, "Make an 8 second clip.", BASE_RESULT,
            image_1=object(), image_2=object())
        self.assertEqual("", text)
        self.assertIn("模式", status)
        self.assertIsNone(payload)

    def test_text_and_single_image_defaults_select_base_guide(self):
        for images in ({}, {"image_1": object()}):
            with self.subTest(images=len(images)):
                (_, status, _), payload = self.invoke(H3, "A calm 6 second scene.", BASE_RESULT, **images)
                self.assertTrue(status.startswith("✅"), status)
                self.assertIn(BASE_TITLE, payload["messages"][0]["content"])
                self.assertNotIn(REF_TITLE, payload["messages"][0]["content"])

    def test_explicit_mode_header_takes_precedence_over_comparison_in_body(self):
        (_, status, _), payload = self.invoke(H3, "mode: Ref2VA\nUse the reference assets, unlike I2VA.", REF_RESULT)
        self.assertTrue(status.startswith("✅"), status)
        self.assertIn(REF_TITLE, payload["messages"][0]["content"])

    def test_h3_json_transport_conflict_is_reported_before_any_request(self):
        (text, status, _), payload = self.invoke(H3, "mode: T2VA\nA 6 second shot.", BASE_RESULT,
            response_format="json_object")
        self.assertEqual("", text)
        self.assertIn("text", status)
        self.assertIsNone(payload)

    def test_h3_output_formatter_does_not_flatten_sections_indentation_or_labels(self):
        for expected in (BASE_RESULT, REF_RESULT):
            self.assertEqual(expected, formats.format_output("\n" + expected + "\n", H3))

    def test_krea2_payload_asks_for_concrete_prose_and_keeps_subject_constraints(self):
        prompt = ('Use the supplied artist-style description for Sailor Mercury standing by a window: '
                  'crisp tapered linework, flat cel shading, cool blue palette, matte fabric, soft side lighting; '
                  'blue bob, blue eyes, white-and-blue sailor uniform; no weapon; quiet composition. '
                  'Keep the sign "HELLO_世界".')
        reply = ('Sailor Mercury stands by a window, her blue bob and blue eyes framed by crisp tapered linework. '
                 'A cool blue palette, flat cel shading and matte fabric define her white-and-blue sailor uniform. '
                 'Soft side lighting and a quiet, balanced composition keep her empty hands visible beside the sign "HELLO_世界".')
        (text, status, _), payload = self.invoke(KREA, prompt, reply)
        self.assertTrue(status.startswith("✅"), status)
        self.assertEqual(reply, text)
        self.assertTrue(payload["messages"][-1]["content"].startswith(prompt))
        system = payload["messages"][0]["content"].lower()
        for feature in ("linework", "palette", "shading", "material", "lighting", "composition", "identity",
                        "english", "unknown", "do not invent", "danbooru", "weights"):
            self.assertIn(feature, system)
        self.assertIn("Krea 2", payload["messages"][0]["content"])
        self.assertNotIn("Stable Diffusion", text)

    def test_krea2_preserves_supplied_unknown_artist_constraints_without_fabricating_facts(self):
        prompt = "Artist: UnknownFixtureArtist. Only supplied style facts: thin ink lines and two flat colors. No extra props."
        reply = "A still portrait drawn with thin ink lines and two flat colors, without extra props."
        (text, _, _), payload = self.invoke(KREA, prompt, reply)
        self.assertEqual(reply, text)
        self.assertTrue(payload["messages"][-1]["content"].startswith(prompt))
        self.assertIn("do not invent", payload["messages"][0]["content"].lower())

    def test_bundled_h3_resources_match_pinned_director_skill_and_have_license_notice(self):
        directory = ROOT / "eagle_suite/prompt_resources/minimax_h3"
        manifest = json.loads((directory / "manifest.json").read_text("utf8"))
        self.assertEqual("a107547fa669c509b8e6363fe18378d46ab3066c", manifest["source_commit"])
        for filename, expected in manifest["files"].items():
            raw = (directory / filename).read_bytes()
            self.assertEqual(expected["sha256"], hashlib.sha256(raw).hexdigest(), filename)
        self.assertIn("MiniMax H3 Community License Agreement", (directory / "NOTICE").read_text("utf8"))
        self.assertIn("Documentation", (directory / "LICENSE").read_text("utf8"))

    def test_missing_or_corrupt_official_resource_fails_before_model_request(self):
        h3 = sys.modules[SPEC.name + ".eagle_suite.h3_prompt_style"]
        license_bytes = (ROOT / "eagle_suite/prompt_resources/minimax_h3/LICENSE").read_bytes()
        for corrupt in (False, True):
            with self.subTest(corrupt=corrupt), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                if corrupt:
                    (folder / "LICENSE").write_bytes(license_bytes)
                    (folder / "SKILL.md").write_text("not the official pinned skill", "utf8")
                h3.load_official_document.cache_clear()
                try:
                    with mock.patch.object(h3, "_RESOURCE_DIR", folder):
                        (text, status, _), payload = self.invoke(H3, "mode: T2VA\nA calm scene.", BASE_RESULT)
                    self.assertEqual("", text)
                    self.assertIn("校验失败" if corrupt else "资源缺失", status)
                    self.assertIsNone(payload)
                finally:
                    h3.load_official_document.cache_clear()

    def test_h3_chinese_full_reference_request_uses_ref_guide_without_network_lookup(self):
        (_, status, _), payload = self.invoke(H3, "全参考模式，保持图像中的角色，8 秒。", REF_RESULT)
        self.assertTrue(status.startswith("✅"), status)
        self.assertIn(REF_TITLE, payload["messages"][0]["content"])


if __name__ == "__main__":
    unittest.main()

# -*- coding: utf-8 -*-
"""Offline tests for model-authored H3 sampling-round cards."""

from copy import deepcopy
import json
import unittest
from unittest.mock import patch

from test_h3_pipeline import h3_director


class H3CardRoundAuthoringTests(unittest.TestCase):
    def setUp(self):
        self.project = {
            "mode": "r2v", "foundation": "Kai wears a red cape throughout.",
            "mediaRefs": [
                {"type": "image", "filename": "kai.png", "name": "Kai", "role": "subject_person"},
                {"type": "image", "filename": "unused.png", "name": "Unused", "role": "subject_person"},
            ],
            "skill": {"hint": "Set the scene at dawn."},
        }
        self.scene = {
            "id": 12, "title": "The Pier", "defaultSeconds": 5, "lockTiming": True,
            "preamble": "[Shot 1] Kai stands facing the dock.",
            "shots": [{"content": "Old structured shot"}],
            "dialogues": [{"role": "Kai", "text": "Old spoken line."}],
            "disabledTokens": ["<Picture 2>"],
        }
        self.api_config = ("synthetic-secret", "https://example.invalid/v1", "synthetic-model")

    def author(self, **kwargs):
        author = getattr(h3_director, "author_h3_card_round", None)
        self.assertIsNotNone(author, "The sampling card authoring helper is missing")
        return author(self.project, self.scene, api_config=self.api_config, nonce="take-004", **kwargs)

    @staticmethod
    def answer(preamble, creative_tags, **extra):
        return json.dumps({"preamble": preamble, "creativeTags": creative_tags, **extra})

    def test_model_card_carries_fresh_script_and_tags_without_reusing_scene_rows(self):
        source = deepcopy((self.project, self.scene))
        script = "[Shot 1] Kai <Picture 1> intercepts a drifting ferry with a rope."
        tags = ["low angle", "rope rescue", "golden mist"]
        with patch.object(h3_director, "_call_llm", return_value=self.answer(
            script, tags, shots=[{"content": "Unexpected structured row"}],
            dialogues=[{"role": "Kai", "text": "Grab the rope!", "time": "00:02.000"}],
        )) as call:
            result = self.author(director_skill="## Director guide\nUse a readable blocking plan.")

        self.assertEqual(script, result["preamble"])
        self.assertEqual(tags, result["creativeTags"])
        self.assertEqual([], result["shots"])
        self.assertEqual("Grab the rope!", result["dialogues"][0]["text"])
        self.assertEqual(source, (self.project, self.scene))
        self.assertNotIn("synthetic-secret", json.dumps(result))
        prompt = call.call_args.args[3]
        for phrase in ("take-004", "red cape", "Set the scene at dawn.", "creativeTags", "readable blocking plan"):
            self.assertIn(phrase, prompt)
        self.assertNotIn("Old structured shot", prompt)

    def test_retries_once_when_model_repeats_a_recent_script(self):
        first = self.answer("[SHOT 1]   A lantern slides across the pier.", ["tracking"])
        second = self.answer("[Shot 1] A storm forces Kai to climb the mast.", ["storm silhouette"])
        with patch.object(h3_director, "_call_llm", side_effect=(first, second)) as call:
            result = self.author(recent_prompts=["[Shot 1] A lantern slides across the pier!"])
        self.assertEqual("[Shot 1] A storm forces Kai to climb the mast.", result["preamble"])
        self.assertEqual(2, call.call_count)

    def test_fails_after_two_reused_tag_sets_regardless_of_order(self):
        response = self.answer("[Shot 1] An overhead crane moves behind a stack of crates.", ["LANTERN glow", "Crane move"])
        with patch.object(h3_director, "_call_llm", return_value=response) as call:
            with self.assertRaisesRegex(ValueError, "重复"):
                self.author(recent_tags=[[" crane move ", "lantern glow"]])
        self.assertEqual(2, call.call_count)

    def test_hallucinated_and_disabled_media_slots_are_rejected(self):
        for token in ("<Picture 99>", "<Picture 2>", "<Subject 2>", "@ref12"):
            with self.subTest(token=token), patch.object(h3_director, "_call_llm", return_value=self.answer(
                f"[Shot 1] Follow the figure in {token}.", ["Dutch angle"],
            )) as call:
                with self.assertRaisesRegex(ValueError, "素材"):
                    self.author()
                self.assertEqual(2, call.call_count)

    def test_missing_model_and_inference_error_do_not_fall_back_to_preset_content(self):
        author = getattr(h3_director, "author_h3_card_round", None)
        self.assertIsNotNone(author, "The sampling card authoring helper is missing")
        with patch.object(h3_director, "_call_llm") as call:
            with self.assertRaisesRegex(ValueError, "模型"):
                author(self.project, self.scene, nonce="take-004")
        call.assert_not_called()
        with patch.object(h3_director, "_call_llm", side_effect=RuntimeError("model unavailable")) as call:
            with self.assertRaisesRegex(RuntimeError, "model unavailable"):
                self.author()
        self.assertEqual(1, call.call_count)


if __name__ == "__main__":
    unittest.main(verbosity=2)

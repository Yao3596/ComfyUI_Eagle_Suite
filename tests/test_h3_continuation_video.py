# -*- coding: utf-8 -*-
"""Per-scene rolling H3 VIDEO reference bindings and checkpoint identity."""

from copy import deepcopy
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

import numpy as np
import torch

from test_h3_pipeline import h3_director, h3_nodes, h3_routes, h3_state, media_utils


class H3ContinuationVideoTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(h3_nodes.folder_paths, "get_input_directory", return_value=str(root)))
        self.output = root / "output"
        self.enterContext(patch.object(h3_nodes.folder_paths, "get_output_directory", return_value=str(self.output)))
        self.enterContext(patch.object(h3_nodes.folder_paths, "get_temp_directory", return_value=str(root / "temp")))
        self.path = root / "h3_director" / ("media_continuation_" + "a" * 32 + ".mp4")
        self.path.parent.mkdir()
        self.path.write_bytes(b"MP4 fixture")
        self.descriptor = {"filename": self.path.name, "subfolder": "h3_director", "type": "input", "duration": 2.5, "slot": 1}
        self.image = torch.zeros(1, 8, 8, 3)
        self.old_video = torch.zeros(60, 8, 8, 3)
        self.new_video = torch.ones(60, 8, 8, 3)
        self.audio = {"waveform": torch.ones(1, 1, 8), "sample_rate": 8}

    def bundle(self, image_count=1, video_count=0, audio_count=0):
        return {
            "media_mapping": json.dumps([
                {"type": kind, "filename": f"{kind}_{i}"}
                for kind, count in (("image", image_count), ("video", video_count), ("audio", audio_count))
                for i in range(count)
            ]),
            "ref_images": [self.image] * image_count,
            "video_slots": [self.old_video] * video_count,
            "video_audio_slots": [self.audio] * video_count,
            "audio_slots": [self.audio] * audio_count,
        }

    @staticmethod
    def route(shots, bundle, prompt, current_index=0):
        return h3_nodes._prepare_reference_condition({
            "plan": {"shots": shots}, "current_index": current_index,
        }, bundle, prompt)

    def test_appends_reference_for_one_scene_without_changing_the_global_bundle(self):
        bundle = self.bundle()
        shots = [{}, {"continuation_video": self.descriptor, "scene_reference_tags": ["<Video 1>"]}]
        with patch.object(h3_nodes, "_load_video_tensor", create=True, return_value=self.new_video) as load:
            _, first, _ = self.route(shots, bundle, "The pier")
            compiled, second, report = self.route(shots, bundle, "Action follows <Video 1>", current_index=1)
        self.assertEqual([], first["video"])
        self.assertEqual([], bundle["video_slots"])
        self.assertIs(self.new_video, second["video"][0]["value"])
        self.assertIs(self.image, second["image"][0]["value"])
        self.assertIsNone(second["video"][0]["paired_audio"])
        self.assertEqual("continuation_source", report["active"][-1]["role"])
        self.assertIn("<Video 1>", compiled)
        load.assert_called_once()

    def test_replaces_only_the_last_slot_when_video_capacity_is_full(self):
        descriptor = {**self.descriptor, "slot": 3}
        bundle = self.bundle(video_count=3)
        shot = {"continuation_video": descriptor}
        with patch.object(h3_nodes, "_load_video_tensor", create=True, return_value=self.new_video):
            _, bindings, _ = self.route([shot], bundle, "Scene direction")
        self.assertIs(self.old_video, bindings["video"][0]["value"])
        self.assertIs(self.old_video, bindings["video"][1]["value"])
        self.assertIs(self.new_video, bindings["video"][2]["value"])
        self.assertIsNone(bindings["video"][2]["paired_audio"])
        self.assertIs(self.old_video, bundle["video_slots"][2])
        self.assertIs(self.audio, bundle["video_audio_slots"][2])

    def test_rejects_missing_mixed_capacity_and_foreign_paths_before_decode(self):
        with patch.object(h3_nodes, "_load_video_tensor", create=True) as load:
            with self.assertRaisesRegex(ValueError, "12"):
                self.route([{"continuation_video": self.descriptor}], self.bundle(image_count=9, audio_count=3), "Scene")
            with self.assertRaisesRegex(ValueError, "路径"):
                foreign = {**self.descriptor, "subfolder": "../other"}
                self.route([{"continuation_video": foreign}], self.bundle(), "Scene")
        load.assert_not_called()

    def test_next_scene_reference_change_preserves_prior_shot_identity(self):
        authored = {"shots": [{"id": "accepted"}, {"id": "next", "continuation_video": self.descriptor}]}
        changed = deepcopy(authored)
        changed["shots"][1]["continuation_video"]["filename"] = "another take"
        self.assertEqual(1, h3_state._first_changed_shot(authored, changed))

    async def test_signed_take_authors_and_compiles_only_the_next_scene_without_restarting_the_run(self):
        project = {"mode": "r2v", "fps": 24, "mediaRefs": [
            {"type": "image", "filename": "cast.png", "name": "Kai", "role": "subject_person"},
            *[
                {"type": "video", "filename": f"old-{index}.mp4", "name": f"Old motion {index}",
                 "role": "motion_reference", "duration": 3, "trimEnd": 3}
                for index in (1, 2, 3)
            ],
        ]}
        original_project = deepcopy(project)
        source_scene = {"id": 17, "title": "The pier", "defaultSeconds": 5,
                        "preamble": "Kai <Picture 1> takes a step using <Video 3>."}
        first_plan = h3_director.compile_h3_params(project, [source_scene], "rolling-test")
        self.assertTrue(first_plan["preflight"]["ok"], first_plan["preflight"])
        state = h3_state.init_state(first_plan, self.output)
        clip = Path(state["base_dir"]) / "shots" / "shot_01" / "clip_r0001.mp4"
        frames = np.zeros((120, 8, 8, 3), dtype=np.uint8)
        frames[-24:] = 255
        media_utils.frames_to_video(frames, clip, fps=24)
        h3_state.record_shot_result(state, clip, delivered_frames=120, decision="approved")
        state, _, _ = h3_state.advance(state, decision="approve")
        h3_state.save_state(state)

        response = await h3_routes.post_continuation_frame(SimpleNamespace(text=AsyncMock(return_value=json.dumps({
            "run_id": state["run_name"], "index": 0, "revision": 1, "include_video": True,
        }))))
        self.assertEqual(200, response.status, response.text)
        exported = json.loads(response.body)
        approved_video = {**exported["video"], "slot": 3}
        requested_video = {**approved_video, "duration": 99}
        with patch.object(h3_director, "_call_llm", return_value=json.dumps({
            "sceneTitle": "The crossing", "preamble": "Kai <Picture 1> keeps the movement from <Video 3> and crosses.",
        })) as call:
            result = h3_director.run_director_skill(project, [source_scene], {
                "sceneId": 17, "operation": "continue_scene", "continuation": {**exported, "video": requested_video},
            }, api_config=("test-key", "https://example.invalid/v1", "test-model"))
        self.assertIsNone(result["error"], result)
        self.assertEqual(approved_video, result["continuationVideo"])
        self.assertIn("<Video 3>: video", call.call_args.args[3])
        self.assertEqual({"image"}, set(call.call_args.kwargs))
        self.assertEqual((255, 255, 255), call.call_args.kwargs["image"].getpixel((0, 0)))
        self.assertEqual(original_project, project)

        next_scene = {
            "id": 18, "title": result["sceneTitle"], "defaultSeconds": 5,
            "preamble": result["preamble"], "continuationVideo": result["continuationVideo"],
            "narrativeContinuation": True,
        }
        combined = h3_director.compile_h3_params(project, [source_scene, next_scene], "rolling-test")
        self.assertTrue(combined["preflight"]["ok"], combined["preflight"])
        self.assertEqual(first_plan["shots"][0], combined["shots"][0])
        self.assertEqual(first_plan["reference_media"], combined["reference_media"])
        self.assertEqual(first_plan["compatibility"]["generation_fingerprint"], combined["compatibility"]["generation_fingerprint"])
        authored = combined["shots"][1]
        self.assertEqual(approved_video, authored["continuation_video"])
        self.assertIn("<Video 3>", authored["scene_reference_tags"])
        self.assertIn("上一段已批准视频", authored["prompt"])
        self.assertNotIn("Old motion 3", authored["prompt"])

        resumed = h3_state.init_state(combined, self.output)
        self.assertEqual(1, resumed["current_index"])
        self.assertEqual(2, resumed["total_shots"])
        self.assertEqual(str(clip), resumed["shots"][0]["clip"])
        _, grouped, report = h3_nodes._prepare_reference_condition(resumed, self.bundle(video_count=3), authored["prompt"])
        self.assertEqual(["<Video 3>"], [entry["source_tag"] for entry in grouped["video"]])
        self.assertTrue(torch.equal(torch.ones(3), grouped["video"][0]["value"][-1, 0, 0]))
        self.assertEqual("<Video 1>", report["active"][-1]["native"])


if __name__ == "__main__":
    unittest.main(verbosity=2)

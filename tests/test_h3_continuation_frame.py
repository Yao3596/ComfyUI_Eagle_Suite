# -*- coding: utf-8 -*-
"""Synthetic regression tests for exporting an approved H3 take's tail frame."""

import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit

import numpy as np
from PIL import Image
import torch

from test_h3_pipeline import h3_routes, h3_state, media_utils

from eagle_suite_test_package.eagle_suite.h3_pipeline.review_runtime import review_preview_url


class H3ContinuationFrameTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.output = self.root / "output"
        self.temp = self.root / "temp"
        self.input = self.root / "input"
        self.enterContext(patch.object(h3_routes.folder_paths, "get_output_directory", return_value=str(self.output)))
        self.enterContext(patch.object(h3_routes.folder_paths, "get_temp_directory", return_value=str(self.temp)))
        self.enterContext(patch.object(h3_routes.folder_paths, "get_input_directory", return_value=str(self.input)))
        self.plan = {
            "version": 2,
            "run_name": "test_story",
            "shots": [{"id": "scene_00_first", "source_scene_id": "17"}],
            "compatibility": {},
        }

    def start_run(self, output=None):
        return h3_state.init_state(self.plan, output or self.output)

    def save_take(self, state, revision=1, decision="approved", latent=None):
        clip = Path(state["base_dir"]) / "shots" / "shot_01" / f"clip_r{revision:04d}.mp4"
        clip.parent.mkdir(parents=True, exist_ok=True)
        clip.write_bytes(b"checkpoint fixture")
        h3_state.record_shot_result(
            state, clip, delivered_frames=2, decision=decision,
            meta={"revision": revision, "latent": str(latent) if latent else ""},
        )
        h3_state.save_state(state)
        return clip

    def preview_token(self, state, clip):
        return parse_qs(urlsplit(review_preview_url(state["base_dir"], clip)).query)["clip"][0]

    async def export(self, **fields):
        body = {"run_id": self.plan["run_name"], "index": 0, "revision": 1, **fields}
        router = getattr(h3_routes, "post_continuation_frame", None)
        self.assertIsNotNone(router, "The H3 continuation frame route is missing")
        return await router(SimpleNamespace(text=AsyncMock(return_value=json.dumps(body))))

    def read_frame(self, response):
        self.assertEqual(200, response.status, response.text)
        result = json.loads(response.body)
        self.assertEqual("ok", result["status"])
        frame = result["frame"]
        self.assertEqual("temp", frame["type"])
        self.assertEqual("eagle_h3_continuations", frame["subfolder"])
        self.assertRegex(frame["filename"], r"^[0-9a-f]{32}\.png$")
        with Image.open(self.temp / frame["subfolder"] / frame["filename"]) as image:
            return result, image.getpixel((0, 0))

    async def test_exports_last_checkpoint_image_from_requested_approved_revision(self):
        state = self.start_run()
        latent = Path(state["base_dir"]) / "shots" / "shot_01" / "clip_r0001.pt"
        self.save_take(state, latent=latent)
        torch.save({"context_frames": torch.tensor([
            [[[1.0, 0.0, 0.0]]],
            [[[0.0, 1.0, 0.0]]],
        ])}, latent)
        self.save_take(state, revision=2, decision="pending")

        result, pixel = self.read_frame(await self.export())
        self.assertEqual((0, 255, 0), pixel)
        self.assertEqual(("test_story", 0, 1), (result["run_id"], result["index"], result["revision"]))
        self.assertEqual("scene_00_first", result["shot_id"])
        self.assertEqual("17", result["scene_id"])

    async def test_decodes_last_delivered_frame_when_checkpoint_has_no_image(self):
        state = self.start_run()
        clip = self.save_take(state)
        frames = np.zeros((2, 8, 8, 3), dtype=np.uint8)
        frames[-1] = 255
        media_utils.frames_to_video(frames, clip, fps=24)

        _, pixel = self.read_frame(await self.export())
        self.assertEqual((255, 255, 255), pixel)

    async def test_pending_take_does_not_export_even_with_its_preview_token(self):
        state = self.start_run()
        clip = self.save_take(state, decision="reviewing")
        response = await self.export(preview_token=self.preview_token(state, clip), include_video=True)
        self.assertEqual(409, response.status, response.text)
        self.assertFalse(self.temp.exists())
        self.assertFalse(self.input.exists())

    async def test_optional_video_is_an_exact_durable_copy_bound_to_the_tail_signature(self):
        state = self.start_run()
        clip = self.save_take(state)
        frames = np.zeros((48, 8, 8, 3), dtype=np.uint8)
        frames[-8:] = 255
        media_utils.frames_to_video(frames, clip, fps=24)

        ordinary, _ = self.read_frame(await self.export())
        self.assertNotIn("video", ordinary)
        self.assertFalse(self.input.exists())
        result, pixel = self.read_frame(await self.export(include_video=True))
        descriptor = result.get("video")
        self.assertIsNotNone(descriptor, "Video was requested for the approved take")
        self.assertEqual(("input", "h3_director", 2.0), (
            descriptor["type"], descriptor["subfolder"], descriptor["duration"],
        ))
        self.assertRegex(descriptor["filename"], r"^media_continuation_[0-9a-f]{32}\.mp4$")
        copy = self.input / descriptor["subfolder"] / descriptor["filename"]
        self.assertEqual(clip.read_bytes(), copy.read_bytes())
        self.assertEqual((255, 255, 255), pixel)
        _, source = h3_routes.load_continuation_frame({**result, "video": {**descriptor, "slot": 1}})
        self.assertEqual(descriptor, source["video"])
        forged = {**descriptor, "filename": "other.mp4", "slot": 1}
        with self.assertRaisesRegex(ValueError, "视频"):
            h3_routes.load_continuation_frame({**result, "video": forged})
        repeated, _ = self.read_frame(await self.export(include_video=True))
        self.assertEqual(descriptor, repeated["video"])
        self.assertEqual([copy], list(copy.parent.glob("*.mp4")))

    async def test_custom_run_uses_only_the_matching_signed_clip(self):
        default = self.start_run()
        self.save_take(default, decision="pending")
        custom = self.start_run(self.root / "custom")
        latent = Path(custom["base_dir"]) / "shots" / "shot_01" / "clip_r0001.pt"
        clip = self.save_take(custom, latent=latent)
        torch.save({"context_frames": torch.ones((1, 1, 1, 3))}, latent)
        other_clip = self.save_take(custom, revision=2, decision="pending")

        _, pixel = self.read_frame(await self.export(preview_token=self.preview_token(custom, clip)))
        self.assertEqual((255, 255, 255), pixel)
        wrong_clip = await self.export(preview_token=self.preview_token(custom, other_clip))
        self.assertEqual(403, wrong_clip.status, wrong_clip.text)
        wrong_run = await self.export(run_id="another_story", preview_token=self.preview_token(custom, clip))
        self.assertEqual(403, wrong_run.status, wrong_run.text)

    async def test_same_named_runs_use_separate_memory_keys(self):
        results = []
        for output in (self.output, self.root / "custom"):
            run = self.start_run(output)
            latent = Path(run["base_dir"]) / "shots" / "shot_01" / "clip_r0001.pt"
            clip = self.save_take(run, latent=latent)
            torch.save({"context_frames": torch.ones((1, 1, 1, 3))}, latent)
            token = self.preview_token(run, clip)
            first, _ = self.read_frame(await self.export(preview_token=token))
            second, _ = self.read_frame(await self.export(preview_token=token))
            self.assertEqual(first["run_key"], second["run_key"])
            results.append(first)
        self.assertNotEqual(results[0]["run_key"], results[1]["run_key"])
        with self.assertRaisesRegex(ValueError, "运行不匹配"):
            h3_routes.load_continuation_frame({**results[1], "run_key": results[0]["run_key"]})

    async def test_rejects_manifest_paths_outside_the_authorized_run(self):
        state = self.start_run()
        foreign = self.root / "foreign.pt"
        torch.save({"context_frames": torch.ones((1, 1, 1, 3))}, foreign)
        self.save_take(state, latent=foreign)

        response = await self.export()
        self.assertEqual(403, response.status, response.text)
        self.assertFalse(self.temp.exists())

    async def test_rejects_noninteger_revision(self):
        response = await self.export(revision=True)
        self.assertEqual(400, response.status, response.text)


if __name__ == "__main__":
    unittest.main(verbosity=2)

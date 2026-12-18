import copy
import hashlib
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

import av
import torch


REPO = pathlib.Path(__file__).resolve().parents[1]
COMFY_ROOT = os.environ.get("COMFYUI_ROOT")
if COMFY_ROOT:
    sys.path.insert(0, str(pathlib.Path(COMFY_ROOT).expanduser()))
SPEC = importlib.util.spec_from_file_location(
    "eagle_suite_h3_mute_test_package",
    REPO / "__init__.py",
    submodule_search_locations=[str(REPO)],
)
PACKAGE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = PACKAGE
SPEC.loader.exec_module(PACKAGE)

from eagle_suite_h3_mute_test_package.eagle_suite.h3_pipeline import media_utils, nodes, state


def plan(mute=None, count=1, frames=24):
    compatibility = {"fps": 24, "width": 64, "height": 64, "audio_mode": "generated_audio"}
    if mute is not None:
        compatibility["mute_output"] = mute
    return {
        "version": 2, "run_name": "test-mute", "compatibility": compatibility,
        "shots": [{"id": f"scene-{index}", "delivered_frames": frames, "raw_frames": frames}
                  for index in range(count)],
    }


def video_audio_streams(path):
    with av.open(str(path)) as container:
        return [stream.type for stream in container.streams]


def video_packet_hash(path):
    with av.open(str(path)) as container:
        packet_bytes = (bytes(packet) for packet in container.demux(video=0) if packet.size)
        return hashlib.sha256(b"".join(packet_bytes)).hexdigest()


class H3MuteOutputTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = pathlib.Path(directory.name)
        self.waveform = {"waveform": torch.ones((1, 1, 16000)) * 0.2, "sample_rate": 16000}

    def source_clip(self, name, audible):
        output = self.root / name
        command = [media_utils._check_ffmpeg(), "-v", "error", "-f", "lavfi", "-i", "color=s=64x64:r=24:d=1"]
        if audible:
            command += ["-f", "lavfi", "-i", "sine=f=440:r=16000:d=1", "-c:a", "aac"]
        command += ["-c:v", "libx264", "-g", "1", "-bf", "0", "-pix_fmt", "yuv420p", str(output)]
        subprocess.run(command, check=True, capture_output=True)
        return output

    async def test_muted_native_preview_keeps_context_frames_and_the_av_latent(self):
        authored = plan(True, count=2)
        authored["compatibility"]["context_length"] = 5
        run = state.init_state(authored, self.root)
        frames = torch.linspace(0, 1, 24).reshape(24, 1, 1, 1).expand(24, 64, 64, 3).contiguous()
        sampled_latent = {"samples": [torch.ones((1, 16, 2, 2, 2)), torch.full((1, 32, 2, 4), 2.0)]}
        review = await nodes.EagleH3CheckpointReviewNode().execute(
            run, images=frames, images_with_overlap=torch.cat((frames, frames[:1])),
            audio=self.waveform, sampled_latent=sampled_latent,
        )
        preview, saved_state, *_, take, manifest = review["result"]
        clip = pathlib.Path(media_utils._resolve_video_path(preview))
        self.assertEqual(["video"], video_audio_streams(clip))
        self.assertEqual(["video"], video_audio_streams(take["overlap_clip"]))
        self.assertFalse(take["audio"])
        checkpoint = pathlib.Path(take["checkpoint"])
        self.assertFalse(clip.with_suffix(".wav").exists())
        self.assertFalse(json.loads(checkpoint.read_text(encoding="utf-8"))["audio"])
        self.assertFalse(manifest["shots"][0]["audio"])
        saved_state["current_index"] = 1
        restored, source = nodes._previous_latent_from_state(saved_state, 1)
        self.assertEqual("checkpoint", source)
        for expected, actual in zip(sampled_latent["samples"], restored["samples"], strict=True):
            self.assertTrue(torch.equal(expected, actual))
        restored_frames, count, _ = nodes._previous_frames_from_state(saved_state, 1, 5)
        self.assertEqual(5, count)
        self.assertTrue(torch.equal(frames[-5:], restored_frames))

    async def test_muted_pending_preview_can_be_approved_with_a_connected_audio_port(self):
        run = state.init_state(plan(True), self.root, mode="interactive")
        preview, saved, _ = nodes.EagleH3SegmentCheckpointNode().execute(
            run, images=torch.zeros((24, 64, 64, 3)),
        )
        approved = await nodes.EagleH3CheckpointReviewNode().execute(
            saved, audio=self.waveform, review_decision="approve",
        )
        self.assertTrue(approved["result"][4])
        self.assertEqual(media_utils._resolve_video_path(preview), approved["result"][5])
        self.assertEqual(1, len(approved["result"][7]["revisions"]))

    def test_muted_video_checkpoint_remuxes_sound_losslessly_and_copies_silent_inputs(self):
        audible = self.source_clip("audible.mp4", audible=True)
        silent = self.source_clip("silent.mp4", audible=False)
        # An extra valid MP4 free-space atom disappears on remux. A byte-identical
        # checkpoint therefore proves no remux or re-encode of the silent input.
        silent.write_bytes(silent.read_bytes() + b"\x00\x00\x00\x0cfreeflag")
        node = nodes.EagleH3SegmentCheckpointNode()
        for source in (audible, silent):
            with self.subTest(source=source.name):
                run = state.init_state(plan(True), self.root, run_name_override=source.stem)
                preview, saved, summary = node.execute(run, video=str(source))
                self.assertTrue(preview, summary)
                clip = pathlib.Path(media_utils._resolve_video_path(preview))
                self.assertEqual(["video"], video_audio_streams(clip))
                self.assertEqual(video_packet_hash(source), video_packet_hash(clip))
                self.assertFalse(saved["shots"][0]["audio"])
                if source == silent:
                    self.assertEqual(silent.read_bytes(), clip.read_bytes())
        self.assertEqual(["video", "audio"], video_audio_streams(audible))

    def test_trimming_an_audible_video_keeps_only_the_requested_video_frames(self):
        source = self.source_clip("to-trim.mp4", audible=True)
        run = state.init_state(plan(True, frames=12), self.root)
        preview, saved, summary = nodes.EagleH3SegmentCheckpointNode().execute(
            run, video=str(source), trim_start=0.25, trim_end=0.75,
        )
        self.assertTrue(preview, summary)
        clip = media_utils._resolve_video_path(preview)
        self.assertEqual(["video"], video_audio_streams(clip))
        self.assertEqual(12, media_utils.probe_decoded_frame_count(clip))
        self.assertFalse(saved["shots"][0]["audio"])

    def test_manifest_export_mutes_legacy_audible_takes_and_joins_silent_takes(self):
        audible = self.source_clip("legacy-with-audio.mp4", audible=True)
        silent = self.source_clip("already-silent.mp4", audible=False)
        original = audible.read_bytes()
        run = state.init_state(plan(True, count=2), self.root)
        for index, clip in enumerate((audible, silent)):
            run["current_index"] = index
            state.record_shot_result(run, clip, delivered_frames=24, decision="approved")
        run["current_index"] = 2
        local = self.root / "local-exports"
        video, exported, partial, status = nodes.EagleH3ManifestAssembleNode().execute(run, local_save_path=str(local))
        self.assertTrue(video, status)
        self.assertFalse(partial)
        self.assertEqual(local, pathlib.Path(exported).parent)
        final = next((pathlib.Path(run["base_dir"]) / "final").glob("*.mp4"))
        for path in (final, exported):
            self.assertEqual(["video"], video_audio_streams(path))
            self.assertEqual(48, media_utils.probe_decoded_frame_count(path))
        self.assertEqual(original, audible.read_bytes())

    def test_explicit_audio_default_resume_keeps_checkpoints_created_before_the_toggle_existed(self):
        authored = plan()
        run = state.init_state(authored, self.root)
        state.record_shot_result(run, "previously saved clip", delivered_frames=24, decision="approved")
        run["current_index"] = 1
        state.save_state(run)

        still_with_sound = copy.deepcopy(authored)
        still_with_sound["compatibility"]["mute_output"] = False
        resumed = state.init_state(still_with_sound, self.root)
        self.assertEqual(run["shots"], resumed["shots"])
        self.assertEqual(1, resumed["current_index"])
        muted = state.init_state(plan(True), self.root)
        self.assertEqual([], muted["shots"])
        self.assertEqual(0, muted["current_index"])

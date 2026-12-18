"""Native VIDEO / VHS interoperability without models or user media."""
import gc
import importlib
import io
import os
import shutil
from pathlib import Path
import tempfile
import unittest
from unittest import mock
from fractions import Fraction

import torch

import test_regressions
from comfy_api.latest import VideoFromFile, VideoInput
from comfy_api.latest import Types, VideoFromComponents
from eagle_suite_test_package.eagle_suite import audio_nodes, batch_video_nodes, advanced_video_saver, media_timeline_editor, video_nodes
from eagle_suite_test_package.eagle_suite.h3_pipeline import media_utils as h3_media


class MemoryVideo(VideoInput):
    def __init__(self):
        self.writes = []

    def get_components(self):
        raise AssertionError("the source resolver must not decode the entire video")

    def get_stream_source(self):
        return io.BytesIO(b"mock stream")

    def save_to(self, path, **kwargs):
        self.writes.append(str(path))
        Path(path).write_bytes(b"mock materialized video")

    def as_trimmed(self, **kwargs):
        return self


class VideoSourceCompatibilityTests(unittest.TestCase):
    def helper(self):
        return importlib.import_module("eagle_suite_test_package.eagle_suite.video_sources")

    def test_existing_file_consumers_materialize_native_memory(self):
        for module in (audio_nodes, batch_video_nodes):
            with self.subTest(module=module.__name__):
                native = MemoryVideo()
                path = module._resolve_video_path(native)
                self.assertIsNotNone(path, "VIDEO accepts native memory sources, not only filenames")
                self.assertTrue(Path(path).is_file())
                self.assertEqual(1, len(native.writes))

    def test_info_preserves_ports_and_adds_explicit_vhs_bridge(self):
        cls = batch_video_nodes.EagleVideoInfo
        self.assertEqual(("STRING", "FLOAT", "FLOAT", "INT", "INT", "INT", "VIDEO"), cls.RETURN_TYPES[:7])
        self.assertEqual(("VHS_FILENAMES", "STRING"), cls.RETURN_TYPES[7:])
        self.assertEqual("VIDEO,VHS_FILENAMES,STRING", cls.INPUT_TYPES()["required"]["video_path"][0])

    def test_vhs_ignores_cover_png_and_chooses_last_existing_video(self):
        helper = self.helper()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            paths = [root / name for name in ("workflow.png", "silent.mp4", "with-audio.mp4")]
            for path in paths:
                path.write_bytes(b"fixture")
            vhs = (True, list(map(str, paths)))
            self.assertEqual(str(paths[-1]), helper.resolve_video_source(vhs))
            self.assertIsInstance(helper.native_video(vhs), VideoInput)
            self.assertEqual((True, [str(paths[-1])]), helper.video_filenames(vhs))
            self.assertEqual((False, [str(paths[-1])]), helper.video_filenames({"video": (False, vhs[1])}))
            self.assertIsNone(helper.resolve_video_source((True, [str(paths[0])])))
            self.assertIsNone(helper.resolve_video_source({"current_index": 0, "shots": []}))

    def test_native_file_is_zero_copy_but_trim_is_materialized(self):
        helper = self.helper()
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory, "source.mp4")
            source.write_bytes(b"fixture")
            native = VideoFromFile(str(source))
            with mock.patch.object(native, "save_to") as write:
                self.assertEqual(str(source), helper.resolve_video_source(native))
            write.assert_not_called()
            trimmed = VideoFromFile(str(source), start_time=3, duration=2)
            def save(path, **kwargs):
                Path(path).write_bytes(b"trimmed")
            with mock.patch.object(trimmed, "save_to", side_effect=save) as write:
                path = helper.resolve_video_source(trimmed)
                self.assertNotEqual(str(source), path)
                self.assertEqual(b"trimmed", Path(path).read_bytes())
                self.assertIs(helper.native_video(trimmed), trimmed)
            write.assert_called_once()

    def test_materialization_reused_and_returned_paths_survive_cache_eviction(self):
        helper = self.helper()
        native = MemoryVideo()
        first = helper.resolve_video_source(native)
        self.assertEqual(first, helper.resolve_video_source(native))
        self.assertEqual(1, len(native.writes))
        helper.clear_video_source_cache()
        del native
        gc.collect()
        self.assertTrue(Path(first).is_file(), "a downstream path retains its owned artifact")
        filename = str(first)
        del first
        gc.collect()
        self.assertFalse(Path(filename).exists(), "owned temporary source is removed after its last lease")

    def test_native_memory_filenames_are_temporary_and_native_output_is_original(self):
        helper = self.helper()
        native = MemoryVideo()
        self.assertIs(native, helper.native_video(native))
        filenames = helper.video_filenames(native)
        self.assertIs(filenames[0], False)
        self.assertTrue(os.path.isabs(filenames[1][0]))
        self.assertTrue(Path(filenames[1][0]).is_file())
        self.assertEqual(1, len(native.writes))

    def test_ordinary_video_lists_use_the_same_first_video_for_all_outputs(self):
        helper = self.helper()
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory, name) for name in ("first.mp4", "second.mp4")]
            for path in paths:
                path.write_bytes(b"fixture")
            first, second = (VideoFromFile(str(path)) for path in paths)
            self.assertEqual(str(paths[0]), helper.resolve_video_source([first, second]))
            self.assertIs(first, helper.native_video([first, second]))
            memory = MemoryVideo()
            self.assertIs(memory, helper.native_video([memory, second]))
            self.assertNotEqual(str(paths[1]), helper.resolve_video_source([memory, second]))

    def test_dict_wrappers_and_cycles_keep_the_same_source(self):
        helper = self.helper()
        memory = MemoryVideo()
        wrapper = {"video": memory}
        self.assertIs(memory, helper.native_video(wrapper))
        self.assertTrue(Path(helper.resolve_video_source(wrapper)).is_file())
        cycle = {}
        cycle["video"] = cycle
        self.assertIsNone(helper.resolve_video_source(cycle))

    def test_video_conversion_temporary_source_accepts_native_dict_wrapper(self):
        native = MemoryVideo()
        with video_nodes._video_source_file({"video": native}) as path:
            self.assertIsNotNone(path)
            self.assertTrue(Path(path).is_file())

    def test_fresh_comfy_temp_root_is_created_for_materialization(self):
        helper = self.helper()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory, "not-created")
            with mock.patch.object(helper.folder_paths, "get_temp_directory", return_value=str(root)):
                native = MemoryVideo()
                path = helper.resolve_video_source(native)
                self.assertTrue(Path(path).is_file())
                self.assertEqual(root, Path(path).parent.parent)

    def test_real_native_bytesio_and_trim_crop_roundtrip_through_info_vhs(self):
        helper = self.helper()
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory, "source.mp4")
            frames = torch.zeros((8, 32, 64, 3))
            frames[:4, :, :, 0] = 1
            frames[4:, :, :, 2] = 1
            video = VideoFromComponents(Types.VideoComponents(images=frames, frame_rate=Fraction(4)))
            video.save_to(str(source))
            memory = VideoFromFile(io.BytesIO(source.read_bytes()))
            path = helper.resolve_video_source(memory)
            self.assertEqual(8, VideoFromFile(path).get_frame_count())
            edited = VideoFromFile(str(source), start_time=1, duration=.5, crop=(0, 0, 32, 32))
            result = batch_video_nodes.EagleVideoInfo().analyze_video(edited)
            self.assertIs(edited, result[6])
            self.assertEqual((32, 32), result[4:6])
            self.assertAlmostEqual(.5, result[1], places=2)
            self.assertFalse(result[7][0])
            self.assertEqual(result[8], result[7][1][0])
            decoded = VideoFromFile(result[8]).get_components().images
            self.assertEqual((2, 32, 32, 3), tuple(decoded.shape))
            self.assertGreater(float(decoded[..., 2].mean()), .8)
            self.assertLess(float(decoded[..., 0].mean()), .1)

    def test_all_file_consumers_share_one_materialized_native_source(self):
        helper = self.helper()
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory, "source.mp4")
            frames = torch.zeros((4, 64, 64, 3))
            frames[..., 2] = 1
            VideoFromComponents(Types.VideoComponents(images=frames, frame_rate=Fraction(4))).save_to(str(source))
            native = MemoryVideo()
            def save(path, **kwargs):
                native.writes.append(str(path))
                shutil.copyfile(source, path)
            native.save_to = save
            audio = audio_nodes.EagleAudioExtractor().extract_audio(native, "copy(原始流)", "192k", False, directory)
            self.assertIn("视频:", audio[1])
            info = batch_video_nodes.EagleVideoInfo().analyze_video(native)
            self.assertEqual((64, 64), info[4:6])
            extracted = batch_video_nodes.EagleVideoFrameExtractor().extract_frames(
                video_path=native, time_mode="单帧提取", frame_index=1, preview_strip=False)
            self.assertGreater(float(extracted["result"][0][0][..., 2].mean()), .8)
            timeline = media_timeline_editor.EagleMediaTimelineEditor().render(
                video=native, output_mode="frames", max_frames=2, frame_step=2)
            self.assertGreater(float(timeline["result"][1][..., 2].mean()), .8)
            self.assertEqual(info[8], h3_media._resolve_video_path(native))
            saved = advanced_video_saver.EagleAdvancedVideoSaver().save_video(
                images=native, eagle_folder="", local_save_path=directory,
                filename_prefix="native-consumer", fps=4, format="mp4", codec="h264",
                quality="high", eagle_rating=0, preview=False)
            self.assertIsInstance(saved["result"][0], VideoInput)
            self.assertEqual(1, len(native.writes), "bounded source cache avoids repeated encodes")


if __name__ == "__main__":
    unittest.main()

"""Native video/image union routing without generation or real user media."""
import os
import pathlib
import subprocess
import tempfile
import unittest
from fractions import Fraction
from unittest import mock

import torch
import test_regressions  # Registers the isolated Eagle package with ComfyUI APIs.
from comfy_api.input import VideoInput
from comfy_api.input_impl import VideoFromComponents, VideoFromFile
from comfy_api.latest import Types
from eagle_suite_test_package.eagle_suite import video_nodes, batch_video_nodes, advanced_video_saver
from eagle_suite_test_package.eagle_suite.video_preview_node import EagleVideoGifPreviewNode


class VideoMediaBackendTests(unittest.TestCase):
    @staticmethod
    def memory_video():
        frames = torch.zeros((2, 64, 64, 3))
        frames[0, :, :, 0] = 1
        frames[1, :, :, 1] = 1
        audio = {"waveform": torch.full((1, 1, 2000), 0.1), "sample_rate": 8000}
        return VideoFromComponents(Types.VideoComponents(images=frames, frame_rate=Fraction(8), audio=audio))

    def test_union_contracts_keep_legacy_aliases(self):
        for cls, primary, union, alias, alias_type in (
            (video_nodes.EagleImagesToVideo, 'images', 'IMAGE,VIDEO', 'input_video', 'VIDEO'),
            (video_nodes.EagleVideoConverter, 'video', 'VIDEO,IMAGE', 'images', 'IMAGE'),
            (batch_video_nodes.EagleBatchVideoLoader, 'video', 'VIDEO,IMAGE', 'images', 'IMAGE'),
            (advanced_video_saver.EagleAdvancedVideoSaver, 'images', 'IMAGE,VIDEO', 'video', 'VIDEO'),
            (EagleVideoGifPreviewNode, 'video', 'VIDEO,IMAGE', 'images', 'IMAGE'),
        ):
            inputs = cls.INPUT_TYPES()['optional']
            self.assertEqual(union, inputs[primary][0], cls.__name__)
            self.assertEqual(alias_type, inputs[alias][0], cls.__name__)

    def test_native_stream_path_accepts_pathlike(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory, 'source.mp4')
            path.write_bytes(b'fixture')
            source = mock.Mock(spec=['get_stream_source'])
            source.get_stream_source.return_value = path
            self.assertEqual(str(path), video_nodes._resolve_video_path(source))

    def test_native_file_video_does_not_create_an_intermediate_encode(self):
        with tempfile.TemporaryDirectory() as directory:
            file = pathlib.Path(directory, 'source.mp4')
            file.write_bytes(b'fixture')
            native = VideoFromFile(str(file))
            with mock.patch.object(native, "save_to") as write, \
                 video_nodes._video_source_file(native) as path:
                self.assertEqual(pathlib.Path(path), file)
            write.assert_not_called()
            self.assertTrue(file.is_file())

    def test_path_inspection_does_not_encode_native_memory_video(self):
        native = self.memory_video()
        with mock.patch.object(native, "get_stream_source", wraps=native.get_stream_source) as stream:
            self.assertIsNone(video_nodes._resolve_video_path(native))
        stream.assert_not_called()

    def test_images_to_video_saves_native_memory_video_and_cleans_its_source(self):
        native = self.memory_video()
        with tempfile.TemporaryDirectory() as directory:
            with mock.patch.object(native, "save_to", wraps=native.save_to) as write, \
                 mock.patch.object(native, "get_stream_source", wraps=native.get_stream_source) as stream:
                result = video_nodes.EagleImagesToVideo().save(
                    '', directory, 'memory-save', 'h264-mp4', 8, 'high', 'original', 'original', images=native)

            self.assertTrue(pathlib.Path(result[0]).is_file(), result[1])
            self.assertIsInstance(result[2], VideoFromFile)
            self.assertIs(result[4], native)
            self.assertIsNotNone(result[2].get_components().audio)
            write.assert_called_once()
            stream.assert_not_called()
            self.assertFalse(pathlib.Path(write.call_args.args[0]).parent.exists())

    def test_images_to_video_file_audio_is_kept_unless_explicitly_replaced(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(pathlib.Path(directory, "file-source.mp4"))
            self.memory_video().save_to(path)
            native = VideoFromFile(path)
            node = video_nodes.EagleImagesToVideo()
            with mock.patch.object(native, "save_to") as write:
                result = node.save('', directory, 'file-audio', 'h264-mp4', 8, 'high',
                                   'original', 'original', images=native)
            self.assertIsInstance(result[2], VideoFromFile, result[1])
            self.assertEqual(result[2].get_components().audio["sample_rate"], 8000)
            write.assert_not_called()

            replacement = {"waveform": torch.full((1, 1, 4000), 0.4), "sample_rate": 16000}
            with mock.patch.object(video_nodes, "get_audio") as probe:
                result = node.save('', directory, 'replacement-audio', 'h264-mp4', 8, 'high',
                                   'original', 'original', images=native, audio=replacement)
            self.assertIsInstance(result[2], VideoFromFile, result[1])
            self.assertEqual(result[2].get_components().audio["sample_rate"], 16000)
            probe.assert_not_called()

    def test_converter_converts_native_memory_video_and_preserves_audio(self):
        native = self.memory_video()
        with tempfile.TemporaryDirectory() as directory:
            with mock.patch.object(native, "save_to", wraps=native.save_to) as write:
                result = video_nodes.EagleVideoConverter().convert(
                    '', directory, 'memory-convert', 'h264-mp4', 'high', 'original', 'original', video=native)

            self.assertTrue(pathlib.Path(result[0]).is_file(), result[1])
            self.assertIsInstance(result[3], VideoFromFile)
            self.assertIsNotNone(result[3].get_components().audio)
            write.assert_called_once()
            self.assertFalse(pathlib.Path(write.call_args.args[0]).parent.exists())

    def test_native_memory_video_temp_source_is_cleaned_after_processing_failure(self):
        native = self.memory_video()
        with tempfile.TemporaryDirectory() as directory:
            with mock.patch.object(native, "save_to", wraps=native.save_to) as write, \
                 mock.patch.object(video_nodes, "_extract_frames", return_value=None) as extract:
                result = video_nodes.EagleImagesToVideo().save(
                    '', directory, 'failed-extract', 'h264-mp4', 8, 'high', 'original', 'original', images=native)

            self.assertFalse(result[0])
            self.assertIs(result[4], native)
            write.assert_called_once()
            self.assertEqual(extract.call_args.args[0], write.call_args.args[0])
            self.assertFalse(pathlib.Path(write.call_args.args[0]).parent.exists())

            def fail_ffmpeg(args, **kwargs):
                self.assertTrue(pathlib.Path(args[args.index("-i") + 1]).is_file())
                return subprocess.CompletedProcess(args, 1, b"", b"fixture conversion failure")

            with mock.patch.object(native, "save_to", wraps=native.save_to) as write, \
                 mock.patch.object(video_nodes.subprocess, "run", side_effect=fail_ffmpeg):
                result = video_nodes.EagleVideoConverter().convert(
                    '', directory, 'failed-convert', 'h264-mp4', 'high', 'original', 'original', video=native)

            self.assertIn("fixture conversion failure", result[1])
            self.assertIs(result[3], native)
            write.assert_called_once()
            self.assertFalse(pathlib.Path(write.call_args.args[0]).parent.exists())

    def test_partial_native_source_encode_is_removed(self):
        native = self.memory_video()

        def fail_save(path):
            pathlib.Path(path).write_bytes(b"partial encode")
            raise RuntimeError("fixture encode failure")

        with mock.patch.object(native, "save_to", side_effect=fail_save) as write, \
             video_nodes._video_source_file(native) as path:
            self.assertIsNone(path)
        self.assertFalse(pathlib.Path(write.call_args.args[0]).parent.exists())

    def test_converter_image_union_retains_typed_passthrough(self):
        frames = torch.zeros((2, 8, 8, 3))
        with mock.patch.object(video_nodes, '_check_ffmpeg'):
            output = video_nodes.EagleVideoConverter().convert('', '', 'unused', 'h264-mp4', 'high', 'original', video=frames)
        self.assertIsNone(output[3])
        self.assertIs(output[4], frames)

    def test_images_to_video_native_union_retains_typed_passthrough(self):
        source = mock.Mock(spec=['get_components', 'save_to'])
        with mock.patch.object(video_nodes, '_check_ffmpeg'):
            output = video_nodes.EagleImagesToVideo().save('', '', 'unused', 'h264-mp4', 8, 'high', 'original', images=source)
        self.assertIsNone(output[3])
        self.assertIs(output[4], source)

    def test_batch_loader_image_union_retains_typed_passthrough(self):
        frames = torch.zeros((2, 8, 8, 3))
        with tempfile.TemporaryDirectory() as directory:
            output = batch_video_nodes.EagleBatchVideoLoader().load_videos(
                os.path.join(directory, 'missing'), '限制数量', 1, 0, -1, '全部格式', 0, 1, 64, 64, video=frames)
        self.assertEqual([], output[6])
        self.assertIs(output[7], frames)

    def test_advanced_saver_encodes_native_video_from_union(self):
        with tempfile.TemporaryDirectory() as directory:
            source = pathlib.Path(directory, 'source.mp4')
            result = subprocess.run([
                video_nodes.get_cached_ffmpeg(), '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=8:d=0.25',
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(source)], capture_output=True)
            self.assertEqual(0, result.returncode, result.stderr.decode(errors='replace'))
            native = VideoFromFile(str(source))
            with mock.patch.object(advanced_video_saver.folder_paths, 'get_output_directory', return_value=directory):
                output = advanced_video_saver.EagleAdvancedVideoSaver().save_video(
                    '', directory, 'union', 8, 'mp4', 'h264', 'high', 0, preview=False, images=native)
            self.assertIsInstance(output['result'][0], VideoInput, output['result'][-1])
            self.assertIs(output['result'][1], native)
            self.assertTrue(pathlib.Path(output['result'][3]).is_file())


if __name__ == '__main__':
    unittest.main()

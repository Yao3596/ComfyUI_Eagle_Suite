# -*- coding: utf-8 -*-
"""Video/GIF Preview union input and legacy API passthrough contracts."""

import asyncio
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import torch

import test_h3_pipeline  # Initializes the isolated ComfyUI package test harness.
from eagle_suite_test_package.eagle_suite import video_preview_node


class PreviewVideo:
    def save_to(self, path):
        Path(path).write_bytes(b"fixture mp4")


class VideoPreviewPortTests(unittest.TestCase):
    def setUp(self):
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(video_preview_node.folder_paths, "get_temp_directory", return_value=str(self.temp)))
        self.node = video_preview_node.EagleVideoGifPreviewNode()
        self.frames = torch.zeros((2, 2, 2, 3))
        self.frames[-1] = 1

    def test_union_socket_validates_links_and_keeps_saved_legacy_image_alias(self):
        from comfy_execution.validation import validate_node_input
        from execution import validate_prompt
        import nodes

        optional = self.node.INPUT_TYPES()["optional"]
        socket = optional["video"][0]
        self.assertEqual("VIDEO,IMAGE", socket)
        self.assertEqual("IMAGE", optional["images"][0], "saved workflows retain their hidden legacy socket")
        self.assertTrue(validate_node_input("VIDEO", socket))
        self.assertTrue(validate_node_input("IMAGE", socket))
        self.assertFalse(validate_node_input("AUDIO", socket))
        self.assertEqual(("VIDEO", "IMAGE"), self.node.RETURN_TYPES)
        self.assertEqual(("video", "images"), self.node.RETURN_NAMES)

        class PreviewSource:
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {}}

        mappings = {"EagleVideoGifPreviewNode": type(self.node), "PreviewTestSource": PreviewSource}
        with patch.dict(nodes.NODE_CLASS_MAPPINGS, mappings):
            for source_type, accepted in (("VIDEO", True), ("IMAGE", True), ("AUDIO", False)):
                with self.subTest(source_type=source_type):
                    PreviewSource.RETURN_TYPES = (source_type,)
                    prompt = {
                        "1": {"class_type": "PreviewTestSource", "inputs": {}},
                        "99": {"class_type": "EagleVideoGifPreviewNode", "inputs": {"video": ["1", 0]}},
                    }
                    valid, error, _, _ = asyncio.run(validate_prompt("preview-port", prompt, None))
                    self.assertEqual(accepted, valid, error)

    def test_images_on_union_socket_keep_the_image_output_and_flat_gif_preview(self):
        result = self.node.preview(video=self.frames, format="gif")
        self.assertIsNone(result["result"][0])
        self.assertIs(self.frames, result["result"][1])
        media = result["ui"]["images"][0]
        self.assertEqual("image/gif", media["format"])
        self.assertEqual((True,), result["ui"]["animated"])
        self.assertTrue((self.temp / media["filename"]).is_file())

    def test_video_on_union_socket_keeps_the_video_and_native_mp4_preview(self):
        video = PreviewVideo()
        result = self.node.preview(video=video)
        self.assertEqual((video, None), result["result"])
        self.assertEqual("video/mp4", result["ui"]["images"][0]["format"])

    def test_legacy_image_link_resolves_in_installed_comfy_and_keeps_both_outputs(self):
        from execution import get_input_data

        cache = SimpleNamespace(get_cache=lambda *_: SimpleNamespace(outputs=[[self.frames]]))
        inputs, missing, _ = get_input_data({"images": ["1", 0]}, type(self.node), "99", execution_list=cache)
        self.assertEqual({}, missing)
        self.assertIs(self.frames, inputs["images"][0])
        video = PreviewVideo()
        result = self.node.preview(video=video, images=inputs["images"][0])
        self.assertIs(video, result["result"][0])
        self.assertIs(self.frames, result["result"][1])


if __name__ == "__main__":
    unittest.main(verbosity=2)

"""Preview and IMAGE passthrough must use the same selected input."""
import importlib.util
import logging
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest import mock

import numpy as np
from PIL import Image

SOURCE = Path(__file__).resolve().parents[1] / 'eagle_suite/video_preview_node.py'


class VideoPreviewInputTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        package = types.ModuleType('preview_input_fixture')
        package.__path__ = [str(SOURCE.parent)]
        logger = types.ModuleType('preview_input_fixture.logger')
        logger.logger = logging.getLogger('preview_input_fixture')
        folders = types.ModuleType('folder_paths')
        folders.get_temp_directory = lambda: self.directory.name
        spec = importlib.util.spec_from_file_location('preview_input_fixture.video_preview_node', SOURCE)
        module = importlib.util.module_from_spec(spec)
        with mock.patch.dict(sys.modules, {'preview_input_fixture': package,
                'preview_input_fixture.logger': logger, 'folder_paths': folders}):
            spec.loader.exec_module(module)
        self.node = module.EagleVideoGifPreviewNode()

    def test_primary_image_preview_and_output_agree_with_dual_inputs(self):
        primary = np.zeros((1, 8, 8, 3), dtype=np.float32)
        primary[..., 0] = 1
        legacy = np.zeros_like(primary)
        legacy[..., 2] = 1
        result = self.node.preview(video=primary, images=legacy, unique_id='dual')
        descriptor = result['ui']['images'][0]
        with Image.open(Path(self.directory.name, descriptor['filename'])) as image:
            self.assertEqual((255, 0, 0), image.convert('RGB').getpixel((0, 0)))
        self.assertIs(result['result'][1], primary, 'the downstream IMAGE must match the preview')

    def test_empty_primary_does_not_preview_legacy_images(self):
        primary = np.empty((0, 8, 8, 3), dtype=np.float32)
        legacy = np.ones((1, 8, 8, 3), dtype=np.float32)
        result = self.node.preview(video=primary, images=legacy, unique_id='empty')
        self.assertEqual([], result['ui']['images'])
        self.assertIs(result['result'][1], primary)


if __name__ == '__main__':
    unittest.main()

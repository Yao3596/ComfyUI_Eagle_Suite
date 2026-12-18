"""Collage source persistence, Comfy list inputs and HTTP pixels without a server."""
import asyncio
import base64
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import subprocess
import struct
import tempfile
import types
import unittest
import zlib
from unittest.mock import patch

import numpy as np
from PIL import Image
import torch


REPO = Path(__file__).resolve().parents[1]
MODULE = REPO / "eagle_suite" / "collage_node.py"


def manifest(items=None, **settings):
    return {
        "version": 1, "revision": 7, "input_signature": "fixture-link-v1",
        "linked_initialized": False,
        "settings": {"mode": "h", "size": 4, "gap": 0, "padding": 0,
                     "background": "#ffffff", "transparent": True, **settings},
        "items": [] if items is None else items,
    }


def file_item(name, **values):
    return {"id": name, "source": "file", "filename": name,
            "subfolder": "eagle_collage", "type": "input", "name": name, **values}


class Body:
    def __init__(self, data):
        self.data = data

    async def iter_chunked(self, size):
        for offset in range(0, len(self.data), size):
            yield self.data[offset:offset + size]


class Request:
    def __init__(self, value, raw=False):
        data = value if raw else json.dumps(value).encode("utf-8")
        self.content = Body(data)
        self.content_length = len(data)


class CollageNodeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.package_name = "eagle_collage_backend_tests"
        package = types.ModuleType(cls.package_name)
        package.__path__ = [str(REPO / "eagle_suite")]
        sys.modules[cls.package_name] = package
        cls.paths = types.ModuleType("folder_paths")
        cls.paths.get_input_directory = lambda: "unused-input"
        cls.paths.get_temp_directory = lambda: "unused-temp"
        with patch.dict(sys.modules, {"folder_paths": cls.paths}):
            spec = importlib.util.spec_from_file_location(cls.package_name + ".collage_node", MODULE)
            cls.backend = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = cls.backend
            spec.loader.exec_module(cls.backend)
            cls.registry = sys.modules[cls.package_name + ".route_registry"]

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.input = self.root / "input"
        self.temp = self.root / "temp"
        self.assets = self.input / "eagle_collage"
        self.assets.mkdir(parents=True)
        self.temp.mkdir()
        self.addCleanup(patch.stopall)
        patch.object(self.paths, "get_input_directory", return_value=str(self.input)).start()
        patch.object(self.paths, "get_temp_directory", return_value=str(self.temp)).start()
        self.node = self.backend.EagleImageCollage()

    def save(self, name, color, size=(4, 4), **kwargs):
        path = self.assets / name
        path.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGBA", size, color).save(path, **kwargs)
        return path

    def compose(self, state, **values):
        return self.node.compose([json.dumps(state)], unique_id=["fixture-12"], **values)

    def state(self, result):
        return json.loads(result["ui"]["collage_state"][0])

    def test_list_and_batch_are_one_collage_with_persistent_linked_sources(self):
        batch = torch.zeros((2, 4, 4, 3))
        batch[0, :, :, 0] = 1
        batch[1, :, :, 2] = 1
        result = self.compose(manifest(), images=[batch])
        image, mask, text = result["result"]
        self.assertEqual((1, 4, 8, 3), tuple(image.shape))
        self.assertEqual((1, 4, 8), tuple(mask.shape))
        self.assertEqual([1, 0, 0], image[0, 1, 1].tolist())
        self.assertEqual([0, 0, 1], image[0, 1, 6].tolist())
        self.assertEqual(0, mask.max().item())
        state = self.state(result)
        self.assertEqual((7, "fixture-link-v1"), (state["revision"], state["input_signature"]))
        self.assertTrue(state["linked_initialized"])
        self.assertEqual([0, 1], [row["index"] for row in state["items"]])
        sources = json.loads(result["ui"]["collage_sources"][0])
        self.assertEqual(2, len(sources))
        self.assertNotIn("images", result["ui"])
        for source in sources:
            self.assertEqual("eagle_collage/linked", source["subfolder"])
            self.assertTrue((self.input / source["subfolder"] / source["filename"]).is_file())
        preview = result["ui"]["collage_preview"][0]
        with Image.open(self.temp / preview["subfolder"] / preview["filename"]) as displayed:
            np.testing.assert_array_equal(np.asarray(displayed.convert("RGB")), image[0].numpy() * 255)
        self.assertEqual((8, 4), (json.loads(text)["width"], json.loads(text)["height"]))

    def test_nested_lists_preserve_user_order_and_use_current_tensor(self):
        red = torch.zeros((1, 4, 4, 3)); red[..., 0] = 1
        blue = torch.zeros((1, 4, 4, 3)); blue[..., 2] = 1
        first = self.compose(manifest(), images=[[red], (blue,)])
        state = self.state(first)
        state["items"] = list(reversed(state["items"]))
        green = torch.zeros_like(red); green[..., 1] = 1
        result = self.compose(state, images=[[green], [red]])
        image = result["result"][0]
        self.assertEqual([1, 0, 0], image[0, 1, 1].tolist())
        self.assertEqual([0, 1, 0], image[0, 1, 6].tolist())
        # A saved workflow without the live link can reconstruct the same pixels.
        reconstructed = self.compose(self.state(result))["result"][0]
        self.assertTrue(torch.equal(image, reconstructed))

    def test_empty_initialized_selection_does_not_reintroduce_deleted_linked_items(self):
        state = manifest(); state["linked_initialized"] = True
        with self.assertRaises(ValueError):
            self.compose(state, images=[torch.ones((1, 4, 4, 3))])

    def test_linked_initialization_keeps_existing_files_and_assigns_unique_ids(self):
        self.save("local.png", "blue")
        state = manifest([file_item("local.png", id="linked-0")])
        result = self.compose(state, images=[torch.ones((1, 4, 4, 3))])
        items = self.state(result)["items"]
        self.assertEqual(["file", "linked"], [item["source"] for item in items])
        self.assertEqual(2, len({item["id"] for item in items}))

    def test_missing_current_index_never_uses_a_saved_preview(self):
        first = self.compose(manifest(), images=[torch.ones((2, 4, 4, 3))])
        state = self.state(first)
        with self.assertRaisesRegex(ValueError, "索引|index"):
            self.compose(state, images=[torch.ones((1, 4, 4, 3))])

    def test_masks_broadcast_and_multiply_existing_alpha(self):
        rgba = torch.ones((2, 4, 4, 4)); rgba[..., 3] = .5
        result = self.compose(manifest(), images=[rgba], masks=[torch.full((1, 4, 4), .5)])
        actual = result["result"][1]
        self.assertAlmostEqual(191 / 255, actual[0, 1, 1].item(), places=6)
        self.assertEqual((1, 4, 8), tuple(actual.shape))

    def test_per_image_masks_follow_source_indexes_after_reordering(self):
        images = torch.ones((2, 4, 4, 3))
        state = self.state(self.compose(manifest(), images=[images]))
        state["items"].reverse()
        masks = torch.zeros((2, 4, 4)); masks[1] = 1
        output = self.compose(state, images=[images], masks=[masks])["result"][1]
        self.assertEqual(1, output[0, 1, 1].item())
        self.assertEqual(0, output[0, 1, 6].item())

    def test_masks_must_match_each_image_and_limit_total_sources(self):
        with self.assertRaisesRegex(ValueError, "遮罩|mask"):
            self.compose(manifest(), images=[torch.ones((2, 4, 4, 3))], masks=[torch.zeros((3, 4, 4))])
        with self.assertRaisesRegex(ValueError, "遮罩|mask"):
            self.compose(manifest(), images=[torch.ones((1, 4, 4, 3))], masks=[torch.zeros((1, 3, 4))])
        with self.assertRaises(ValueError):
            self.compose(manifest(), images=[torch.ones((65, 1, 1, 3))])

    def test_aggregate_input_budget_rejects_before_tensor_materialization(self):
        # expand() makes a constant view; rejecting these dimensions must not
        # first allocate the corresponding 1.9 GB RGB tensor on the CPU.
        images = torch.ones((1, 1, 1, 1)).expand(5, 4000, 8000, 3)
        with self.assertRaisesRegex(ValueError, "总|合计|128"):
            self.compose(manifest(), images=[images])

    def test_capabilities_and_route_paths_describe_the_supported_contract(self):
        response = asyncio.run(self.backend.collage_capabilities(None))
        payload = json.loads(response.text)
        self.assertTrue(payload["success"])
        self.assertEqual(1, payload["version"])
        self.assertEqual({"h", "v", "grid", "comic"}, set(payload["modes"]))
        routes = {(method, path) for method, path, _handler in self.registry._route_handlers}
        self.assertEqual({("GET", "/eagle_collage/capabilities"),
                          ("POST", "/eagle_collage/preview"),
                          ("POST", "/eagle_collage/export")}, routes)

    def test_file_input_obeys_alpha_and_exif_orientation(self):
        image = Image.new("RGB", (2, 4), "red")
        exif = Image.Exif(); exif[274] = 6
        image.save(self.assets / "rotated.jpg", exif=exif)
        state = manifest([file_item("rotated.jpg")], size=2)
        result = self.compose(state)
        self.assertEqual((1, 2, 4, 3), tuple(result["result"][0].shape))
        self.save("alpha.png", (255, 0, 0, 0))
        result = self.compose(manifest([file_item("alpha.png")]))
        self.assertEqual(1, result["result"][1].min().item())

    def test_sources_reject_absolute_traversal_foreign_types_and_corrupt_images(self):
        self.save("ok.png", "red")
        (self.assets / "bad.png").write_bytes(b"not an image")
        for row in (
            file_item("ok.png", subfolder="../eagle_collage"),
            file_item("../outside.png"), file_item("ok.png", type="output"),
            file_item(str(self.assets / "ok.png")), file_item("bad.png"),
            file_item("ok.png", subfolder="somewhere_else"),
        ):
            with self.subTest(row=row), self.assertRaises(ValueError):
                self.compose(manifest([row]))

    def test_source_symlink_cannot_escape_the_collage_directory(self):
        outside = self.root / "outside.png"
        Image.new("RGB", (4, 4), "red").save(outside)
        try:
            (self.assets / "escape.png").symlink_to(outside)
        except OSError:
            if os.name != "nt":
                self.skipTest("Creating symlinks is not available")
            # Windows directory junctions do not require the symlink privilege.
            # Exercise the same escape protection through a real NTFS reparse
            # point rather than weakening the assertion to a mocked resolve().
            external_directory = self.root / "external"
            external_directory.mkdir()
            Image.new("RGB", (4, 4), "blue").save(external_directory / "image.png")
            made = subprocess.run(["cmd", "/c", "mklink", "/J", str(self.assets / "escape"), str(external_directory)],
                                  capture_output=True, check=False)
            if made.returncode:
                self.skipTest("Creating NTFS reparse points is not available")
            with self.assertRaises(ValueError):
                self.compose(manifest([file_item("image.png", subfolder="eagle_collage/escape")]))
            return
        with self.assertRaises(ValueError):
            self.compose(manifest([file_item("escape.png")]))

    def test_is_changed_tracks_replaced_local_asset_content(self):
        self.save("mutable.png", "red")
        state = [json.dumps(manifest([file_item("mutable.png")]))]
        before = self.node.IS_CHANGED(state)
        self.save("mutable.png", "blue")
        after = self.node.IS_CHANGED(state)
        self.assertNotEqual(before, after)

    def test_preview_and_execute_use_the_same_pixel_render_without_preview_writes(self):
        self.save("one.png", (21, 31, 171, 80))
        state = manifest([file_item("one.png")])
        before = sorted(path.relative_to(self.root) for path in self.root.rglob("*") if path.is_file())
        response = asyncio.run(self.backend.collage_preview(Request(state)))
        self.assertEqual(200, response.status, response.text)
        payload = json.loads(response.text)
        encoded = payload["preview"].split(",", 1)[1]
        preview = Image.open(io.BytesIO(base64.b64decode(encoded))).convert("RGBA")
        after = sorted(path.relative_to(self.root) for path in self.root.rglob("*") if path.is_file())
        self.assertEqual(before, after, "HTTP preview must not leave temporary files")
        image, mask, _ = self.compose(state)["result"]
        np.testing.assert_array_equal(np.asarray(preview)[..., :3], image[0].numpy() * 255)
        np.testing.assert_allclose(1 - np.asarray(preview)[..., 3] / 255, mask[0].numpy(), atol=1e-7)
        self.assertEqual((4, 4), (payload["layout"]["width"], payload["layout"]["height"]))

    def test_temp_outputs_are_bounded_per_node_and_across_nodes(self):
        latest = None
        for index in range(5):
            result = self.compose(manifest(), images=[torch.full((1, 4, 4, 3), index / 5)])
            latest = result["ui"]["collage_preview"][0]
        directory = self.temp / latest["subfolder"]
        self.assertLessEqual(len(list(directory.glob("*.png"))), 2)
        with patch.object(self.backend, "MAX_TEMP_PREVIEWS", 4):
            for index in range(6):
                result = self.node.compose([json.dumps(manifest())], images=[torch.ones((1, 4, 4, 3))], unique_id=[f"node-{index}"])
                latest = result["ui"]["collage_preview"][0]
        self.assertLessEqual(len(list(directory.glob("*.png"))), 4)
        self.assertTrue((directory / latest["filename"]).is_file())

    def test_export_real_formats_quality_and_jpeg_alpha_background(self):
        self.save("transparent.png", (255, 0, 0, 0))
        png = asyncio.run(self.backend.collage_export(Request(manifest([file_item("transparent.png")], format="png"))))
        self.assertEqual(200, png.status)
        self.assertEqual("image/png", png.content_type)
        self.assertIn("attachment;", png.headers["Content-Disposition"])
        with Image.open(io.BytesIO(png.body)) as image:
            self.assertEqual("RGBA", image.mode)
            self.assertEqual(0, image.getpixel((1, 1))[3])
        jpg = asyncio.run(self.backend.collage_export(Request(manifest([file_item("transparent.png")], format="jpg", background="#224466", quality=95))))
        self.assertEqual(200, jpg.status, jpg.body)
        with Image.open(io.BytesIO(jpg.body)) as image:
            self.assertEqual("JPEG", image.format)
            np.testing.assert_allclose(image.getpixel((1, 1)), (34, 68, 102), atol=2)
        # Pillow stores requested JPEG quality in quantization tables.
        with Image.open(io.BytesIO(jpg.body)) as high:
            high_q = high.quantization[0][0]
        low = asyncio.run(self.backend.collage_export(Request(manifest([file_item("transparent.png")], format="jpg", quality=15))))
        with Image.open(io.BytesIO(low.body)) as image:
            self.assertGreater(image.quantization[0][0], high_q)

    def test_http_errors_are_bounded_clear_and_do_not_expose_paths(self):
        for request, expected in ((Request(b"{", raw=True), 400),
                                  (Request(manifest([file_item("missing.png")])), 400)):
            response = asyncio.run(self.backend.collage_preview(request))
            self.assertEqual(expected, response.status)
            self.assertFalse(json.loads(response.text)["success"])
            self.assertNotIn(str(self.root), response.text)
        request = Request(b"x" * (4 * 1024 * 1024 + 1), raw=True)
        response = asyncio.run(self.backend.collage_preview(request))
        self.assertEqual(413, response.status)
        self.save("one.png", "red")
        self.save("wide.png", "red", size=(8, 4))
        response = asyncio.run(self.backend.collage_preview(Request(manifest([file_item("wide.png")], size=16384))))
        self.assertEqual(413, response.status, response.text)
        with patch.object(self.backend, "MAX_FILE_BYTES", 16):
            response = asyncio.run(self.backend.collage_preview(Request(manifest([file_item("one.png")]))))
        self.assertEqual(413, response.status)
        with patch.object(self.backend, "render_collage", side_effect=RuntimeError("secret C:/private/path")):
            response = asyncio.run(self.backend.collage_preview(Request(manifest([file_item("one.png")]))))
        self.assertEqual(500, response.status)
        self.assertNotIn("private", response.text)

    def test_oversized_source_header_returns_413_before_decoding_pixels(self):
        def chunk(kind, data):
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        huge_header = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 20000, 20000, 8, 2, 0, 0, 0))
        (self.assets / "huge.png").write_bytes(huge_header + chunk(b"IDAT", zlib.compress(b"")) + chunk(b"IEND", b""))
        response = asyncio.run(self.backend.collage_preview(Request(manifest([file_item("huge.png")]))))
        self.assertEqual(413, response.status, response.text)


if __name__ == "__main__":
    unittest.main()

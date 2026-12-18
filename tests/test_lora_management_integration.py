"""Gallery cache and enrich coordination, using temporary model roots only."""
import asyncio
from contextlib import ExitStack
import importlib.util
from io import BytesIO
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

if os.environ.get("COMFYUI_ROOT"):
    sys.path.insert(0, os.environ["COMFYUI_ROOT"])
ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("eagle_lora_management_integration_package",
    ROOT / "__init__.py", submodule_search_locations=[str(ROOT)])
package = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = package
SPEC.loader.exec_module(package)
gallery = sys.modules[SPEC.name + ".eagle_suite.lora_gallery"]


class Request:
    def __init__(self, body):
        self.body = body
    async def json(self):
        return self.body


class IntegrationTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        directory = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.root = Path(directory) / "loras"
        self.root.mkdir()
        self.model = self.root / "a.pt"
        self.model.write_bytes(b"temporary model")
        self.manager = gallery._lora_model_manager
        self.stack.enter_context(mock.patch.object(gallery, "_get_lora_dirs", return_value=[str(self.root)]))
        self.stack.enter_context(mock.patch.object(self.manager, "recycle", side_effect=lambda path: Path(path).unlink()))
        self.stack.enter_context(mock.patch.object(self.manager, "deleted_ids", set()))
        self.stack.enter_context(mock.patch.dict(gallery._lora_selection_cache, {}, clear=True))
        for cache in (gallery._lora_scan_cache, gallery._civitai_cache, gallery._file_hash_cache,
                gallery._thumbnail_cache, gallery._preview_fail_cache, gallery._sidecar_cache):
            self.stack.enter_context(mock.patch.dict(cache, {**cache, "data": {"stale": "cached"}}, clear=True))

    def delete(self):
        preview = self.manager.preview_delete(["loras/a.pt"])
        result = self.manager.delete(preview["token"])
        self.assertTrue(result["success"], result)
        return result

    def test_successful_deletion_clears_derived_caches_and_only_deleted_selections(self):
        gallery._lora_selection_cache.update({
            "one": {"selections": ["loras/a.pt", "keep"], "weights": {"loras/a.pt": 1, "keep": .5},
                    "enabled": {"loras/a.pt": True, "keep": False}},
            "two": {"selections": [{"id": "loras/a.pt"}, {"id": "another"}], "weights": {}, "enabled": {}},
        })
        self.delete()
        self.assertIsNone(gallery._lora_scan_cache["data"])
        for cache in (gallery._civitai_cache, gallery._file_hash_cache, gallery._thumbnail_cache,
                gallery._preview_fail_cache, gallery._sidecar_cache):
            self.assertEqual({}, cache["data"])
        self.assertEqual(0, gallery._sidecar_cache["bytes"])
        self.assertEqual(["keep"], gallery._lora_selection_cache["one"]["selections"])
        self.assertEqual({"keep": .5}, gallery._lora_selection_cache["one"]["weights"])
        self.assertEqual({"keep": False}, gallery._lora_selection_cache["one"]["enabled"])
        self.assertEqual([{"id": "another"}], gallery._lora_selection_cache["two"]["selections"])

    def test_late_cache_request_cannot_reinsert_deleted_ids(self):
        self.delete()
        response = asyncio.run(gallery.lora_cache_selection_route(Request({"node_id": "late",
            "selections": ["loras/a.pt", "keep"], "weights": {"loras/a.pt": 1, "keep": 1},
            "enabled": {"loras/a.pt": True, "keep": True}})))
        self.assertTrue(json.loads(response.text)["success"])
        self.assertEqual(["keep"], gallery._lora_selection_cache["late"]["selections"])
        self.assertNotIn("loras/a.pt", gallery._lora_selection_cache["late"]["weights"])

    def test_stale_enrich_helpers_cannot_resurrect_txt_or_civitai_sidecars(self):
        item = {"path": str(self.model), "_manager_identity": self.manager.file_identity(self.model)}
        self.delete()
        for writer, args in [(gallery._persist_civitai_words, (["new word"],)),
                (gallery._write_civitai_sidecar, ({"modelId": 1},)),
                (gallery._write_civitai_archive, (1, {"id": 2}, {"raw": {"id": 1}}))]:
            with self.subTest(writer=writer.__name__), self.assertRaises(ValueError):
                writer(item, *args)
        self.assertEqual([], list(self.root.iterdir()))

    def test_profiles_persist_and_filter_by_folder_before_paging(self):
        family = self.root / "Checkpoints" / "Anime"
        family.mkdir(parents=True)
        wanted = family / "Zed.pt"
        wanted.write_bytes(b"model one")
        (family / "Aardvark.pt").write_bytes(b"model two")
        other_root = self.root.parent / "secondary"
        other_family = other_root / "Checkpoints" / "Anime"
        other_family.mkdir(parents=True)
        (other_family / "Elsewhere.pt").write_bytes(b"model three")
        with mock.patch.object(gallery, "_get_lora_dirs", return_value=[str(self.root), str(other_root)]):
            gallery._clear_scan_cache()
            identifier = "loras/Checkpoints/Anime/Zed.pt"
            other_id = "secondary/Checkpoints/Anime/Elsewhere.pt"
            response = asyncio.run(gallery.lora_profile_route(Request({"id": identifier,
                "alias": "赛璐璐", "note": "动漫角色的硬边阴影"})))
            self.assertEqual(200, response.status)
            response = asyncio.run(gallery.lora_profile_route(Request({"id": identifier, "favorite": True})))
            self.assertEqual(200, response.status)
            self.assertEqual({"success": True, "id": identifier, "favorite": True, "alias": "赛璐璐",
                "note": "动漫角色的硬边阴影"}, json.loads(response.text))
            response = asyncio.run(gallery.lora_profile_route(Request({"id": other_id, "favorite": True})))
            self.assertEqual(200, response.status)
            for rescan in (False, True):
                if rescan:
                    gallery._clear_scan_cache()
                response = asyncio.run(gallery.lora_list_route(Request({"favoritesOnly": True,
                    "folderId": "loras/Checkpoints", "pageSize": 1})))
                result = json.loads(response.text)
                self.assertEqual(1, result["total"])
                self.assertEqual(identifier, result["items"][0]["id"])
                self.assertEqual("Zed", result["items"][0]["name"])
                self.assertEqual("赛璐璐", result["items"][0]["alias"])
                for keyword in ("ZED", "赛璐璐", "硬边阴影"):
                    response = asyncio.run(gallery.lora_list_route(Request({"keyword": keyword})))
                    self.assertEqual([identifier], [item["id"] for item in json.loads(response.text)["items"]])
            response = asyncio.run(gallery.lora_quick_list_route(Request({})))
            self.assertEqual("赛璐璐", next(item for item in json.loads(response.text)["items"]
                if item["id"] == identifier)["alias"])
            self.assertEqual(b"model one", wanted.read_bytes())

    def test_profile_recycle_only_affects_the_exact_file_and_preserves_a_malformed_sidecar(self):
        sibling = self.root / "a.pth"
        sibling.write_bytes(b"another model")
        profile = Path(str(self.model) + gallery.LORA_PROFILE_SUFFIX)
        sibling_profile = Path(str(sibling) + gallery.LORA_PROFILE_SUFFIX)
        malformed = b'"malformed profile"'
        sibling_profile.write_bytes(malformed)
        gallery._clear_scan_cache()
        response = asyncio.run(gallery.lora_profile_route(Request({"id": "loras/a.pth", "favorite": True})))
        self.assertEqual(400, response.status)
        self.assertEqual(malformed, sibling_profile.read_bytes())
        response = asyncio.run(gallery.lora_profile_route(Request({"id": "loras/a.pt", "favorite": True})))
        self.assertEqual(200, response.status)
        self.assertTrue(profile.is_file())
        self.assertEqual(2, self.delete()["recycled_file_count"])
        self.assertFalse(profile.exists())
        self.assertTrue(sibling.exists())
        self.assertEqual(malformed, sibling_profile.read_bytes())

    def test_stale_async_cover_response_cannot_write_after_model_deletion(self):
        from PIL import Image
        data = BytesIO()
        Image.new("RGB", (2, 2)).save(data, "PNG")
        class Content:
            async def iter_chunked(self, size):
                yield data.getvalue()
        class Response:
            status = 200
            headers = {"Content-Type": "image/png"}
            content = Content()
            async def __aenter__(self): return self
            async def __aexit__(self, *args): pass
        class Session:
            def __init__(self, *args, **kwargs): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *args): pass
            def get(self, *args, **kwargs): return Response()
        item = {"path": str(self.model), "_manager_identity": self.manager.file_identity(self.model)}
        self.delete()
        with mock.patch.object(gallery.aiohttp, "ClientSession", Session):
            result = asyncio.run(gallery._download_preview_image("https://civitai.red/fixture.png",
                str(self.root / "a"), "", item))
        self.assertFalse(result[0])
        self.assertEqual([], list(self.root.iterdir()))


if __name__ == "__main__":
    unittest.main()

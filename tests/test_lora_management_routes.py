"""Route contracts against temporary files; no server or live recycle calls."""
import asyncio
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
import unittest

SPEC = importlib.util.spec_from_file_location("lora_management_routes_test",
    Path(__file__).resolve().parents[1] / "eagle_suite/lora_model_manager.py")
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class Request:
    def __init__(self, body=None, query=None):
        self.body = {} if body is None else body
        self.query = query or {}

    async def json(self):
        return self.body


class RouteTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name) / "loras"
        self.root.mkdir()
        self.path = self.root / "a.pt"
        self.path.write_bytes(b"test")
        self.threads = []
        def fake_recycle(path):
            self.threads.append(threading.current_thread())
            Path(path).unlink()
        self.manager = module.LoraModelManager(lambda: [str(self.root)], recycle=fake_recycle)
        self.routes = {}
        def register(method, path):
            def decorate(handler):
                self.routes[method, path] = handler
                return handler
            return decorate
        module.register_management_routes(register, self.manager)

    async def call(self, method, path, **args):
        response = await self.routes[method, "/lora_gallery/manage/" + path](Request(**args))
        return response.status, json.loads(response.text)

    async def test_poll_never_starts_a_job_and_all_scan_actions_return_same_shape(self):
        status, response = await self.call("GET", "scan", query={"job_id": "unknown"})
        self.assertEqual(404, status)
        self.assertFalse(response["success"])
        self.assertFalse(self.manager.jobs)
        status, response = await self.call("POST", "scan")
        self.assertEqual(200, status)
        expected = {"id", "status", "scanned", "total", "candidates", "bytes_hashed", "total_bytes", "current", "groups"}
        self.assertEqual(expected, set(response["job"]))
        identifier = response["job"]["id"]
        for method, path, args in [("GET", "scan", {"query": {"job_id": identifier}}),
                ("POST", "scan/cancel", {"body": {"job_id": identifier}})]:
            status, response = await self.call(method, path, **args)
            self.assertEqual(200, status)
            self.assertEqual(expected, set(response["job"]))
        for _ in range(100):
            if self.manager.get_job(identifier)["status"] != "running":
                break
            await asyncio.sleep(.005)

    async def test_preview_then_token_only_delete_is_off_event_loop_and_one_use(self):
        status, preview = await self.call("POST", "delete/preview", body={"ids": ["loras/a.pt"]})
        self.assertEqual(200, status)
        self.assertTrue(preview["success"])
        self.assertEqual("recycle", preview["mode"])
        self.assertEqual(1, preview["file_count"])
        self.assertEqual(4, preview["total_bytes"])
        self.assertEqual({"path", "relative", "size", "kind"}, set(preview["models"][0]["files"][0]))
        status, removed = await self.call("POST", "delete", body={"token": preview["token"]})
        self.assertEqual(200, status)
        self.assertEqual(["loras/a.pt"], removed["deleted_ids"])
        self.assertTrue(all(thread is not threading.current_thread() for thread in self.threads))
        status, replay = await self.call("POST", "delete", body={"token": preview["token"]})
        self.assertEqual(400, status)
        self.assertFalse(replay["success"])
        self.assertEqual([], replay["deleted_ids"])

    async def test_malformed_body_and_paths_never_reach_recycler(self):
        for path, body in [("scan", []), ("scan/cancel", []), ("delete/preview", []),
                ("delete", []), ("delete", {"paths": [str(self.path)]}),
                ("delete/preview", {"ids": [str(self.path)]})]:
            with self.subTest(path=path, body=body):
                status, response = await self.call("POST", path, body=body)
                self.assertEqual(400, status)
                self.assertFalse(response["success"])
        self.assertTrue(self.path.exists())
        self.assertFalse(self.threads)


if __name__ == "__main__":
    unittest.main()

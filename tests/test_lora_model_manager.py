"""Management actions use temporary roots and an injected fake recycler only."""
import importlib.util
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location(
    "lora_management_test", Path(__file__).resolve().parents[1] / "eagle_suite/lora_model_manager.py")
manager_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(manager_module)
LoraModelManager = manager_module.LoraModelManager


class ManagerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "loras"
        self.root.mkdir()
        self.recycled, self.invalidated = [], []
        self.manager = LoraModelManager(lambda: [str(self.root)],
            recycle=self.recycle, invalidate=lambda ids, paths: self.invalidated.append((ids, paths)))

    def recycle(self, path):
        # A test-only adapter. Production never calls unlink as a fallback.
        self.recycled.append(Path(path).name)
        Path(path).unlink()

    def file(self, name, data=b"same"):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def wait_job(self, job):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            state = self.manager.get_job(job["id"])
            if state["status"] != "running":
                return state
            time.sleep(.005)
        self.fail("scan worker did not finish")

    def test_only_equal_sizes_are_hashed_and_same_size_different_bytes_are_not_duplicates(self):
        self.file("a.safetensors")
        self.file("b.pt")
        self.file("c.ckpt", b"diff")
        self.file("single.pth", b"single-size")
        job = self.wait_job(self.manager.start_scan())
        self.assertEqual("complete", job["status"], job)
        self.assertEqual((4, 4, 3, 12, 12),
            tuple(job[key] for key in ("total", "scanned", "candidates", "bytes_hashed", "total_bytes")))
        self.assertEqual([["a.safetensors", "b.pt"]],
            [[item["fileName"] for item in group["items"]] for group in job["groups"]])
        self.assertEqual(64, len(job["groups"][0]["hash"]))

    def test_poll_unknown_job_does_not_start_any_scan(self):
        self.file("a.pt")
        with self.assertRaises(ValueError):
            self.manager.get_job("missing")
        self.assertFalse(self.manager.jobs)

    def test_overlapping_roots_deduplicate_canonical_aliases(self):
        self.file("sub/a.pt")
        self.file("b.pt")
        self.manager.roots = lambda: [str(self.root), str(self.root / "sub"), str(self.root)]
        job = self.wait_job(self.manager.start_scan())
        self.assertEqual(2, job["total"])
        self.assertEqual(2, len(job["groups"][0]["items"]))

    def test_hardlink_aliases_are_not_advertised_as_duplicate_storage(self):
        source = self.file("a.pt")
        try:
            os.link(source, self.root / "b.pt")
        except OSError:
            self.skipTest("hardlinks unavailable")
        job = self.wait_job(self.manager.start_scan())
        self.assertEqual("complete", job["status"], job)
        self.assertEqual(1, job["total"])
        self.assertEqual([], job["groups"])
        # The explicitly selected second path still resolves for its own preview.
        manifest = self.manager.preview_delete(["loras/b.pt"])
        self.assertEqual("b.pt", Path(manifest["models"][0]["path"]).name)

    def test_windows_stat_and_fstat_ctime_disagreement_uses_stable_birth_identity(self):
        from types import SimpleNamespace
        common = dict(st_dev=1, st_ino=2, st_size=4, st_mtime_ns=100, st_birthtime_ns=50)
        with mock.patch.object(manager_module.os, "name", "nt"):
            first = self.manager._stat_identity(SimpleNamespace(**common, st_ctime_ns=50))
            second = self.manager._stat_identity(SimpleNamespace(**common, st_ctime_ns=100))
        self.assertEqual(first, second)

    def test_ambiguous_ids_across_roots_are_rejected(self):
        self.file("a.pt")
        other = Path(self.temp.name) / "elsewhere" / "loras"
        other.mkdir(parents=True)
        (other / "a.pt").write_bytes(b"other")
        self.manager.roots = lambda: [str(self.root), str(other)]
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            self.manager.preview_delete(["loras/a.pt"])
        self.assertFalse(self.recycled)

    def test_manifest_exact_associations_omit_backups_and_unknown_prefix_matches(self):
        self.file("foo.safetensors")
        accepted = ["foo.png", "foo.preview.webp", "foo.txt", "foo.json", "foo.metadata.json",
                    "foo.civitai.info", "foo.civitai.json", "foo.info", "foo.safetensors.jpg"]
        preserved = ["foobar.png", "foo-other.txt", "foo.civitai_bak", "foo.plugin.data", "foo.png.tmp"]
        for name in accepted + preserved:
            self.file(name)
        manifest = self.manager.preview_delete(["loras/foo.safetensors"])
        names = {Path(f["path"]).name for f in manifest["models"][0]["files"]}
        self.assertEqual(set(accepted + ["foo.safetensors"]), names)
        result = self.manager.delete(manifest["token"])
        self.assertTrue(result["success"], result)
        self.assertEqual(["loras/foo.safetensors"], result["deleted_ids"])
        self.assertEqual(len(accepted) + 1, result["recycled_file_count"])
        self.assertTrue(all((self.root / name).exists() for name in preserved))
        self.assertEqual(1, len(self.invalidated))
        with self.assertRaises(ValueError):
            self.manager.delete(manifest["token"])

    def test_shared_stem_sidecars_preserved_until_all_sibling_models_are_selected(self):
        for name in ["foo.pt", "foo.safetensors", "foo.png", "foo.txt", "foo.pt.json"]:
            self.file(name)
        one = self.manager.preview_delete(["loras/foo.pt"])
        self.assertEqual({"foo.pt", "foo.pt.json"},
            {Path(f["path"]).name for m in one["models"] for f in m["files"]})
        self.assertEqual({"foo.png", "foo.txt"}, {Path(f["path"]).name for f in one["skipped"]})
        both = self.manager.preview_delete(["loras/foo.pt", "loras/foo.safetensors"])
        self.assertEqual(5, both["file_count"])

    def test_full_filename_sidecar_collision_with_another_model_stem_is_preserved(self):
        for name in ["foo.pt", "foo.pt.safetensors", "foo.pt.json"]:
            self.file(name)
        preview = self.manager.preview_delete(["loras/foo.pt"])
        self.assertEqual(1, preview["file_count"])
        self.assertEqual("foo.pt.json", Path(preview["skipped"][0]["path"]).name)
        self.manager.delete(preview["token"])
        self.assertTrue((self.root / "foo.pt.json").exists())

    def test_changed_model_or_new_sidecar_invalidates_token_before_any_recycle(self):
        model = self.file("foo.pt")
        preview = self.manager.preview_delete(["loras/foo.pt"])
        self.file("foo.txt", b"new sidecar")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.manager.delete(preview["token"])
        self.assertEqual([], self.recycled)
        preview = self.manager.preview_delete(["loras/foo.pt"])
        model.write_bytes(b"replaced model")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.manager.delete(preview["token"])
        self.assertEqual([], self.recycled)

    def test_expired_token_and_arbitrary_paths_are_refused(self):
        self.file("foo.pt")
        self.manager.clock = lambda: 10
        preview = self.manager.preview_delete(["loras/foo.pt"])
        self.manager.clock = lambda: preview["expires_at"] + 1
        with self.assertRaisesRegex(ValueError, "expired"):
            self.manager.delete(preview["token"])
        for ids in [["../outside.pt"], [str(self.root / "foo.pt")], [], "loras/foo.pt"]:
            with self.subTest(ids=ids), self.assertRaises(ValueError):
                self.manager.preview_delete(ids)

    def test_failed_recycle_preserves_models_and_reports_only_actual_partial_removals(self):
        self.file("a.pt")
        self.file("b.pt")
        def recycle(path):
            if Path(path).name == "b.pt":
                raise OSError("network recycle unsupported")
            self.recycle(path)
        self.manager.recycle = recycle
        preview = self.manager.preview_delete(["loras/a.pt", "loras/b.pt"])
        result = self.manager.delete(preview["token"])
        self.assertFalse(result["success"])
        self.assertEqual(["loras/a.pt"], result["deleted_ids"])
        self.assertEqual(1, result["recycled_file_count"])
        self.assertTrue((self.root / "b.pt").exists())
        self.assertEqual(["loras/a.pt"], self.invalidated[0][0])

    def test_stale_writer_cannot_recreate_associated_files(self):
        model = self.file("foo.pt")
        item = {"path": str(model), "_manager_identity": self.manager.file_identity(model)}
        preview = self.manager.preview_delete(["loras/foo.pt"])
        self.manager.delete(preview["token"])
        with self.assertRaises(ValueError):
            with self.manager.write_guard(item, str(self.root / "foo.txt")):
                self.file("foo.txt")
        self.assertFalse((self.root / "foo.txt").exists())

    def test_partial_sibling_failure_keeps_shared_sidecars_for_survivor(self):
        for name in ["foo.pt", "foo.safetensors", "foo.png", "foo.txt"]:
            self.file(name)
        def recycle(path):
            if Path(path).name == "foo.safetensors":
                raise OSError("recycle refused")
            self.recycle(path)
        self.manager.recycle = recycle
        preview = self.manager.preview_delete(["loras/foo.pt", "loras/foo.safetensors"])
        result = self.manager.delete(preview["token"])
        self.assertFalse(result["success"])
        self.assertEqual(["loras/foo.pt"], result["deleted_ids"])
        self.assertEqual({"foo.png", "foo.txt"}, {Path(f["path"]).name for f in result["skipped"]})
        self.assertTrue((self.root / "foo.png").exists())
        self.assertTrue((self.root / "foo.txt").exists())

    def test_reparse_attribute_refuses_model_and_sidecar_without_following_it(self):
        model = self.file("foo.pt")
        sidecar = self.file("foo.txt")
        unsafe = {os.stat(sidecar).st_ino}
        with mock.patch.object(manager_module, "_is_reparse", side_effect=lambda info: info.st_ino in unsafe):
            preview = self.manager.preview_delete(["loras/foo.pt"])
            self.assertEqual(1, preview["file_count"])
            self.assertTrue(preview["skipped"])
            unsafe.add(os.stat(model).st_ino)
            with self.assertRaises(ValueError):
                self.manager.preview_delete(["loras/foo.pt"])

    def test_cancel_during_streaming_stops_before_remaining_bytes_are_hashed(self):
        self.file("a.pt", b"x" * 512 * 1024)
        self.file("b.pt", b"x" * 512 * 1024)
        self.manager.chunk_size = 1
        job = self.manager.start_scan()
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            state = self.manager.get_job(job["id"])
            if state["bytes_hashed"] > 0:
                break
            time.sleep(.001)
        self.assertGreater(state["bytes_hashed"], 0)
        self.manager.cancel_scan(job["id"])
        state = self.wait_job(job)
        self.assertEqual("cancelled", state["status"])
        self.assertLess(state["bytes_hashed"], state["total_bytes"])

    def test_invalidating_cache_failure_still_reports_files_actually_removed(self):
        self.file("a.pt")
        def fail(*args):
            raise RuntimeError("cache unavailable")
        self.manager.invalidate = fail
        preview = self.manager.preview_delete(["loras/a.pt"])
        result = self.manager.delete(preview["token"])
        self.assertFalse(result["success"])
        self.assertEqual(["loras/a.pt"], result["deleted_ids"])
        self.assertEqual(1, result["recycled_file_count"])
        self.assertIn("loras/a.pt", self.manager.deleted_ids)

    def test_post_move_directory_error_preserves_sidecars_and_finalizes_actual_deleted_id(self):
        self.file("a.pt")
        self.file("a.txt")
        self.file("a.json")
        preview = self.manager.preview_delete(["loras/a.pt"])
        listdir = os.listdir
        def list_until_model_moved(path):
            if not (self.root / "a.pt").exists():
                raise PermissionError("directory no longer readable after recycle")
            return listdir(path)
        with mock.patch.object(manager_module.os, "listdir", side_effect=list_until_model_moved):
            result = self.manager.delete(preview["token"])
        self.assertFalse(result["success"])
        self.assertEqual(["loras/a.pt"], result["deleted_ids"])
        self.assertEqual(1, result["recycled_file_count"])
        self.assertEqual(["a.pt"], self.recycled)
        self.assertIn("loras/a.pt", self.manager.deleted_ids)
        self.assertEqual(["loras/a.pt"], self.invalidated[0][0])
        self.assertTrue(any("directory no longer readable" in f["error"] for f in result["failed"]))
        self.assertEqual({"a.txt", "a.json"}, {Path(f["path"]).name for f in result["skipped"]})
        self.assertTrue((self.root / "a.txt").exists())
        self.assertTrue((self.root / "a.json").exists())

    def test_failed_sidecar_reports_later_unattempted_sidecars_as_preserved(self):
        for name in ["a.pt", "a.json", "a.png", "a.txt"]:
            self.file(name)
        preview = self.manager.preview_delete(["loras/a.pt"])
        attempted = []
        def recycle(path):
            attempted.append(Path(path).name)
            if Path(path).name == "a.json":
                raise OSError("sidecar locked")
            self.recycle(path)
        self.manager.recycle = recycle
        result = self.manager.delete(preview["token"])
        self.assertFalse(result["success"])
        self.assertEqual(["a.pt", "a.json"], attempted)
        self.assertEqual(["loras/a.pt"], result["deleted_ids"])
        self.assertEqual(1, result["recycled_file_count"])
        self.assertEqual({"a.png", "a.txt"}, {Path(f["path"]).name for f in result["skipped"]})
        self.assertTrue(all((self.root / name).exists() for name in ("a.json", "a.png", "a.txt")))

    def test_recycle_callback_error_after_move_still_reports_actual_deleted_id(self):
        self.file("a.pt")
        def moved_then_failed(path):
            Path(path).unlink()
            raise OSError("late shell callback error")
        self.manager.recycle = moved_then_failed
        preview = self.manager.preview_delete(["loras/a.pt"])
        result = self.manager.delete(preview["token"])
        self.assertFalse(result["success"])
        self.assertEqual(["loras/a.pt"], result["deleted_ids"])
        self.assertEqual(1, result["recycled_file_count"])

    def test_delete_cancels_running_hash_job_and_removes_published_groups(self):
        self.file("a.pt", b"x" * 1024)
        self.file("b.pt", b"x" * 1024)
        preview = self.manager.preview_delete(["loras/a.pt"])
        self.manager.chunk_size = 1
        entered = threading.Event()
        fdopen = os.fdopen
        manager = self.manager
        class SlowFile:
            def __init__(self, *args): self.file = fdopen(*args)
            def __enter__(self): return self
            def __exit__(self, *args): self.file.close()
            def fileno(self): return self.file.fileno()
            def read(self, size):
                if entered.is_set():
                    next(iter(manager._cancel.values())).wait(5)
                entered.set()
                return self.file.read(size)
        with mock.patch.object(manager_module.os, "fdopen", SlowFile):
            job = self.manager.start_scan()
            self.assertTrue(entered.wait(2))
            result = self.manager.delete(preview["token"])
        self.assertTrue(result["success"], result)
        state = self.manager.get_job(job["id"])
        self.assertEqual("cancelled", state["status"])
        self.assertEqual([], state["groups"])

    def test_symlink_model_and_sidecar_never_recycle_outside_root(self):
        self.file("foo.pt")
        outside = Path(self.temp.name) / "outside.txt"
        outside.write_bytes(b"private")
        try:
            (self.root / "foo.txt").symlink_to(outside)
            (self.root / "escape.pt").symlink_to(outside)
        except OSError:
            self.skipTest("symlink creation unavailable")
        preview = self.manager.preview_delete(["loras/foo.pt"])
        self.assertEqual(1, preview["file_count"])
        self.assertTrue(preview["skipped"])
        with self.assertRaises(ValueError):
            self.manager.preview_delete(["loras/escape.pt"])
        self.manager.delete(preview["token"])
        self.assertEqual(b"private", outside.read_bytes())

    def test_cancel_worker_before_hashing_reaches_terminal_cancelled(self):
        self.file("a.pt")
        self.file("b.pt")
        entered, resume = threading.Event(), threading.Event()
        original = self.manager._inventory
        def wait_inventory(*args, **kwargs):
            entered.set()
            resume.wait(5)
            return original(*args, **kwargs)
        self.manager._inventory = wait_inventory
        job = self.manager.start_scan()
        self.assertTrue(entered.wait(2))
        self.manager.cancel_scan(job["id"])
        resume.set()
        self.assertEqual("cancelled", self.wait_job(job)["status"])


if __name__ == "__main__":
    unittest.main()

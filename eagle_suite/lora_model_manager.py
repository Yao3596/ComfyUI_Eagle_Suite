"""Explicit LoRA duplicate scans and reviewed, recycle-only model removal.

No inventory, hash work, or file operation runs at import. The manager accepts
root/recycler/cache adapters so tests need neither ComfyUI nor real models.
"""
import asyncio
from collections import defaultdict
from contextlib import contextmanager
import copy
import functools
import hashlib
import os
from pathlib import Path
import secrets
import stat
import threading
import time


MODEL_EXTENSIONS = (".safetensors", ".ckpt", ".pt", ".pth")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp", ".gif")
LORA_PROFILE_SUFFIX = ".eagle-lora.json"
SIDECAR_SUFFIXES = IMAGE_EXTENSIONS + tuple(".preview" + ext for ext in IMAGE_EXTENSIONS) + (
    ".txt", ".json", ".metadata.json", ".civitai.info", ".civitai.json", ".info")


def _key(path):
    return os.path.normcase(os.path.realpath(path))


def _is_reparse(info):
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def _sidecar_names(filename):
    names = {(base + suffix).casefold(): suffix for base in (os.path.splitext(filename)[0], filename)
        for suffix in SIDECAR_SUFFIXES}
    names[(filename + LORA_PROFILE_SUFFIX).casefold()] = LORA_PROFILE_SUFFIX
    return names


def recycle_file(path):
    """Recycle one file, refusing unsupported locations without delete fallback.

    Windows uses the modern Shell API and a progress sink which vetoes a
    permanent-delete transition. SHFileOperation/FOF_ALLOWUNDO is deliberately
    not used: its recycling guarantee is only "if possible".
    """
    if os.name != "nt":
        try:
            from send2trash import send2trash
        except ImportError as exc:
            raise OSError("Recycle unavailable: install send2trash on this platform") from exc
        send2trash(path)
        return
    import ctypes
    from ctypes import wintypes
    try:
        import pythoncom
        from win32com.shell import shell, shellcon
        from win32com.server.policy import DesignatedWrapPolicy
    except ImportError as exc:
        raise OSError("Windows Recycle Bin requires pywin32; restart after installing it") from exc
    absolute = os.path.abspath(path)
    drive = os.path.splitdrive(absolute)[0]
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetDriveTypeW.argtypes = [wintypes.LPCWSTR]
    kernel.GetDriveTypeW.restype = wintypes.UINT
    if absolute.startswith("\\\\") or not drive or kernel.GetDriveTypeW(drive + "\\") != 3:
        raise OSError("Recycle unavailable for network, UNC or non-fixed drives; files preserved")

    class Sink:
        _com_interfaces_ = [shell.IID_IFileOperationProgressSink]
        _public_methods_ = ["StartOperations", "FinishOperations", "PreRenameItem", "PostRenameItem",
            "PreMoveItem", "PostMoveItem", "PreCopyItem", "PostCopyItem", "PreDeleteItem",
            "PostDeleteItem", "PreNewItem", "PostNewItem", "UpdateProgress", "ResetTimer",
            "PauseTimer", "ResumeTimer"]

        def PreDeleteItem(self, flags, item):
            if not flags & 0x80:  # TSF_DELETE_RECYCLE_IF_POSSIBLE
                raise pythoncom.com_error(-2147467260, "Permanent deletion refused", None, None)

        def PostDeleteItem(self, flags, item, result, recycled):
            if result < 0:
                raise pythoncom.com_error(result, "Recycle failed", None, None)

        def __getattr__(self, name):
            if name in self._public_methods_:
                return lambda *args: None
            raise AttributeError(name)

    pythoncom.CoInitialize()  # IFileOperation requires an STA, including worker threads.
    operation = item = sink = None
    try:
        operation = pythoncom.CoCreateInstance(shell.CLSID_FileOperation, None,
            pythoncom.CLSCTX_INPROC_SERVER, shell.IID_IFileOperation)
        operation.SetOperationFlags(shellcon.FOF_SILENT | shellcon.FOF_NOCONFIRMATION |
            shellcon.FOF_NOERRORUI | shellcon.FOF_NO_CONNECTED_ELEMENTS |
            0x00100000 | 0x00080000 | 0x20000000)  # EARLYFAILURE, RECYCLEONDELETE, ADDUNDORECORD
        # Some pywin32 builds ship this server gateway without a Python client
        # wrapper. IUnknown safely carries the sink pointer back to the Shell.
        sink = pythoncom.WrapObject(DesignatedWrapPolicy(Sink()),
            shell.IID_IFileOperationProgressSink, pythoncom.IID_IUnknown)
        item = shell.SHCreateItemFromParsingName(absolute, None, shell.IID_IShellItem)
        operation.DeleteItem(item, sink)
        result = operation.PerformOperations()
        if result or operation.GetAnyOperationsAborted():
            raise OSError("Windows could not recycle this file; no permanent deletion was attempted")
    finally:
        operation = item = sink = None
        pythoncom.CoUninitialize()


class LoraModelManager:
    def __init__(self, roots, *, recycle=None, invalidate=None, clock=None, ttl=120, chunk_size=1024 * 1024):
        self.roots = roots
        self.recycle = recycle or recycle_file
        self.invalidate = invalidate or (lambda ids, paths: None)
        self.clock = clock or time.time
        self.ttl = ttl
        self.chunk_size = chunk_size
        self.lock = threading.RLock()
        self.fs_lock = threading.RLock()
        self.jobs = {}
        self._cancel = {}
        self._tokens = {}
        self.deleted_ids = set()
        self._threads = {}
        self._deleting = False

    @staticmethod
    def file_identity(path):
        info = os.stat(path, follow_symlinks=False)
        return LoraModelManager._stat_identity(info)

    @staticmethod
    def _stat_identity(info):
        # Python's Windows stat/fstat can expose different deprecated ctime
        # semantics. Birth time is the stable creation identity on that platform.
        created = getattr(info, "st_birthtime_ns", info.st_ctime_ns) if os.name == "nt" else info.st_ctime_ns
        return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, created)

    def _roots(self):
        result = []
        for root in self.roots():
            absolute = os.path.abspath(root)
            canonical = _key(absolute)
            if os.path.isdir(absolute) and not any(r[0] == canonical for r in result):
                result.append((canonical, os.path.basename(absolute.rstrip("/\\")) or "loras"))
        return result

    def _safe(self, path, roots=None):
        absolute = os.path.abspath(path)
        roots = self._roots() if roots is None else roots
        for root, _ in roots:
            try:
                if os.path.commonpath([os.path.normcase(absolute), root]) != root:
                    continue
                relative = os.path.relpath(absolute, root)
                cursor = root
                for part in Path(relative).parts:
                    cursor = os.path.join(cursor, part)
                    if os.path.lexists(cursor) and _is_reparse(os.lstat(cursor)):
                        raise ValueError(f"symlink/reparse path refused: {absolute}")
                if os.path.commonpath([_key(absolute), root]) != root:
                    raise ValueError(f"outside-root path refused: {absolute}")
                return root
            except (OSError, ValueError) as exc:
                if isinstance(exc, ValueError) and "refused" in str(exc):
                    raise
        raise ValueError(f"outside-root path refused: {absolute}")

    def _inventory(self, cancel=None, progress=None):
        roots = self._roots()
        physical, by_id = {}, {}
        for root, label in roots:
            for directory, dirs, files in os.walk(root, followlinks=False):
                if cancel and cancel.is_set():
                    return [], {}
                safe_dirs = []
                for name in sorted(dirs):
                    try:
                        self._safe(os.path.join(directory, name), roots)
                        safe_dirs.append(name)
                    except ValueError:
                        pass
                dirs[:] = safe_dirs
                for filename in sorted(files, key=str.casefold):
                    if cancel and cancel.is_set():
                        return [], {}
                    if not filename.lower().endswith(MODEL_EXTENSIONS):
                        continue
                    path = os.path.join(directory, filename)
                    try:
                        self._safe(path, roots)
                        if not stat.S_ISREG(os.lstat(path).st_mode):
                            continue
                        identity = self.file_identity(path)
                    except (ValueError, OSError):
                        continue
                    canonical = _key(path)
                    relative = os.path.relpath(path, root).replace("\\", "/")
                    identifier = label + "/" + relative
                    if identifier in by_id and _key(by_id[identifier]["path"]) != canonical:
                        raise ValueError(f"ambiguous model id across roots: {identifier}")
                    item = physical.get(canonical)
                    if item is None:
                        stem = os.path.splitext(filename)[0]
                        item = {"id": identifier, "name": stem, "fileName": filename, "path": path,
                            "folderPath": os.path.dirname(relative), "size": identity[2],
                            "hasPreview": any(os.path.isfile(os.path.join(directory, stem + ext))
                                for ext in IMAGE_EXTENSIONS), "_identity": identity, "_root": root,
                            "_aliases": []}
                        physical[canonical] = item
                        if progress:
                            progress(len(physical), identifier)
                    item["_aliases"].append(identifier)
                    by_id[identifier] = item
        return list(physical.values()), by_id

    def start_scan(self):
        with self.lock:
            if self._deleting:
                raise ValueError("model deletion in progress; start the scan after it finishes")
            for job in self.jobs.values():
                if job["status"] == "running":
                    return copy.deepcopy(job)
            # Bound retained history; GET is only a snapshot and never starts work.
            while len(self.jobs) >= 8:
                old = next(iter(self.jobs))
                self.jobs.pop(old)
                self._cancel.pop(old, None)
                self._threads.pop(old, None)
            identifier = secrets.token_urlsafe(18)
            job = {"id": identifier, "status": "running", "scanned": 0, "total": 0,
                "candidates": 0, "bytes_hashed": 0, "total_bytes": 0, "current": "", "groups": []}
            self.jobs[identifier] = job
            cancelled = self._cancel[identifier] = threading.Event()
            worker = threading.Thread(target=self._scan, args=(identifier, cancelled), daemon=True,
                name="EagleLoRADuplicateScan")
            self._threads[identifier] = worker
            worker.start()
            return copy.deepcopy(job)

    def get_job(self, identifier):
        with self.lock:
            if identifier not in self.jobs:
                raise ValueError("unknown scan job")
            return copy.deepcopy(self.jobs[identifier])

    def cancel_scan(self, identifier):
        with self.lock:
            if identifier not in self.jobs:
                raise ValueError("unknown scan job")
            self._cancel[identifier].set()
            return copy.deepcopy(self.jobs[identifier])

    def _scan(self, identifier, cancelled):
        def update(**fields):
            with self.lock:
                self.jobs[identifier].update(fields)
        try:
            items, _ = self._inventory(cancelled, lambda total, current: update(total=total, current=current))
            if cancelled.is_set():
                return
            # Hard-link aliases do not occupy another physical model payload.
            # Keep their ids resolvable for deletion, but never advertise them as
            # a pair of duplicate files to be cleaned up.
            physical_files = {}
            for item in items:
                dev, inode = item["_identity"][:2]
                physical_files.setdefault((dev, inode) if inode else _key(item["path"]), item)
            items = list(physical_files.values())
            by_size = defaultdict(list)
            for item in items:
                by_size[item["size"]].append(item)
            candidates = [item for bucket in by_size.values() if len(bucket) > 1 for item in bucket]
            update(total=len(items), candidates=len(candidates), total_bytes=sum(i["size"] for i in candidates),
                scanned=len(items) - len(candidates))
            hashes = defaultdict(list)
            for item in candidates:
                if cancelled.is_set():
                    return
                self._safe(item["path"])
                digest = hashlib.sha256()
                flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
                with os.fdopen(os.open(item["path"], flags), "rb") as model:
                    if (self.file_identity(item["path"]) != item["_identity"] or
                            self._stat_identity(os.fstat(model.fileno())) != item["_identity"]):
                        raise ValueError("model changed during scan; start a fresh scan")
                    update(current=item["id"])
                    while True:
                        if cancelled.is_set():
                            return
                        chunk = model.read(self.chunk_size)
                        if not chunk:
                            break
                        digest.update(chunk)
                        with self.lock:
                            self.jobs[identifier]["bytes_hashed"] += len(chunk)
                    if self._stat_identity(os.fstat(model.fileno())) != item["_identity"]:
                        raise ValueError("model changed during scan; start a fresh scan")
                if self.file_identity(item["path"]) != item["_identity"]:
                    raise ValueError("model changed during scan; start a fresh scan")
                hashes[(item["size"], digest.hexdigest())].append(item)
                groups = [{"hash": value, "size": size, "items": [
                    {key: it[key] for key in ("id", "name", "fileName", "folderPath", "size", "hasPreview")}
                    for it in bucket]} for (size, value), bucket in hashes.items() if len(bucket) > 1]
                with self.lock:
                    self.jobs[identifier]["scanned"] += 1
                    if not cancelled.is_set():
                        self.jobs[identifier]["groups"] = groups
            update(status="complete", current="")
        except Exception as exc:
            update(status="error", error=str(exc), current="")
        finally:
            if cancelled.is_set():
                update(status="cancelled", current="")

    def _manifest(self, ids):
        if not isinstance(ids, list) or not ids or len(ids) > 1000 or any(not isinstance(i, str) for i in ids):
            raise ValueError("ids must be a nonempty list of model ids (maximum 1000)")
        _, by_id = self._inventory()
        selected = []
        selected_paths = set()
        for identifier in dict.fromkeys(ids):
            if identifier not in by_id:
                raise ValueError(f"model id not found or unsafe: {identifier}")
            item = by_id[identifier]
            if _key(item["path"]) not in selected_paths:
                selected.append((identifier, item))
                selected_paths.add(_key(item["path"]))
        models, signatures, skipped = [], {}, []
        claimed = set()
        for identifier, item in selected:
            path = item["path"]
            directory, filename = os.path.split(path)
            entries = os.listdir(directory)
            owners = defaultdict(set)
            for name in entries:
                if name.lower().endswith(MODEL_EXTENSIONS):
                    for candidate in _sidecar_names(name):
                        owners[candidate].add(_key(os.path.join(directory, name)))
            allowed = _sidecar_names(filename)
            files = []
            names = [filename] + [name for name in sorted(entries, key=str.casefold) if name.casefold() in allowed]
            for name in names:
                full = os.path.join(directory, name)
                canonical = _key(full)
                if canonical in claimed:
                    continue
                if name != filename and not owners[name.casefold()].issubset(selected_paths):
                    skipped.append({"path": full, "reason": "shared stem sidecar belongs to an unselected model"})
                    continue
                try:
                    self._safe(full)
                    if not stat.S_ISREG(os.lstat(full).st_mode):
                        raise ValueError("not a regular file")
                    identity = self.file_identity(full)
                except (ValueError, OSError) as exc:
                    if name == filename:
                        raise ValueError(f"model changed or became unsafe: {full}") from exc
                    skipped.append({"path": full, "reason": str(exc)})
                    continue
                suffix = allowed.get(name.casefold(), "")
                kind = "model" if name == filename else "preview" if suffix.endswith(IMAGE_EXTENSIONS) else "trigger" if suffix == ".txt" else "metadata"
                files.append({"path": full, "relative": os.path.relpath(full, item["_root"]).replace("\\", "/"),
                    "size": identity[2], "kind": kind})
                signatures[canonical] = identity
                claimed.add(canonical)
            models.append({"id": identifier, "name": item["name"], "path": path, "files": files})
        return {"models": models, "file_count": len(signatures), "total_bytes": sum(s[2] for s in signatures.values()),
            "skipped": skipped, "mode": "recycle"}, signatures, selected

    def preview_delete(self, ids):
        with self.fs_lock:
            manifest, signatures, selected = self._manifest(ids)
            token = secrets.token_urlsafe(32)
            expires = self.clock() + self.ttl
            with self.lock:
                self._tokens = {key: val for key, val in self._tokens.items() if val["expires"] > self.clock()}
                while len(self._tokens) >= 32:
                    self._tokens.pop(next(iter(self._tokens)))
                self._tokens[token] = {"ids": list(ids), "manifest": copy.deepcopy(manifest),
                    "signatures": signatures, "expires": expires}
            return {"success": True, "token": token, "expires_at": expires, **manifest}

    @contextmanager
    def _deletion_scope(self):
        with self.fs_lock:
            with self.lock:
                self._deleting = True
            try:
                yield
            finally:
                with self.lock:
                    self._deleting = False

    def delete(self, token):
        if not isinstance(token, str):
            raise ValueError("preview token required")
        with self._deletion_scope():
            with self.lock:
                preview = self._tokens.pop(token, None)
            if not preview:
                raise ValueError("invalid or already used preview token")
            if self.clock() >= preview["expires"]:
                raise ValueError("preview token expired; review a fresh manifest")
            try:
                manifest, signatures, selected = self._manifest(preview["ids"])
            except ValueError as exc:
                raise ValueError("files changed since preview; review a fresh manifest") from exc
            if signatures != preview["signatures"] or manifest != preview["manifest"]:
                raise ValueError("files changed since preview; review a fresh manifest")
            # Close this manager's streaming handles before asking the Shell to
            # recycle models. Never wait for a worker while holding state lock.
            with self.lock:
                workers = [self._threads[job_id] for job_id, job in self.jobs.items() if job["status"] == "running"]
                for job_id, job in self.jobs.items():
                    if job["status"] == "running":
                        self._cancel[job_id].set()
            for worker in workers:
                worker.join(timeout=5)
                if worker.is_alive():
                    raise ValueError("scan is still closing a file; files preserved, review a fresh manifest and retry")
            recycled, failed, removed, skipped = [], [], [], []

            def recycle(file):
                path = file["path"]
                attempted = False
                try:
                    self._safe(path)
                    if self.file_identity(path) != signatures[_key(path)]:
                        raise ValueError("file changed while recycling; remaining files preserved")
                    attempted = True
                    self.recycle(path)
                    if os.path.lexists(path):
                        raise OSError("recycle did not remove file; file preserved")
                    recycled.append(path)
                    return True
                except Exception as exc:
                    failed.append({"path": path, "error": str(exc)})
                    # Shell callbacks can fail after the move completed. Do not
                    # leave selections pointing at a model that actually vanished.
                    if attempted and not os.path.lexists(path):
                        recycled.append(path)
                        return True
                    return False

            # Recycle all model files before considering their shared sidecars.
            # A failed sibling model keeps ownership of stem-only metadata.
            current_path = ""
            try:
                for identifier, item in selected:
                    current_path = item["path"]
                    model = next(m for m in manifest["models"] if m["id"] == identifier)
                    if recycle(next(f for f in model["files"] if f["kind"] == "model")):
                        removed.append((identifier, item))
                for identifier, item in removed:
                    model = next(m for m in manifest["models"] if m["id"] == identifier)
                    directory = os.path.dirname(item["path"])
                    current_path = directory
                    remaining_names = set()
                    for name in os.listdir(directory):
                        if name.lower().endswith(MODEL_EXTENSIONS):
                            remaining_names.update(_sidecar_names(name))
                    for file in model["files"]:
                        if file["kind"] == "model":
                            continue
                        current_path = file["path"]
                        if os.path.basename(file["path"]).casefold() in remaining_names:
                            skipped.append({"path": file["path"], "reason": "sibling model was not recycled; shared sidecar preserved"})
                            continue
                        if not recycle(file):
                            break
            except Exception as exc:
                # A directory can disappear or become unreadable after a model
                # moved. Preserve the remaining files and still finalize every
                # actual removal; the route must never replace it with an empty
                # generic error response.
                failed.append({"path": current_path, "error": str(exc)})
            handled_paths = set(recycled) | {entry["path"] for entry in failed + skipped}
            for model in manifest["models"]:
                for file in model["files"]:
                    if file["path"] not in handled_paths:
                        skipped.append({"path": file["path"],
                            "reason": "not attempted after an earlier recycle or directory error; file left untouched"})
                        handled_paths.add(file["path"])
            deleted_ids = list(dict.fromkeys(alias for _, item in removed for alias in item["_aliases"]))
            if deleted_ids:
                with self.lock:
                    self.deleted_ids.update(deleted_ids)
                    for cancel in self._cancel.values():
                        cancel.set()
                    for job in self.jobs.values():
                        for group in job["groups"]:
                            group["items"] = [i for i in group["items"] if i["id"] not in deleted_ids]
                        job["groups"] = [g for g in job["groups"] if len(g["items"]) > 1]
                try:
                    self.invalidate(deleted_ids, recycled)
                except Exception as exc:
                    failed.append({"path": "", "error": "Files recycled but cache refresh failed: " + str(exc)})
            response = {"success": not failed, "deleted_ids": deleted_ids,
                "recycled_file_count": len(recycled), "recycled_files": recycled, "failed": failed,
                "skipped": skipped, "mode": "recycle"}
            if failed:
                response["error"] = "Some files could not be recycled; review failed paths before retrying"
            return response

    @contextmanager
    def write_guard(self, item, destination=None):
        """Serialize local writes with deletion and reject stale enrich results."""
        with self.fs_lock:
            path = item["path"]
            self._safe(path)
            if not os.path.isfile(path):
                raise ValueError("model no longer exists; stale metadata write refused")
            actual = self.file_identity(path)
            expected = item.get("_manager_identity")
            if expected is not None and tuple(expected) != actual:
                raise ValueError("model changed; stale metadata write refused")
            if "size" in item and item["size"] != actual[2]:
                raise ValueError("model changed; stale metadata write refused")
            if "modified" in item and abs(item["modified"] - os.stat(path).st_mtime) > .001:
                raise ValueError("model changed; stale metadata write refused")
            if destination:
                self._safe(destination)
                self._safe(destination + ".tmp")
            yield

    def guard_writer(self, suffix):
        def decorate(func):
            @functools.wraps(func)
            def guarded(item, *args, **kwargs):
                destination = os.path.splitext(item["path"])[0] + suffix
                with self.write_guard(item, destination):
                    return func(item, *args, **kwargs)
            return guarded
        return decorate


def register_management_routes(route, manager):
    """Keep route registration beside the manager; all blocking work is off-loop."""
    from aiohttp import web

    async def body_object(request):
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError("JSON object required")
        return body

    def error(exc, status=400):
        return web.json_response({"success": False, "error": str(exc),
            "deleted_ids": [], "recycled_file_count": 0}, status=status)

    @route("POST", "/lora_gallery/manage/scan")
    async def start(request):
        try:
            await body_object(request)
            return web.json_response({"success": True, "job": manager.start_scan()})
        except (ValueError, TypeError) as exc:
            return error(exc)

    @route("GET", "/lora_gallery/manage/scan")
    async def poll(request):
        try:
            return web.json_response({"success": True, "job": manager.get_job(request.query.get("job_id", ""))})
        except ValueError as exc:
            return error(exc, 404)

    @route("POST", "/lora_gallery/manage/scan/cancel")
    async def cancel(request):
        try:
            body = await body_object(request)
            return web.json_response({"success": True, "job": manager.cancel_scan(body.get("job_id", ""))})
        except (ValueError, TypeError) as exc:
            return error(exc)

    @route("POST", "/lora_gallery/manage/delete/preview")
    async def preview(request):
        try:
            body = await body_object(request)
            return web.json_response(await asyncio.to_thread(manager.preview_delete, body.get("ids")))
        except (ValueError, TypeError, OSError) as exc:
            return error(exc)

    @route("POST", "/lora_gallery/manage/delete")
    async def delete(request):
        try:
            body = await body_object(request)
            return web.json_response(await asyncio.to_thread(manager.delete, body.get("token")))
        except (ValueError, TypeError, OSError) as exc:
            return error(exc)

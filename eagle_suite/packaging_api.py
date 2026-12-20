"""Read-only Print Ruler v1 client and immutable local shot cache."""
import argparse
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time

MIB = 1024 * 1024
FILES = {name: name + ".png" for name in ("product", "mask", "depth", "clay", "stage")}
FILES["scene"] = "scene.json"
_START_LOCK = threading.Lock()
_KEY = re.compile(r"[A-Za-z0-9_-]{24,96}")


class WorkbenchError(ValueError):
    pass


class MissingShot(WorkbenchError):
    pass


class Offline(WorkbenchError):
    pass


def home():
    return Path(os.environ.get("EAGLE_PACKAGING_HOME") or Path.home() / ".eagle-suite" / "packaging")


def _unprotect(data):
    """Unwrap the current user's DPAPI blob, without opening a desktop dialog."""
    import ctypes as ct

    class Blob(ct.Structure):
        _fields_ = [("size", ct.c_uint32), ("pointer", ct.c_void_p)]

    decrypt = ct.WinDLL("crypt32", use_last_error=True).CryptUnprotectData
    decrypt.argtypes = [ct.POINTER(Blob), ct.c_void_p, ct.c_void_p, ct.c_void_p,
                        ct.c_void_p, ct.c_uint32, ct.POINTER(Blob)]
    decrypt.restype = ct.c_int
    release = ct.WinDLL("kernel32").LocalFree
    release.argtypes = [ct.c_void_p]
    release.restype = ct.c_void_p
    buffer = ct.create_string_buffer(data)
    source, output = Blob(len(data), ct.addressof(buffer)), Blob()
    if not decrypt(ct.byref(source), None, None, None, None, 1, ct.byref(output)):
        raise ct.WinError(ct.get_last_error())
    try:
        return ct.string_at(output.pointer, output.size)
    finally:
        release(output.pointer)


def platform_key():
    """Follow the platform's own key rotation without locking or modifying its files."""
    base = Path(os.environ.get("LOCALAPPDATA", "")) if os.name == "nt" else Path.home() / ".config"
    if not base.is_absolute():
        return None
    path = base / "PrintRuler" / "workbench.key"
    try:
        folder, info = path.parent.lstat(), path.lstat()
        if not stat.S_ISDIR(folder.st_mode) or not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 16384:
            return None
        for entry in (folder, info):
            if getattr(entry, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                return None
            if os.name != "nt" and (entry.st_uid != os.getuid() or entry.st_mode & 0o077):
                return None
        raw = path.read_bytes()
        key = (_unprotect(raw) if os.name == "nt" else raw).decode("ascii")
        return key if _KEY.fullmatch(key) else None
    except (OSError, UnicodeError):
        return None


def _settings():
    fixed = os.environ.get("YQC_WORKBENCH_KEY")
    options = {}
    if not fixed:
        try:
            saved = json.loads((home() / "config.json").read_text("utf-8"))
            if isinstance(saved, dict):
                options = saved
        except (OSError, ValueError, RecursionError):
            pass
    try:
        port = int(os.environ.get("YQC_WORKBENCH_PORT") or options.get("port", 47827))
    except (ValueError, TypeError):
        port = 0
    # Never forward the platform's default credential to an unrelated port.
    candidates = [fixed] if fixed else [platform_key() if port == 47827 else None, options.get("key")]
    keys = tuple(dict.fromkeys(k for k in candidates if isinstance(k, str) and _KEY.fullmatch(k)))
    if not 1024 <= port <= 65535 or (not keys and (fixed or options.get("key"))):
        raise WorkbenchError("请检查工作台端口和密钥。密钥应为 24–96 位字母、数字、下划线或短横线。")
    if not keys:
        raise WorkbenchError("请在本机启动印前尺 API，或设置 YQC_WORKBENCH_KEY。离线时仍可应用本地工程。")
    root = options.get("root")
    return port, keys, root if isinstance(root, str) else None


def config():
    port, keys, root = _settings()
    return port, keys[0], root


def shot_id(value):
    if not isinstance(value, str) or not re.fullmatch("[a-f0-9]{32}", value):
        raise WorkbenchError("机位 ID 格式无效。")
    return value


def parse(data):
    try:
        obj = json.loads(data.decode("utf-8"), parse_constant=_invalid_number)
        if isinstance(obj, dict):
            return obj
    except (UnicodeError, ValueError, RecursionError):
        pass
    raise WorkbenchError("工作台返回了无效的 JSON。")


def _invalid_number(_):
    raise ValueError("Non-finite JSON number")


def manifest(data, expected=""):
    return validated_manifest(parse(data), expected)


def validated_manifest(obj, expected=""):
    files = obj.get("files")
    if (obj.get("schema") != "yqc.shot.v1" or not isinstance(files, dict)
            or set(files) not in (set(FILES), set(FILES) - {"stage"})
            or any(files[k] != FILES[k] for k in files)
            or not all(type(obj.get(k)) is int and 0 < obj[k] <= 8192 for k in ("width", "height"))
            or (expected and expected != obj.get("id"))):
        raise WorkbenchError("工作台机位清单、尺寸或文件名不正确。")
    return {"id": shot_id(obj.get("id")), "schema": "yqc.shot.v1", "files": files,
            "width": obj["width"], "height": obj["height"]}


class Client:
    def __init__(self):
        self.port, self._keys, self._root = _settings()
        self._key = self._keys[0]

    def request(self, path, limit=MIB):
        for key in self._keys:
            data = self._read(path, limit, key)
            if data is not None:
                self._key = key
                self._keys = (key,)
                return data
        raise WorkbenchError("工作台密钥不匹配，请检查本机工作台配对。")

    def _read(self, path, limit, key):
        # A fresh HTTPConnection never follows redirects, reads proxy settings or
        # accepts an address from a workflow, uploaded scene or URL parameter.
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            conn.request("GET", path, headers={"Authorization": "Bearer " + key})
            with conn.getresponse() as res:
                if res.status == 401:
                    return None
                if res.status == 404:
                    raise MissingShot("工作台尚未发布机位，或该机位已被替换。请重新读取最新机位。")
                if res.status != 200:
                    message = {
                        403: "工作台只允许本机连接。",
                        409: "工作台正在接收另一份机位，请稍后重试。",
                    }.get(res.status, f"工作台请求失败（HTTP {res.status}）。")
                    raise WorkbenchError(message)
                data = res.read(limit + 1)
                if not data or len(data) > limit or (res.length is not None and res.length != 0):
                    raise WorkbenchError("工作台文件为空、过大或传输不完整。")
                return data
        except ConnectionRefusedError:
            raise Offline(f"未连接到 127.0.0.1:{self.port}，请点击「连接工作台」或启动印前尺 API。") from None
        except (OSError, http.client.HTTPException):
            raise WorkbenchError("工作台传输失败，请检查本地 API 端口和服务状态。") from None
        finally:
            conn.close()

    def health(self):
        obj = parse(self.request("/v1/health"))
        if obj.get("schema") != "yqc.workbench.v1" or obj.get("ok") is not True or "latest" not in obj:
            raise WorkbenchError("此端口不是印前尺工作台 v1。")
        return None if obj["latest"] is None else shot_id(obj["latest"])

    def connect(self):
        # Launch only on an explicit local UI action, from the locally paired path.
        with _START_LOCK:
            try:
                return self.health()
            except Offline:
                if not self._root:
                    raise
            script = Path(self._root) / "comfy" / "workbench.py"
            if not script.is_file():
                raise WorkbenchError("找不到已配对的印前尺目录，请重新配对。")
            try:
                process = subprocess.Popen(
                    [sys.executable, "-B", str(script), "--port", str(self.port)],
                    cwd=home(), env={**os.environ, "YQC_WORKBENCH_KEY": self._key, "PYTHONUTF8": "1"},
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            except OSError:
                raise WorkbenchError("无法启动工作台，请检查 Python 及配对目录。") from None
            for _ in range(50):
                time.sleep(0.1)
                if process.poll() is not None:
                    break
                try:
                    return self.health()
                except Offline:
                    continue
            raise WorkbenchError("工作台未能启动，请检查端口和印前尺版本。")

    def fetch_manifest(self, target=""):
        return manifest(self.request("/v1/shots/" + (shot_id(target) if target else "latest")), target)

    def file(self, info, role):
        name = info["files"][role]
        return self.request("/v1/shots/" + info["id"] + "/" + name, MIB if role == "scene" else 80 * MIB)


def cached(target):
    path = home() / "shots" / shot_id(target)
    if path.is_dir():
        return manifest((path / "manifest.json").read_bytes(), target)
    return None


def read_file(info, role, client=None):
    if client:
        return client.file(info, role)
    path = home() / "shots" / info["id"] / info["files"][role]
    if not 0 < path.stat().st_size <= (MIB if role == "scene" else 80 * MIB):
        raise WorkbenchError("本地机位文件大小异常。")
    return path.read_bytes()


def batch(target, consume):
    """Never mix generations. Restart only a replaceable latest read, once."""
    if target and (info := cached(target)):
        return consume(info, None)
    client = Client()
    for attempt in range(2):
        try:
            return consume(client.fetch_manifest(target), client)
        except MissingShot:
            if target or attempt:
                raise


def store(info, fetch, validate):
    """Use the same all-or-nothing commit for local renders and remote pins."""
    root = home() / "shots"
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with TemporaryDirectory(dir=root) as tmp:
        folder = Path(tmp) / "shot"
        folder.mkdir()
        for role, filename in info["files"].items():
            data = fetch(role)
            validate(info, role, data)
            (folder / filename).write_bytes(data)
            del data
        (folder / "manifest.json").write_text(json.dumps(info), encoding="utf-8")
        try:
            folder.rename(root / info["id"])
        except OSError:
            if not cached(info["id"]):
                raise
    return info


def pin(target, validate):
    def save(info, client):
        if client is None:
            return info
        return store(info, lambda role: read_file(info, role, client), validate)
    return batch(shot_id(target), save)


def pair():
    parser = argparse.ArgumentParser(description="Pair Eagle with a trusted local Print Ruler installation.")
    parser.add_argument("root", type=Path)
    parser.add_argument("--port", type=int, default=47827)
    args = parser.parse_args()
    path = args.root.resolve()
    if not (path / "comfy/workbench.py").is_file() or not (path / "releases/P9.html").is_file():
        parser.error("Expected comfy/workbench.py and releases/P9.html inside the extracted folder.")
    if not 1024 <= args.port <= 65535:
        parser.error("Port must be 1024–65535.")
    if os.environ.get("YQC_WORKBENCH_KEY") or os.environ.get("YQC_WORKBENCH_PORT"):
        parser.error("Clear YQC_WORKBENCH_KEY and YQC_WORKBENCH_PORT before pairing.")
    home().mkdir(parents=True, exist_ok=True, mode=0o700)
    dest = home() / "config.json"
    options = {"root": str(path), "port": args.port}
    # A Windows platform credential stays in its original DPAPI-protected file.
    try:
        old = json.loads(dest.read_text("utf-8")) if dest.exists() else {}
    except (OSError, ValueError, RecursionError):
        parser.error("Unable to load the local packaging configuration.")
    key = old.get("key") if isinstance(old, dict) else None
    if isinstance(key, str) and _KEY.fullmatch(key):
        options["key"] = key
    elif args.port != 47827 or not platform_key():
        options["key"] = secrets.token_urlsafe(32)
    with TemporaryDirectory(dir=home()) as tmp:
        entry = Path(tmp) / "config.json"
        entry.write_text(json.dumps(options), encoding="utf-8")
        entry.chmod(0o600)
        entry.replace(dest)
    client = Client()
    client.connect()
    print(f"Connected to 127.0.0.1:{client.port}. Local settings: {dest}")


if __name__ == "__main__":
    pair()

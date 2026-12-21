"""Read-only Print Ruler v1 client and immutable local shot cache."""
import argparse
import base64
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
_SETTINGS_LOCK = threading.Lock()
_KEY = re.compile(r"[A-Za-z0-9_-]{24,96}")
_DEFAULT_PORT = 47827


class WorkbenchError(ValueError):
    pass


class MissingShot(WorkbenchError):
    pass


class Offline(WorkbenchError):
    pass


def home():
    return Path(os.environ.get("EAGLE_PACKAGING_HOME") or Path.home() / ".eagle-suite" / "packaging")


def _dpapi(data, *, protect=False):
    """Only the current Windows user can open a saved Key. Never show a dialog."""
    import ctypes as ct

    class Blob(ct.Structure):
        _fields_ = [("size", ct.c_uint32), ("pointer", ct.c_void_p)]

    crypt32 = ct.WinDLL("crypt32", use_last_error=True)
    convert = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    convert.argtypes = [ct.POINTER(Blob), ct.c_void_p, ct.c_void_p, ct.c_void_p,
                        ct.c_void_p, ct.c_uint32, ct.POINTER(Blob)]
    convert.restype = ct.c_int
    release = ct.WinDLL("kernel32").LocalFree
    release.argtypes = [ct.c_void_p]
    release.restype = ct.c_void_p
    buffer = ct.create_string_buffer(data)
    source, output = Blob(len(data), ct.addressof(buffer)), Blob()
    if not convert(ct.byref(source), None, None, None, None, 1, ct.byref(output)):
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
        key = (_dpapi(raw) if os.name == "nt" else raw).decode("ascii")
        return key if _KEY.fullmatch(key) else None
    except (OSError, UnicodeError):
        return None


def _load_options(*, for_write=False):
    try:
        options = json.loads((home() / "config.json").read_text("utf-8"))
        if isinstance(options, dict):
            return options
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, RecursionError):
        pass
    if for_write:
        raise WorkbenchError("无法读取现有 Eagle 配置，已取消保存。")
    return {}


def _store_options(options, port, key=None):
    # Platform credentials stay in the platform's own storage. Only persist
    # manually supplied Eagle credentials and never carry one to another port.
    updated = {**options, "port": port}
    for field in ("key", "key_dpapi", "key_source"):
        updated.pop(field, None)
    if key:
        updated["key_source"] = "saved"
        if os.name == "nt":
            protected = _dpapi(key.encode("ascii"), protect=True)
            updated["key_dpapi"] = base64.b64encode(protected).decode("ascii")
        else:
            updated["key"] = key
    home().mkdir(parents=True, exist_ok=True, mode=0o700)
    with TemporaryDirectory(dir=home()) as tmp:
        entry = Path(tmp) / "config.json"
        entry.write_text(json.dumps(updated, ensure_ascii=False), encoding="utf-8")
        entry.chmod(0o600)
        entry.replace(home() / entry.name)


def _port(value):
    try:
        return int(value) if type(value) in (str, int) else 0
    except (ValueError, TypeError):
        return 0


def _saved_key(options, port):
    if port != _port(options.get("port", _DEFAULT_PORT)):
        return None
    key = options.get("key")
    if "key_dpapi" in options:
        if os.name != "nt":
            return None
        try:
            encrypted = base64.b64decode(options["key_dpapi"], validate=True)
            key = _dpapi(encrypted).decode("ascii")
        except (OSError, TypeError, ValueError):
            return None
    return key if isinstance(key, str) and _KEY.fullmatch(key) else None


def _endpoint(options, requested=None):
    """Return the active port and ordered, port-bound keys with source labels."""
    fixed = os.environ.get("YQC_WORKBENCH_KEY")
    override = os.environ.get("YQC_WORKBENCH_PORT")
    locked = bool(fixed or override)
    port = _port(override or (_DEFAULT_PORT if fixed else options.get("port", _DEFAULT_PORT)))
    if requested is not None:
        if locked and requested != port:
            raise WorkbenchError("当前端口由启动环境指定，不可更改。")
        port = requested
    if fixed:
        return port, {fixed: "environment"} if _KEY.fullmatch(fixed) else {}, locked
    platform = platform_key() if port == _DEFAULT_PORT else None
    saved = _saved_key(options, port)
    candidates = [(platform, "platform"), (saved, "saved")]
    if options.get("key_source") == "saved":
        candidates.reverse()
    keys = {}
    for key, source in candidates:
        if key:
            keys.setdefault(key, source)
    return port, keys, locked


def connection_settings():
    port, keys, locked = _endpoint(_load_options())
    return {"port": port, "hasKey": bool(keys), "source": next(iter(keys.values()), "none"),
            "locked": locked}


def _settings():
    options = _load_options()
    port, keys, locked = _endpoint(options)
    if not 1024 <= port <= 65535 or (not keys and os.environ.get("YQC_WORKBENCH_KEY")):
        raise WorkbenchError("请检查工作台端口和密钥。密钥应为 24–96 位字母、数字、下划线或短横线。")
    if not keys:
        raise WorkbenchError("当前端口没有可用的密钥，请在「API 设置」中填入印前尺 API Key。")
    root = None if locked else options.get("root")
    return port, tuple(keys), root if isinstance(root, str) else None


def test_connection(payload):
    if not isinstance(payload, dict) or set(payload) - {"port", "key", "save"}:
        raise WorkbenchError("请仅提交本机端口、API Key 和保存选项。")
    port, key, save = payload.get("port"), payload.get("key", ""), payload.get("save", False)
    if type(port) is not int or not 1024 <= port <= 65535:
        raise WorkbenchError("请输入 1024–65535 之间的整数端口。")
    if type(save) is not bool or not isinstance(key, str):
        raise WorkbenchError("API Key 或保存选项格式错误。")
    key = key.strip()
    if key and not _KEY.fullmatch(key):
        raise WorkbenchError("API Key 需为 24–96 位字母、数字、下划线或短横线。请勿使用临时配对码。")
    with _SETTINGS_LOCK:
        options = _load_options(for_write=save)
        _, keys, locked = _endpoint(options, port)
        if locked and (key or save):
            raise WorkbenchError("当前连接由启动环境指定，仅允许使用现有配置测试连接。")
        if key:
            keys = {key: "saved"}
        if not keys:
            raise WorkbenchError("当前端口没有已配对的密钥，请输入此端口的印前尺 API Key。")
        client = Client(probe=(port, tuple(keys)))
        try:
            latest = client.health()
        except MissingShot:
            raise WorkbenchError("该端口未提供印前尺工作台 API。") from None
        source = keys[client._key]
        if save:
            if options != _load_options(for_write=True):
                raise WorkbenchError("配置在测试期间已变更，请重新测试后保存。")
            if key or options.get("port") != port or source == "saved" or _saved_key(options, port):
                _store_options(options, port, client._key if source == "saved" else None)
        return {"port": port, "hasKey": True, "source": source, "locked": locked,
                "latest": latest, "saved": save}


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
    def __init__(self, *, probe=None):
        self.port, self._keys, self._root = (*probe, None) if probe else _settings()
        self._key = self._keys[0]
        self._timeout = 5 if probe else 20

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
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=self._timeout)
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
            # The default service owns its rotating key. Supplying the same
            # key via the environment would silently disable browser pairing.
            env = {**os.environ, "PYTHONUTF8": "1"}
            if self.port != _DEFAULT_PORT or self._key != platform_key():
                env["YQC_WORKBENCH_KEY"] = self._key
            try:
                process = subprocess.Popen(
                    [sys.executable, "-B", str(script), "--port", str(self.port)],
                    cwd=home(), env=env,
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
        # A Windows scanner may briefly hold a new PNG or its parent open.
        # Retry only the atomic rename, never the render or the API download.
        for delay in (0.02, 0.06, 0.15, None):
            try:
                folder.rename(root / info["id"])
                break
            except OSError as exc:
                if cached(info["id"]):
                    break
                if delay is None or getattr(exc, "winerror", None) not in (5, 32):
                    raise
                time.sleep(delay)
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
    dest = home() / "config.json"
    try:
        options = _load_options(for_write=True)
        options["root"] = str(path)
        key = _saved_key(options, args.port)
        if not key and (args.port != _DEFAULT_PORT or not platform_key()):
            key = secrets.token_urlsafe(32)
        _store_options(options, args.port, key)
    except (OSError, WorkbenchError):
        parser.error("Unable to load or save the local packaging configuration.")
    client = Client()
    client.connect()
    print(f"Connected to 127.0.0.1:{client.port}. Local settings: {dest}")


if __name__ == "__main__":
    pair()

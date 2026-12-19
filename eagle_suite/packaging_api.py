"""Local Print Ruler v1 client. Run this file once to pair an installed workbench."""
import argparse
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time

MIB = 1024 * 1024
FILES = {name: name + ".png" for name in ("product", "mask", "depth", "clay", "stage")}
FILES["scene"] = "scene.json"
_START_LOCK = threading.Lock()


class WorkbenchError(ValueError):
    pass


class MissingShot(WorkbenchError):
    pass


class Offline(WorkbenchError):
    pass


def home():
    return Path(os.environ.get("EAGLE_PACKAGING_HOME") or Path.home() / ".eagle-suite" / "packaging")


def config():
    key = os.environ.get("YQC_WORKBENCH_KEY")
    options = {}
    if not key:
        try:
            options = json.loads((home() / "config.json").read_text("utf-8"))
            key = options["key"]
        except (OSError, KeyError, TypeError, ValueError):
            raise WorkbenchError("请先运行 Eagle 的包装工作台配对脚本，或设置 YQC_WORKBENCH_KEY。") from None
    try:
        port = int(os.environ.get("YQC_WORKBENCH_PORT") or options.get("port", 47827))
    except (ValueError, TypeError):
        port = 0
    if not 1024 <= port <= 65535 or not isinstance(key, str) or not re.fullmatch(r"[\w-]{24,96}", key, re.ASCII):
        raise WorkbenchError("请检查工作台端口和密钥。密钥应为 24–96 位字母、数字、下划线或短横线。")
    return port, key, options.get("root")


def shot_id(value):
    if not isinstance(value, str) or not re.fullmatch("[a-f0-9]{32}", value):
        raise WorkbenchError("机位 ID 格式无效。")
    return value


def parse(data):
    try:
        obj = json.loads(data.decode("utf-8"))
        if isinstance(obj, dict):
            return obj
    except (UnicodeError, ValueError, RecursionError):
        pass
    raise WorkbenchError("工作台返回了无效的 JSON。")


def manifest(data, expected=""):
    obj = parse(data)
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
        self.port, self._key, self._root = config()

    def request(self, path, limit=MIB, body=None):
        # A fresh HTTPConnection never follows redirects, reads proxy settings or
        # accepts an address from a workflow, uploaded scene or URL parameter.
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60 if body is not None else 20)
        headers = {} if path == "/workbench" else {"Authorization": "Bearer " + self._key}
        if body is not None:
            headers["Content-Type"] = "application/zip"
        try:
            conn.request("POST" if body is not None else "GET", path, body, headers)
            with conn.getresponse() as res:
                if res.status == 404:
                    if path == "/workbench":
                        raise WorkbenchError("找不到 3D 工作台，请检查印前尺的 releases 目录。")
                    raise MissingShot("工作台尚未发布机位，或该机位已被替换。请重新读取最新机位。")
                if res.status != (201 if body is not None else 200):
                    message = {
                        400: "工作台拒绝了素材包，请检查 PNG 和场景尺寸。",
                        401: "工作台密钥不匹配，请检查本机配置并重启工作台服务。",
                        403: "工作台只允许本机连接。",
                        409: "工作台正在接收另一份机位，请稍后重试。",
                        413: "素材包过大，请降低分辨率。",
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

    def publish(self, data):
        return manifest(self.request("/v1/shots", body=data))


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


def pin(target, validate):
    """Publish a complete directory atomically. Never cache a partial download."""
    def save(info, client):
        if client is None:
            return info
        root = home() / "shots"
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        with TemporaryDirectory(dir=root) as tmp:
            folder = Path(tmp) / "shot"
            folder.mkdir()
            for role, filename in info["files"].items():
                data = read_file(info, role, client)
                validate(info, role, data)
                (folder / filename).write_bytes(data)
            (folder / "manifest.json").write_text(json.dumps(info), encoding="utf-8")
            try:
                folder.rename(root / info["id"])
            except OSError:
                if not cached(info["id"]):
                    raise
        return info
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
    key = config()[1] if dest.exists() else secrets.token_urlsafe(32)
    with TemporaryDirectory(dir=home()) as tmp:
        entry = Path(tmp) / "config.json"
        entry.write_text(json.dumps({"root": str(path), "key": key, "port": args.port}), encoding="utf-8")
        entry.chmod(0o600)
        entry.replace(dest)
    client = Client()
    client.connect()
    print(f"Connected to 127.0.0.1:{client.port}. Local settings: {dest}")


if __name__ == "__main__":
    pair()

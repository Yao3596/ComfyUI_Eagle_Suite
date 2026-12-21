"""Set YQC_TEST_ROOT to a trusted Print Ruler checkout to exercise its real v1 API."""
from contextlib import closing
from http.client import HTTPConnection
import importlib
from io import BytesIO
import json
import os
from pathlib import Path
import secrets
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from types import ModuleType
from zipfile import ZipFile

from PIL import Image
import pytest


@pytest.fixture
def service(monkeypatch):
    if not os.getenv("YQC_TEST_ROOT"):
        pytest.skip("Set YQC_TEST_ROOT to run the real Workbench v1 integration tests")

    # Load the two packages without running either CLI or ComfyUI's startup code.
    monkeypatch.setattr(sys, "dont_write_bytecode", True)
    for name, directory in (
        ("_print_ruler_v1", Path(os.environ["YQC_TEST_ROOT"]).resolve() / "comfy"),
        ("_eagle_v1", Path(__file__).resolve().parents[1] / "eagle_suite"),
    ):
        package = ModuleType(name)
        package.__path__ = [str(directory)]
        monkeypatch.setitem(sys.modules, name, package)
    platform = importlib.import_module("_print_ruler_v1.workbench")
    channels = importlib.import_module("_eagle_v1.packaging_channels")

    # Delete the test credentials immediately, including on a failed assertion.
    with TemporaryDirectory() as temp:
        root = Path(temp)
        monkeypatch.delenv("YQC_WORKBENCH_KEY", raising=False)
        monkeypatch.delenv("YQC_WORKBENCH_PORT", raising=False)
        monkeypatch.setenv("EAGLE_PACKAGING_HOME", str(root / "eagle"))
        monkeypatch.setenv("YQC_PROJECT_DIR", str(root / "projects"))
        monkeypatch.setenv("LOCALAPPDATA", str(root / "appdata"))
        monkeypatch.setenv("HOME", str(root))
        key_file = platform.default_key_file()
        assert key_file.is_relative_to(root)
        with platform.Workbench(port=0, key_file=key_file) as server:
            thread = Thread(target=server.serve_forever, args=(0.05,), daemon=True)
            thread.start()
            try:
                yield server, channels
            finally:
                server.shutdown()
                thread.join()


def post(server, path, token, body, mime, status):
    # Match src/workbench.js for a file-origin page. Never put a key in a URL.
    headers = {"Origin": "null", "Authorization": "Bearer " + token, "Content-Type": mime}
    with closing(HTTPConnection("127.0.0.1", server.server_port, timeout=5)) as conn:
        conn.request("POST", "/v1/" + path, body, headers)
        with conn.getresponse() as response:
            assert response.status == status
            assert response.getheader("Access-Control-Allow-Origin") == "null"
            return json.loads(response.read())


def rotate(server, token, latest=None):
    key = secrets.token_urlsafe(32)
    body = json.dumps({"key": key}).encode()
    health = post(server, "key", token, body, "application/json", 200)
    assert health == {"schema": "yqc.workbench.v1", "ok": True, "latest": latest}
    return key


def publish(server, key, *, stage):
    scene = {"schema": "yqc.scene.v1", "units": "mm", "width": 2, "height": 1,
             "camera": {"focalLength": 50 if stage else 35}}
    pixels = {
        "product": [(255, 0, 0, 128), (0, 0, 255, 0)],
        "mask": [(255, 255, 255), (0, 0, 0)],
        "depth": [(64, 64, 64), (0, 0, 0)],
        "clay": [(128, 128, 128), (255, 255, 255)],
    }
    if stage:
        pixels["stage"] = [(0, 255, 0), (0, 0, 0)]
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("scene.json", json.dumps(scene))
        for role, colors in pixels.items():
            image = Image.new("RGBA" if role == "product" else "RGB", (2, 1))
            image.putdata(colors)
            with archive.open(role + ".png", "w") as stream:
                image.save(stream, "PNG")
    manifest = post(server, "shots", key, data.getvalue(), "application/zip", 201)
    assert manifest["schema"] == "yqc.shot.v1"
    assert ("stage" in manifest["files"]) is stage
    return manifest["id"]


def test_pair_publish_rotate_and_pin(service):
    server, channels = service
    api = channels.api
    node = channels.EaglePackagingWorkbench()
    split = channels.EaglePackagingChannels()
    port = server.server_port
    code = server.pairing_code
    with pytest.raises(api.WorkbenchError, match="密钥"):
        api.test_connection({"port": port, "key": code, "save": True})
    assert not (api.home() / "config.json").exists()
    key = rotate(server, code)
    replay = json.dumps({"key": secrets.token_urlsafe(32)}).encode()
    post(server, "key", code, replay, "application/json", 401)
    saved = api.test_connection({"port": port, "key": key, "save": True})
    assert saved["saved"] and saved["latest"] is None
    client = api.Client()
    with pytest.raises(api.MissingShot):
        client.fetch_manifest()

    staged = publish(server, key, stage=True)
    assert node.IS_CHANGED() == client.health() == staged
    out = split.execute(*node.read())["result"]
    assert out[9] == staged and out[7] is True and out[17] == 50
    assert out[6][0, 0, 0].tolist() == [0, 1, 0]
    assert out[1].tolist() == [[[1, 0]]] and out[2].tolist() == [[[0, 1]]]
    assert out[3][0, 0].tolist() == pytest.approx([128 / 255, 0])
    assert out[10][0, 0, 0].tolist() == pytest.approx([1, 127 / 255, 127 / 255])
    assert out[4][0, 0, 0].tolist() == pytest.approx([64 / 255] * 3)
    assert out[5][0, 0, 0].tolist() == pytest.approx([128 / 255] * 3)

    plain = publish(server, key, stage=False)
    assert plain != staged and node.IS_CHANGED() == plain
    with pytest.raises(api.MissingShot):
        api.pin(staged, channels.decode)
    assert api.cached(staged) is None
    assert api.pin(plain, channels.decode)["id"] == plain
    renewed = rotate(server, key, latest=plain)
    with pytest.raises(api.WorkbenchError, match="密钥"):
        client.health()
    updated = api.test_connection({"port": port, "key": renewed, "save": True})
    assert updated["latest"] == plain
    replacement = publish(server, renewed, stage=True)
    assert node.IS_CHANGED() == replacement
    with pytest.raises(api.MissingShot):
        api.Client().fetch_manifest(plain)
    cached = split.execute(*node.read(plain))["result"]
    assert cached[9] == plain and cached[7] is False and cached[17] == 35
    assert cached[6].equal(cached[10])
    assert cached[6][0, 0, 1].tolist() == [1, 1, 1]


def test_automatic_platform_key_follows_rotation(service, monkeypatch):
    server, channels = service
    api = channels.api
    # Exercise default-port discovery without opening or contacting the user's port.
    monkeypatch.setattr(api, "_DEFAULT_PORT", server.server_port)
    key = rotate(server, server.pairing_code)
    assert api.connection_settings()["source"] == "platform"
    assert api.Client().health() is None
    renewed = rotate(server, key)
    target = publish(server, renewed, stage=False)
    assert api.Client().health() == target
    assert channels.EaglePackagingWorkbench().read()[0][9] == target
    assert not (api.home() / "config.json").exists()

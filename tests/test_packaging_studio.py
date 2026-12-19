"""Offline v1 protocol, cache isolation and image conventions."""
import asyncio
import importlib
import io
import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace

from aiohttp import web
from PIL import Image
import pytest
import torch

pkg = ModuleType("_packaging_test")
pkg.__path__ = [str(Path(__file__).resolve().parents[1] / "eagle_suite")]
sys.modules[pkg.__name__] = pkg
studio = importlib.import_module(pkg.__name__ + ".packaging_studio")
api = studio.api
node = studio.EaglePackagingStudio()
FIRST, SECOND = "a" * 32, "b" * 32


def png(mode, pixels):
    image = Image.new(mode, (2, 1))
    image.putdata(pixels)
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def info(target):
    return dict(schema="yqc.shot.v1", id=target, width=2, height=1,
                files={k: v for k, v in api.FILES.items() if k != "stage"})


def file_data(target, role):
    if role == "scene":
        return json.dumps(dict(schema="yqc.scene.v1", units="mm", camera={"id": target},
                               width=2, height=1), indent=2).encode()
    if role == "product":
        return png("RGBA", [(255, 0, 0, 128), (7, 8, 9, 0)])
    if role == "mask":
        return png("RGB", [(255, 4, 4), (0, 255, 255)])
    if role == "depth":
        return png("RGB", [(17, 0, 0), (0, 0, 255)])
    return png("L", [255, 0])


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("EAGLE_PACKAGING_HOME", str(tmp_path))
    monkeypatch.setenv("YQC_WORKBENCH_KEY", "A" * 32)
    monkeypatch.setenv("YQC_WORKBENCH_PORT", "47827")


def test_pin_offline_and_alpha(monkeypatch):
    monkeypatch.setattr(api.Client, "fetch_manifest", lambda self, target: info(target))
    monkeypatch.setattr(api.Client, "file", lambda self, meta, role: file_data(meta["id"], role))
    api.pin(FIRST, studio.decode)
    monkeypatch.delenv("YQC_WORKBENCH_KEY")
    bg = torch.zeros(2, 8, 5, 3)
    bg[0, :, :, 2] = 1
    rgb, mask, inverse, alpha, depth, clay, stage, present, scene, target, merged = node.read(FIRST, bg)
    assert rgb.dtype == mask.dtype == torch.float32
    assert rgb.shape == clay.shape == depth.shape == stage.shape == (1, 1, 2, 3)
    assert mask.tolist() == [[[1, 0]]] and inverse.tolist() == [[[0, 1]]]
    assert alpha[0, 0, 0].item() == pytest.approx(128 / 255)
    assert depth[0, 0, 0].tolist() == pytest.approx([17 / 255] * 3)
    assert depth[0, 0, 1].sum() == 0
    assert not present and stage[0, 0, 1].tolist() == [1, 1, 1]
    assert scene.encode() == file_data(FIRST, "scene")
    assert target == node.IS_CHANGED(FIRST) == FIRST
    assert merged.shape == (2, 1, 2, 3)
    assert merged[0, 0, 0].tolist() == pytest.approx([128 / 255, 0, 127 / 255])
    assert merged[1, 0, 1].sum() == 0


def test_latest_retry_discards_old_files_and_stale_fixed_fails(monkeypatch):
    history = []

    def fetch(self, target):
        history.append(target)
        return info(target or (FIRST if len(history) == 1 else SECOND))

    def read(self, meta, role):
        if role == "depth" and meta["id"] == FIRST:
            raise api.MissingShot("replaced")
        return file_data(meta["id"], role)

    monkeypatch.setattr(api.Client, "fetch_manifest", fetch)
    monkeypatch.setattr(api.Client, "file", read)
    out = node.read()
    assert json.loads(out[8])["camera"]["id"] == out[9] == SECOND
    assert history == ["", ""]
    with pytest.raises(api.MissingShot):
        api.pin(FIRST, studio.decode)
    assert history == ["", "", FIRST] and not api.cached(FIRST)


def test_empty_service_retries_only_once(monkeypatch):
    attempts = []

    def empty(self, target):
        attempts.append(target)
        raise api.MissingShot("empty")

    monkeypatch.setattr(api.Client, "fetch_manifest", empty)
    with pytest.raises(api.MissingShot):
        node.read()
    assert attempts == ["", ""]


@pytest.mark.parametrize("bad", ["../model", "B" * 32, "a" * 33, "0" * 31, "/shots/latest"])
def test_invalid_identifier(bad):
    with pytest.raises(api.WorkbenchError):
        node.read(bad)


def test_dimensions_roles_key_and_png(monkeypatch):
    for meta in (dict(info(FIRST), width=8193), dict(info(FIRST), height=False),
                 dict(info(FIRST), files=dict(info(FIRST)["files"], depth="../depth.png"))):
        with pytest.raises(api.WorkbenchError):
            api.manifest(json.dumps(meta).encode())
    with pytest.raises(api.WorkbenchError):
        api.manifest(json.dumps(info(FIRST)).encode(), SECOND)
    with pytest.raises(api.WorkbenchError):
        studio.decode(info(FIRST), "product", file_data(FIRST, "mask"))
    with pytest.raises(api.WorkbenchError):
        studio.decode(dict(info(FIRST), width=1), "clay", file_data(FIRST, "clay"))
    monkeypatch.setenv("YQC_WORKBENCH_KEY", "too-short")
    with pytest.raises(api.WorkbenchError, match="24"):
        api.Client()


@pytest.mark.parametrize("remote,host,headers", [
    ("192.168.1.5", "localhost", {}),
    ("127.0.0.1", "example.org", {}),
    ("127.0.0.1", "127.0.0.1:8188", {"Origin": "http://localhost:8188", "X-Eagle-Packaging": "1"}),
    ("127.0.0.1", "127.0.0.1:8188", {}),
])
def test_untrusted_connect_rejected(remote, host, headers):
    request = SimpleNamespace(remote=remote, host=host, scheme="http", headers=headers)
    with pytest.raises(web.HTTPForbidden):
        asyncio.run(studio.connect(request))

"""Offline v1 protocol, cache isolation and image conventions."""
import asyncio
import importlib
import io
import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image
import pytest
import torch

pkg = ModuleType("_packaging_test")
pkg.__path__ = [str(Path(__file__).resolve().parents[1] / "eagle_suite")]
sys.modules[pkg.__name__] = pkg
studio = importlib.import_module(pkg.__name__ + ".packaging_studio")
api = studio.api
storage = studio.storage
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
    monkeypatch.setenv("YQC_PROJECT_DIR", str(tmp_path / "library"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "AppData"))
    monkeypatch.setenv("YQC_WORKBENCH_KEY", "A" * 32)
    monkeypatch.setenv("YQC_WORKBENCH_PORT", "47827")


def test_store_retries_transient_windows_lock_without_refetch(monkeypatch):
    rename = Path.rename
    attempts, fetched = [], []

    def locked_once(folder, target):
        attempts.append(target)
        if len(attempts) == 1:
            error = PermissionError("temporary sharing violation")
            error.winerror = 5
            raise error
        return rename(folder, target)

    def fetch(role):
        fetched.append(role)
        return file_data(FIRST, role)

    monkeypatch.setattr(Path, "rename", locked_once)
    api.store(info(FIRST), fetch, studio.decode)
    assert len(attempts) == 2 and api.cached(FIRST)
    assert fetched == list(info(FIRST)["files"])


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


def local_zip(*, stage=True, compression=ZIP_STORED, change=None):
    stream = io.BytesIO()
    files = {name: file_data(FIRST, role)
             for role, name in api.FILES.items() if stage or role != "stage"}
    if change:
        change(files)
    with ZipFile(stream, "w", compression=compression) as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return stream


@pytest.mark.parametrize("stage,compression", [(True, ZIP_STORED), (False, ZIP_DEFLATED)])
def test_local_shots_are_independent_offline_and_immutable(monkeypatch, stage, compression):
    monkeypatch.setattr(api, "Client", lambda: pytest.fail("Unexpected platform connection"))
    first, second = (storage.import_shot(local_zip(stage=stage, compression=compression), studio.decode)
                     for _ in range(2))
    assert first["id"] != second["id"]
    for meta in (first, second):
        assert api.cached(meta["id"]) == meta
        assert api.pin(meta["id"], studio.decode) == meta
        result = node.read(meta["id"])
        assert len(result) == len(node.RETURN_NAMES) == 11
        assert result[7] is stage
        assert result[9] == meta["id"]
        assert result[8].encode() == file_data(FIRST, "scene")
    storage.save_project(first["id"], b'{"objects":[]}')
    storage.save_project(first["id"], b'{"objects":[{}]}')
    with pytest.raises(api.WorkbenchError):
        storage.save_project(first["id"], b'{"x":NaN}')
    assert storage.read_project(first["id"]) == b'{"objects":[{}]}'
    with pytest.raises(api.MissingShot):
        storage.read_project(second["id"])
    with pytest.raises(api.MissingShot):
        storage.save_project(FIRST, b'{}')
    with pytest.raises(api.WorkbenchError):
        storage.read_project("../outside")


@pytest.mark.parametrize("change", [
    lambda files: files.update({"../outside.png": files.pop("depth.png")}),
    lambda files: files.pop("clay.png"),
    lambda files: files.update({"product.png": files["mask.png"]}),
    lambda files: files.update({"clay.png": b"broken"}),
    lambda files: files.update({"scene.json": b"{}"}),
    lambda files: files.update({"scene.json": files["scene.json"].replace(b'"width": 2', b'"width": 3')}),
])
def test_invalid_zip_never_leaves_partial_cache(change, tmp_path):
    with pytest.raises(api.WorkbenchError):
        storage.import_shot(local_zip(change=change), studio.decode)
    assert not list((tmp_path / "shots").glob("*"))
    assert not (tmp_path / "outside.png").exists()


def test_local_validation_does_not_copy_images_and_rejects_crc_errors(tmp_path, monkeypatch):
    archive = local_zip()
    damaged = bytearray(archive.getvalue())
    offset = damaged.index(file_data(FIRST, "depth"))
    damaged[offset + 25] ^= 1
    with pytest.raises(api.WorkbenchError):
        storage.import_shot(io.BytesIO(damaged), studio._validate)
    assert not list((tmp_path / "shots").glob("*"))
    monkeypatch.setattr(Image.Image, "copy", lambda self: pytest.fail("unnecessary pixel copy"))
    assert storage.import_shot(archive, studio._validate)["height"] == 1


@pytest.mark.parametrize("size,encoding", [(storage.MAX_ZIP + 1, "identity"), (0, "identity"), (10, "gzip")])
def test_reject_oversized_or_encoded_upload_before_reading(size, encoding):
    request = SimpleNamespace(content_type="application/zip", content_length=size,
                              headers={"Content-Encoding": encoding})
    with pytest.raises(api.WorkbenchError):
        asyncio.run(studio._upload(request, None, "application/zip", storage.MAX_ZIP))


def test_readonly_library_excludes_other_files_and_changed_entries(tmp_path, monkeypatch):
    root = tmp_path / "library"
    assert storage.library() == []
    nested = root / "工程"
    nested.mkdir(parents=True)
    item = nested / "茶盒.YQC"
    item.write_bytes(b"design")
    (root / "100.yqcs").write_bytes(b"scene")
    (root / "sample.zip").write_bytes(b"zip")
    (root / "large.yqc").write_bytes(b"oversize")
    (root / "empty.yqc").touch()
    monkeypatch.setattr(storage, "MAX_PROJECT", 6)
    files = storage.library()
    assert [f["name"] for f in files] == ["100.yqcs", "工程/茶盒.YQC"]
    assert storage.read_library(files[1]["id"]) == b"design"
    item.write_bytes(b"new")
    for target in ("../sample.zip", str(item), files[1]["id"]):
        with pytest.raises(api.MissingShot):
            storage.read_library(target)


def test_library_skips_links_and_reparse_points(tmp_path):
    root = tmp_path / "library"
    root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    project = outside / "private.yqc"
    project.write_bytes(b"outside")
    (root / "link.yqc").hardlink_to(project)
    assert not storage.library()
    try:
        (root / "symlink.yqc").symlink_to(project)
        (root / "directory").symlink_to(outside, target_is_directory=True)
    except OSError:
        # Non-admin Windows accounts cannot always create symbolic links.
        link = SimpleNamespace(st_file_attributes=storage.stat.FILE_ATTRIBUTE_REPARSE_POINT)
        assert not storage._ordinary(link) and not storage._ordinary(link, True)
    assert not storage.library()


def test_platform_credentials_fall_back_only_for_auth_rejection(tmp_path, monkeypatch):
    keys = ["P" * 32, "C" * 32]
    (tmp_path / "config.json").write_text(json.dumps({"key":keys[1]}), encoding="utf-8")
    monkeypatch.setattr(api, "platform_key", lambda: keys[0])
    assert api.config()[1] == "A" * 32  # explicit environment takes precedence
    monkeypatch.delenv("YQC_WORKBENCH_KEY")
    assert api.config()[1] == keys[0]
    seen = []

    def read(self, path, limit, key):
        seen.append(key)
        if key == keys[1]:
            return b'{"schema":"yqc.workbench.v1","ok":true,"latest":null}'

    monkeypatch.setattr(api.Client, "_read", read)
    client = api.Client()
    assert client.health() is None
    assert client.health() is None
    assert seen == keys + [keys[1]]
    monkeypatch.setenv("YQC_WORKBENCH_PORT", "50000")
    with pytest.raises(api.WorkbenchError):
        api.config()  # A port override cannot rebind either saved credential.


def test_settings_http_local_probe_and_atomic_save(tmp_path, monkeypatch):
    monkeypatch.delenv("YQC_WORKBENCH_KEY")
    monkeypatch.delenv("YQC_WORKBENCH_PORT")
    monkeypatch.setattr(api, "platform_key", lambda: None)
    key = "DemoKey_1234-" * 3
    old = {"root": str(tmp_path / "p9"), "other": {"preserved": True}}
    config = tmp_path / "config.json"
    original = json.dumps(old).encode()
    config.write_bytes(original)

    async def health(request):
        if request.headers.get("Authorization") != "Bearer " + key:
            raise web.HTTPUnauthorized()
        return web.json_response({"schema":"yqc.workbench.v1", "ok":True, "latest":FIRST})

    async def run():
        path = "/eagle_packaging/settings"
        token = {"X-Eagle-Packaging": "1"}
        workbench = web.Application()
        workbench.router.add_get("/v1/health", health)
        service = web.Application()
        service.router.add_get(path, studio.get_settings)
        service.router.add_post(path, studio.post_settings)
        async with TestServer(workbench, host="127.0.0.1") as upstream, \
                TestClient(TestServer(service, host="127.0.0.1")) as client:
            assert (await client.get(path)).status == 403
            assert (await client.post(path, json={})).status == 403
            assert (await client.post(path, headers={**token, "Origin":"http://invalid.local"},
                                      json={})).status == 403
            blank = await client.get(path, headers=token)
            assert await blank.json() == {"port":47827, "hasKey":False, "source":"none", "locked":False}
            assert blank.headers["Cache-Control"] == "no-store"
            assert (await client.post(path, headers=token, data=b"{}")).status == 400
            assert (await client.post(path, headers=token, json={"key":"X"*2048})).status == 400
            proposal = {"port":upstream.port, "key":key, "save":False}
            result = {"port":upstream.port, "hasKey":True, "source":"saved", "locked":False}
            trial = await client.post(path, headers=token, json=proposal)
            assert await trial.json() == {**result, "latest":FIRST, "saved":False}
            assert config.read_bytes() == original
            invalid = {**proposal, "save":True, "key":"Z"*32}
            rejected = await client.post(path, headers=token, json=invalid)
            assert rejected.status == 400 and invalid["key"] not in await rejected.text()
            assert config.read_bytes() == original
            saved = await client.post(path, headers=token, json={**proposal, "save":True})
            assert await saved.json() == {**result, "latest":FIRST, "saved":True}
            assert await (await client.get(path, headers=token)).json() == result
            assert api.config() == (upstream.port, key, old["root"])
            assert json.loads(config.read_bytes())["other"] == old["other"]
            if api.os.name == "nt":
                assert key.encode() not in config.read_bytes()
                assert "key_dpapi" in json.loads(config.read_bytes())
            else:
                assert not config.stat().st_mode & 0o077
            retry = await client.post(path, headers=token, json={**proposal, "key":""})
            assert await retry.json() == {**result, "latest":FIRST, "saved":False}
            assert await asyncio.to_thread(api.Client().health) == FIRST

    asyncio.run(run())


def test_settings_lock_and_blank_key_port_binding(tmp_path, monkeypatch):
    probes = []
    monkeypatch.setattr(api, "platform_key", lambda: "P"*32)
    monkeypatch.setattr(api.Client, "health", lambda self: probes.append((self.port, self._key)))
    origin = {"port":47827, "key":"", "save":False}
    assert api.connection_settings() == {"port":47827, "hasKey":True, "source":"environment", "locked":True}
    assert api.test_connection(origin)["latest"] is None
    assert probes == [(47827, "A"*32)]
    for patch in ({"port":50001}, {"key":"K"*32}, {"save":True}):
        with pytest.raises(api.WorkbenchError, match="启动环境"):
            api.test_connection({**origin, **patch})
    monkeypatch.delenv("YQC_WORKBENCH_KEY")
    monkeypatch.delenv("YQC_WORKBENCH_PORT")
    assert api.test_connection({**origin, "save":True})["source"] == "platform"
    data = (tmp_path/"config.json").read_bytes()
    assert b"P"*32 not in data and "key_dpapi" not in json.loads(data)
    assert probes[-1] == (47827, "P"*32)
    with pytest.raises(api.WorkbenchError, match="端口"):
        api.test_connection({**origin, "port":50001, "save":True})
    assert len(probes) == 2 and data == (tmp_path/"config.json").read_bytes()


def test_manual_key_persists_on_default_port_and_failed_update_leaves_it_intact(tmp_path, monkeypatch):
    monkeypatch.delenv("YQC_WORKBENCH_KEY")
    monkeypatch.delenv("YQC_WORKBENCH_PORT")
    monkeypatch.setattr(api, "platform_key", lambda: "P"*32)
    monkeypatch.setattr(api.Client, "health", lambda self: None)
    payload = {"port":47827, "key":"M"*32, "save":True}
    api.test_connection(payload)
    assert api.connection_settings()["source"] == "saved"
    assert api.config()[1] == payload["key"]
    file = tmp_path / "config.json"
    before = file.read_bytes()
    monkeypatch.setattr(Path, "replace", lambda *args: (_ for _ in ()).throw(OSError()))
    with pytest.raises(OSError):
        api.test_connection({**payload, "key":"Z"*32})
    assert file.read_bytes() == before
    file.write_bytes(b"{invalid")
    with pytest.raises(api.WorkbenchError):
        api.test_connection(payload)
    assert file.read_bytes() == b"{invalid"


@pytest.mark.parametrize("patch", [
    {"port":1023}, {"port":65536}, {"port":"47827"}, {"port":True}, {"key":42},
    {"key":"short"}, {"key":"123456789012345678901234\nbad"}, {"save":"false"},
    {"host":"127.0.0.2"}, {"root":"arbitrary"},
])
def test_settings_reject_invalid_proposal_before_probe(patch, tmp_path, monkeypatch):
    monkeypatch.delenv("YQC_WORKBENCH_KEY")
    monkeypatch.delenv("YQC_WORKBENCH_PORT")
    monkeypatch.setattr(api.Client, "health", lambda self: pytest.fail("Unexpected connection"))
    with pytest.raises(api.WorkbenchError):
        api.test_connection({"port":47827, "key":"M"*32, "save":True, **patch})
    assert not (tmp_path / "config.json").exists()


def test_local_http_roundtrip_preserves_remote_latest_and_existing_ports(tmp_path, monkeypatch):
    monkeypatch.setenv("YQC_ROOT", str(tmp_path))
    (tmp_path / "releases").mkdir()
    page = tmp_path / "releases" / "P9.html"
    page.write_bytes(b'<div id="packApp">PackProject</div>')
    (tmp_path / "library").mkdir()
    (tmp_path / "library" / "example.yqcs").write_bytes(b"scene")
    monkeypatch.setattr(api.Client, "health", lambda self: FIRST)
    monkeypatch.setattr(api.Client, "fetch_manifest", lambda self, target="": info(target or FIRST))
    monkeypatch.setattr(api.Client, "file", lambda self, meta, role: file_data(meta["id"], role))
    registry = importlib.import_module(pkg.__name__ + ".route_registry")

    async def run():
        app = web.Application()
        for method, path, handler in registry._route_handlers:
            if path.startswith("/eagle_packaging/"):
                app.router.add_route(method, path, handler)
        root = "/eagle_packaging"
        token = {"X-Eagle-Packaging": "1"}
        async with TestClient(TestServer(app, host="127.0.0.1")) as client:
            for path in ("/library", "/library/invalid", "/designer"):
                assert (await client.get(root+path)).status == 403
            html = await client.get(root + "/designer", headers=token)
            assert html.content_type == "text/plain" and html.headers["X-Content-Type-Options"] == "nosniff"
            assert await html.read() == page.read_bytes()
            page.write_bytes(b"<html>different application</html>")
            assert (await client.get(root + "/designer", headers=token)).status == 404
            assert (await client.get(root+"/values")).status == 403
            assert (await client.post(root+"/project?id="+FIRST)).status == 403
            assert (await client.post(root+"/local")).status == 403
            listed = await (await client.get(root+"/library", headers=token)).json()
            entry = listed["items"][0]["id"]
            assert await (await client.get(root+"/library/"+entry, headers=token)).read() == b"scene"
            response = await client.post(root+"/connect", headers=token)
            assert (await response.json())["shot"]["id"] == FIRST
            pinned = await client.post(root+"/pin/"+FIRST, headers=token)
            assert (await pinned.json())["shot"] == info(FIRST)
            zip_headers = {**token, "Content-Type":"application/zip"}
            broken = await client.post(root+"/local", headers=zip_headers, data=b"broken")
            assert broken.status == 400
            result = await client.post(root+"/local", headers=zip_headers, data=local_zip().getvalue())
            assert result.status == 200
            shot = (await result.json())["shot"]
            target = shot["id"]
            assert (await (await client.get(root+"/status?id="+target)).json())["shot"] == shot
            assert (await (await client.get(root+"/status")).json())["shot"]["id"] == FIRST
            assert node.read()[9] == FIRST
            brief = await client.get(root+"/values?id="+target, headers=token)
            assert (await brief.json())["9"] == target
            assert (await client.get(root+"/file?id="+target+"&role=product")).status == 200
            for role in shot["files"]:
                data = await client.get(f"{root}/file/{target}/{role}")
                assert data.status == 200 and await data.read() == file_data(FIRST, role)
            assert (await client.get(f"{root}/file/{target}/unexpected")).status == 404
            assert (await client.get(f"{root}/preview/{target}/product")).content_type == "image/png"
            path = root+"/project/"+target
            assert (await client.get(path)).status == 404
            project = {"schema":"eagle.packaging.v1", "title":"茶盒", "objects":[]}
            saved = await client.post(path, headers=token, json=project)
            assert await saved.json() == {"ok":True}
            assert await (await client.get(path)).json() == project
            assert (await client.post(root+"/project/"+SECOND, headers=token, json=project)).status == 404
            assert (await client.get(root+"/editor")).status == 404
            assert (await client.post(root+"/publish", headers=token)).status == 404

    asyncio.run(run())

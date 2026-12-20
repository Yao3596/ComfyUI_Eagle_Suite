"""Opt-in test with an embedded workbench, Eagle routes and a small ComfyUI host.

Set YQC_TEST_ROOT to the extracted platform root. The sample uses an isolated,
ephemeral workbench, so it never touches a running user's published shot.
"""

import asyncio
import importlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
from types import ModuleType
from zipfile import ZipFile

import pytest
from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer
from PIL import Image


browser_api = pytest.importorskip("playwright.async_api")
ROOT = Path(__file__).resolve().parents[1]
EXTENSION = "/extensions/ComfyUI_Eagle_Suite/"
HARNESS = f"""<!doctype html><meta charset="utf-8">
<main style="width:1240px;height:880px"></main>
<script type="module">
import "{EXTENSION}js/packaging_studio.js";
window.mountNode();
</script>
"""
COMFY_APP = """
class PackagingNode {
    constructor() {
        this.id = 1;
        this.type = definition.name;
        this.size = [1240, 880];
        this.graph = {beforeChange() {}, afterChange() {}};
        this.inputs = [{name: 'background', link: null}];
        this.outputs = definition.output_name.map((name, i) => ({name, type: definition.output[i], links: []}));
        this.widgets = [{name: 'shot_id', type: 'text', value: '', options: {}}];
    }
    addDOMWidget(name, type, element, options) {
        document.querySelector('main').append(element);
        const widget = {name, type, element, options};
        this.widgets.push(widget);
        return widget;
    }
    setSize(size) {this.size = size;}
    setDirtyCanvas() {}
}
const extensions = [];
export const app = {registerExtension(extension) {extensions.push(extension);}};
window.mountNode = async () => {
    for (const ext of extensions) {
        await ext.beforeRegisterNodeDef?.(PackagingNode, definition);
        await ext.setup?.();
    }
    const node = window.packNode = new PackagingNode();
    node.onNodeCreated?.();
    // ComfyUI restores serialized widgets before calling onConfigure.
    const field = node.widgets.find(w => w.name === 'shot_id');
    field.value = window.initialShot || '';
    window.shot = () => field.value;
    node.onConfigure?.({widgets_values: [field.value]});
};
"""
COMFY_API = """
export const api = {
    apiURL: path => '/api' + path,
    fetchApi: (path, options) => fetch('/api' + path, options)
};
"""


@pytest.fixture
def packaging(tmp_path, monkeypatch):
    if not os.getenv("YQC_TEST_ROOT"):
        pytest.skip("Set YQC_TEST_ROOT to run the P9 integration test")
    platform = Path(os.environ["YQC_TEST_ROOT"]).resolve()
    monkeypatch.setenv("EAGLE_PACKAGING_HOME", str(tmp_path / "packaging"))
    monkeypatch.setenv("YQC_WORKBENCH_KEY", secrets.token_urlsafe(32))
    # Import the workbench without invoking its CLI, which would print the key.
    script = """
import sys
sys.path.insert(0, sys.argv[1])
from workbench import Workbench
with Workbench(0) as server:
    print(server.server_port, flush=True)
    server.serve_forever()
"""
    with subprocess.Popen(
        [sys.executable, "-B", "-c", script, str(platform / "comfy")],
        cwd=tmp_path, stdout=subprocess.PIPE, text=True,
    ) as process:
        try:
            port = int(process.stdout.readline())
            monkeypatch.setenv("YQC_WORKBENCH_PORT", str(port))
            # Import just this node and its routes, without starting ComfyUI.
            package = ModuleType("_eagle_packaging_browser")
            package.__path__ = [str(ROOT / "eagle_suite")]
            monkeypatch.setitem(sys.modules, package.__name__, package)
            module = importlib.import_module(f"{package.__name__}.packaging_studio")
            routes = importlib.import_module(f"{package.__name__}.route_registry")
            yield module.EaglePackagingStudio(), routes._route_handlers, port
        finally:
            process.terminate()


def make_app(node, routes):
    app = web.Application(client_max_size=322 * 1024 * 1024)
    definition = {"name": "EaglePackagingStudio", "output_name": node.RETURN_NAMES, "output": node.RETURN_TYPES}

    def serve(path, text, mime="text/javascript"):
        async def handler(request):
            return web.Response(text=text, content_type=mime)

        app.router.add_get(path, handler)

    serve("/", HARNESS, "text/html")
    serve("/scripts/app.js", "const definition = " + json.dumps(definition) + ";\n" + COMFY_APP)
    serve("/scripts/api.js", COMFY_API)
    app.router.add_static(EXTENSION, ROOT / "web")
    for method, path, handler in routes:
        if path.startswith("/eagle_packaging/"):
            app.router.add_route(method, "/api" + path, handler)
    return app


async def exercise(node, routes, port):
    async with browser_api.async_playwright() as runtime:
        candidates = [
            Path(runtime.chromium.executable_path),
            Path("C:/Program Files/Google/Chrome/Application/chrome.exe"),
            Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"),
        ]
        executable = next((p for p in candidates if p.is_file()), None)
        if not executable:
            pytest.skip("Chromium is required for the P9 browser test")
        browser = await runtime.chromium.launch(
            executable_path=str(executable), headless=True,
            args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        )
        async with TestServer(make_app(node, routes), host="127.0.0.1") as server:
            page = await browser.new_page(viewport={"width": 1520, "height": 940})
            page.set_default_timeout(45000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            calls = []
            page.on("response", lambda response: calls.append(
                (response.request.method, response.url, response.status)
            ))
            await page.goto(str(server.make_url("/")))
            card = page.locator(".eagle-pack-node-root")
            editor = card.frame_locator("iframe")
            apply = editor.locator("header [data-act=publish]")
            width = editor.locator("input[data-field=w]")
            base = str(server.make_url("/api/eagle_packaging/"))

            async def check_workbench_unchanged():
                headers = {"Authorization": "Bearer " + os.environ["YQC_WORKBENCH_KEY"]}
                async with ClientSession(headers=headers) as client:
                    async with client.get(f"http://127.0.0.1:{port}/v1/health", allow_redirects=False) as response:
                        assert response.status == 200
                        assert (await response.json())["latest"] is None

            async def number(field, value):
                await field.fill(str(value))
                await field.press("Tab")
                await browser_api.expect(field).to_have_value(str(value))

            async def tab(name):
                await editor.locator(f"#tabs [data-tab={name}]").click()

            async def apply_shot(previous):
                await browser_api.expect(apply).to_contain_text("应用到节点")
                async with page.expect_response(base + "local", timeout=120000) as request:
                    await apply.click()
                response = await request.value
                assert response.request.method == "POST" and response.ok, await response.text()
                await page.wait_for_function("old => window.shot() && window.shot() !== old", arg=previous)
                shot_id = await page.evaluate("window.shot()")
                assert re.fullmatch("[0-9a-f]{32}", shot_id)
                assert ("POST", base + "project/" + shot_id, 200) in calls
                await check_workbench_unchanged()
                return shot_id

            await tab("cam")
            await number(editor.locator("[data-pixel=width]"), 864)
            await number(editor.locator("[data-pixel=height]"), 648)
            await number(editor.locator("input[type=number][data-field=focal]"), 55)
            await tab("object")
            await number(width, 85)
            await tab("motion")
            await number(editor.locator("[data-motion-field=frames]"), 4)
            await editor.locator("[data-motion=orbit]").click()
            await editor.locator("#motion-pass").select_option("product")
            first = await apply_shot("")

            await tab("object")
            await number(width, 110)
            await tab("cam")
            await number(editor.locator("input[type=number][data-field=focal]"), 60)
            second = await apply_shot(first)

            # Reload with the earlier shot ID. Its editable scene must come from
            # Eagle's local cache even though the second shot is newer.
            await page.add_init_script(f"window.initialShot = {json.dumps(first)}")
            async with page.expect_response(base + "project/" + first) as saved:
                await page.reload()
            restored = await saved.value
            assert restored.request.method == "GET" and restored.ok
            await browser_api.expect(width).to_have_value("85")
            assert await page.evaluate("window.shot()") == first
            assert await page.evaluate("window.packNode.outputs.length") == 11
            await tab("cam")
            for key, expected in (("width", "864"), ("height", "648")):
                await browser_api.expect(editor.locator(f"[data-pixel={key}]")).to_have_value(expected)
            await browser_api.expect(editor.locator("input[type=number][data-field=focal]")).to_have_value("55")

            # Exercise a real sandboxed download with the restored animation.
            await tab("motion")
            await browser_api.expect(editor.locator("[data-motion=orbit]")).to_have_attribute("aria-pressed", "true")
            async with page.expect_download(timeout=120000) as exported:
                await editor.locator("[data-motion=export]").click()
            download = await exported.value
            with ZipFile(await download.path()) as archive:
                assert archive.namelist() == [f"product_{i:04d}.png" for i in range(1, 5)]
                assert archive.testzip() is None
                assert len({entry.CRC for entry in archive.infolist()}) == 4
                for entry in archive.namelist():
                    with Image.open(BytesIO(archive.read(entry))) as image:
                        assert image.size == (864, 648) and image.mode == "RGBA"
                        assert image.getchannel("A").getextrema() == (0, 255)
            assert await page.evaluate("window.shot()") == first
            await tab("object")
            await editor.locator('#asset-tabs [data-lib="2"]').click()
            await browser_api.expect(editor.locator("#assets [data-shape]")).to_have_count(12)
            await editor.locator("#assets [data-shape=plane]").click()
            await browser_api.expect(editor.locator("input[data-field=h]")).to_be_disabled()
            await editor.locator("#assets [data-shape=cyl]").click()
            await number(editor.locator("input[data-field=h]"), 125)
            for mode in ("point", "edge", "face"):
                await editor.locator(f"[data-mode={mode}]").click()
                await browser_api.expect(editor.locator(f"[data-mode={mode}]")).to_have_class(re.compile(r"\bon\b"))
            assert not any(url == base + "publish" for _, url, _ in calls)
            assert not errors
            await browser.close()

    # Execute both snapshots after the browser and ComfyUI server have closed.
    old = node.read(shot_id=first)
    new = node.read(shot_id=second)
    for result, shot_id, focal, length in ((old, first, 55, 85), (new, second, 60, 110)):
        assert len(result) == 11
        assert result[9] == shot_id
        assert result[7] is True
        for index in (0, 4, 5, 6, 10):
            assert result[index].shape == (1, 648, 864, 3)
        for index in (1, 2, 3):
            assert result[index].shape == (1, 648, 864)
        assert result[2].equal(1 - result[1])
        scene = json.loads(result[8])
        assert scene["camera"]["focalLength"] == pytest.approx(focal)
        assert scene["products"][0]["design"]["length"] == pytest.approx(length)
        assert scene["files"]["stage"] == "stage.png"
    assert not old[0].equal(new[0])


def test_apply_packaging_camera_and_reuse_pinned_shot(packaging):
    asyncio.run(exercise(*packaging))

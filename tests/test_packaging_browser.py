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
export const app = {
    registerExtension(extension) {extensions.push(extension);},
    async graphToPrompt() {return window.shot();}
};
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
    node.outputs[0].links = [1];
    window.queueShot = async () => {
        field.beforeQueued?.();
        return app.graphToPrompt(node.graph);
    };
    window.previewGraph = () => app.graphToPrompt(node.graph);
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
    monkeypatch.setenv("YQC_ROOT", str(platform))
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
            module = importlib.import_module(f"{package.__name__}.packaging_channels")
            routes = importlib.import_module(f"{package.__name__}.route_registry")
            yield module.EaglePackagingWorkbench(), module.EaglePackagingChannels(), routes._route_handlers, port
        finally:
            process.terminate()


def make_app(node, routes):
    app = web.Application(client_max_size=322 * 1024 * 1024)
    definition = {"name": type(node).__name__, "output_name": node.RETURN_NAMES, "output": node.RETURN_TYPES}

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


async def exercise(node, channels, routes, port):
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

            async def adjust_panel(side, dx):
                panel = editor.locator(f"aside.{side}")
                rail = editor.locator(f"[data-splitter={side}]")
                grip = rail.get_by_role("separator")
                toggle = rail.locator(".split-toggle")
                await browser_api.expect(grip).to_be_visible()
                before = int(await grip.get_attribute("aria-valuenow"))
                rect = await grip.bounding_box()
                x, y = rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] / 4
                await page.mouse.move(x, y)
                await page.mouse.down()
                await page.mouse.move(x + dx, y, steps=5)
                await page.mouse.up()
                expected = str(before + abs(dx))
                await browser_api.expect(grip).to_have_attribute("aria-valuenow", expected)
                await browser_api.expect(panel).to_have_css("width", expected + "px")
                await toggle.click()
                await browser_api.expect(panel).to_be_hidden()
                await browser_api.expect(toggle).to_have_attribute("aria-expanded", "false")
                await toggle.click()
                await browser_api.expect(panel).to_be_visible()
                await browser_api.expect(panel).to_have_css("width", expected + "px")
                return expected

            async def test_locked_connection():
                # Environment credentials must stay on the server. This form
                # is in the host page, outside the sandboxed scene editor.
                async with page.expect_response(base + "settings") as opening:
                    await editor.locator("header [data-act=settings]").click()
                settings = await opening.value
                assert settings.ok and settings.request.method == "GET"
                assert os.environ["YQC_WORKBENCH_KEY"] not in await settings.text()
                dialog = page.locator(".eagle-pack-settings dialog")
                await browser_api.expect(dialog.locator("#port")).to_have_value(str(port))
                await browser_api.expect(dialog.locator("#key")).to_have_value("")
                for selector in ("#port", "#key", "#save"):
                    await browser_api.expect(dialog.locator(selector)).to_be_disabled()
                async with page.expect_response(base + "settings") as testing:
                    await dialog.locator("#test").click()
                response = await testing.value
                assert response.ok and response.request.method == "POST"
                assert response.request.post_data_json == {"port": port, "key": "", "save": False}
                assert os.environ["YQC_WORKBENCH_KEY"] not in await response.text()
                result = await response.json()
                assert result["locked"] and not result["saved"]
                await browser_api.expect(dialog.locator("#status")).to_contain_text("测试成功")
                await dialog.locator("#close").click()
                await browser_api.expect(dialog).to_be_hidden()
                await check_workbench_unchanged()

            async def apply_shot(previous):
                await browser_api.expect(apply).to_contain_text("应用到节点")
                async with page.expect_response(base + "local", timeout=120000) as request:
                    await apply.click()
                response = await request.value
                assert response.request.method == "POST" and response.ok, await response.text()
                await page.wait_for_function("old => window.shot() && window.shot() !== old", arg=previous)
                shot_id = await page.evaluate("window.shot()")
                assert re.fullmatch("[0-9a-f]{32}", shot_id)
                assert ("POST", base + "project?id=" + shot_id, 200) in calls
                await check_workbench_unchanged()
                return shot_id

            await test_locked_connection()
            left = await adjust_panel("left", 36)
            right = await adjust_panel("right", -48)
            await tab("cam")
            await number(editor.locator("[data-pixel=width]"), 864)
            await number(editor.locator("[data-pixel=height]"), 648)
            await number(editor.locator("input[type=number][data-field=focal]"), 55)
            await tab("object")
            await number(width, 85)
            await browser_api.expect(editor.locator("#strip canvas")).to_have_count(6)
            await editor.locator("#strip [data-pass=chroma]").click()
            await browser_api.expect(editor.locator("#keyHex")).to_have_value("#00FF00")
            await editor.locator('[data-key="#0000ff"]').click()
            await browser_api.expect(editor.locator("#keyHex")).to_have_value("#0000FF")
            await editor.locator("#keyHex").fill("invalid")
            await browser_api.expect(editor.locator("#confirmKey")).to_be_disabled()
            await editor.locator("#keyHex").fill("#1268FA")
            async with page.expect_download() as saved_key:
                await editor.locator("#saveKey").click()
            with Image.open(await (await saved_key.value).path()) as key_image:
                assert key_image.size == (864, 648)
                assert key_image.getpixel((0, 0))[:3] == (18, 104, 250)
            await editor.locator("#confirmKey").click()
            await tab("motion")
            await number(editor.locator("[data-motion-field=frames]"), 4)
            await editor.locator("[data-motion=orbit]").click()
            await editor.locator("#motion-pass").select_option("product")
            first = await apply_shot("")

            await tab("object")
            await number(width, 110)
            await tab("cam")
            await number(editor.locator("input[type=number][data-field=focal]"), 60)
            await number(editor.locator("input[type=number][data-field=yaw]"), 16.5)
            await number(editor.locator("input[type=number][data-field=pitch]"), 23.7)
            assert await page.evaluate("window.previewGraph()") == first
            # Queue directly, without manually applying. The new view must be
            # serialized before the host snapshots either the workflow or prompt.
            second = await page.evaluate("window.queueShot()")
            assert second != first and second == await page.evaluate("window.shot()")
            assert ("POST", base + "project?id=" + second, 200) in calls
            count = sum(url == base + "local" for _, url, _ in calls)
            assert await page.evaluate("window.queueShot()") == second
            assert count == sum(url == base + "local" for _, url, _ in calls)
            await check_workbench_unchanged()

            # Reload with the earlier shot ID. Its editable scene must come from
            # Eagle's local cache even though the second shot is newer.
            await page.add_init_script(f"window.initialShot = {json.dumps(first)}")
            async with page.expect_response(base + "project?id=" + first) as saved:
                await page.reload()
            restored = await saved.value
            assert restored.request.method == "GET" and restored.ok
            await browser_api.expect(width).to_have_value("85")
            await editor.locator("#strip [data-pass=chroma]").click()
            await browser_api.expect(editor.locator("#keyHex")).to_have_value("#1268FA")
            await editor.locator("#confirmKey").click()
            assert await page.evaluate("window.shot()") == first
            # Restoring an untouched project must keep its original pixels.
            assert await page.evaluate("window.queueShot()") == first
            assert await page.evaluate("window.packNode.outputs.map(o => o.type)") == ["EAGLE_PACKAGING"]
            await browser_api.expect(editor.locator("aside.left")).to_have_css("width", left + "px")
            await browser_api.expect(editor.locator("aside.right")).to_have_css("width", right + "px")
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
            await editor.locator("#motion-pass").select_option("chroma")
            async with page.expect_download(timeout=120000) as keyed:
                await editor.locator("[data-motion=export]").click()
            with ZipFile(await (await keyed.value).path()) as archive:
                assert archive.namelist() == [f"chroma_{i:04d}.png" for i in range(1, 5)]
                with Image.open(BytesIO(archive.read("chroma_0001.png"))) as image:
                    assert image.size == (864, 648)
                    assert image.getpixel((0, 0))[:3] == (18, 104, 250)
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
            # An unsuccessful capture must not submit the previous angle.
            async def reject_render(route):
                await route.fulfill(status=503, json={"error": "capture rejected"})

            await page.route(base + "local", reject_render)
            error = await page.evaluate("window.queueShot().then(() => '', e => e.message)")
            assert "capture rejected" in error
            assert await page.evaluate("window.shot()") == first
            await browser_api.expect(apply).to_have_class(re.compile(r"\bpending\b"))
            await page.unroute(base + "local", reject_render)

            # The design page runs as a separate sandbox. Sending the current
            # render pins pixels, while editable mode imports a real YQC file.
            await editor.locator("header [data-act=designer]").click()
            dialog = page.locator(".eagle-pack-designer dialog")
            designer = dialog.frame_locator("iframe")
            send = designer.locator("#eagleSendComfy")
            await browser_api.expect(send).to_be_visible()
            assert await send.evaluate("() => window.origin") == "null"
            await number(designer.locator("#d-l"), 115)
            await designer.locator("#pImageFrame").evaluate("input => input.checked = true")
            await send.click()
            await browser_api.expect(editor.locator("#originalImage")).to_be_visible(timeout=60000)
            original = await page.evaluate("window.shot()")
            assert original != first and await page.evaluate("window.queueShot()") == original
            await editor.locator("[data-original=chroma]").click()
            await editor.locator('[data-key="#0000ff"]').click()
            await editor.locator("#confirmKey").click()
            await browser_api.expect(editor.locator("#modal")).to_be_hidden(timeout=30000)
            keyed_shot = await page.evaluate("window.shot()")
            assert keyed_shot != original
            await editor.locator("#original [data-act=designer]").click()
            await browser_api.expect(designer.locator("#d-l")).to_have_value("115")
            await dialog.locator("#designerEdit").check()
            await send.click()
            await browser_api.expect(editor.locator("#status")).to_contain_text("已应用到节点", timeout=60000)
            await browser_api.expect(width).to_have_value("115")
            assert await page.evaluate("window.shot()") != keyed_shot
            await check_workbench_unchanged()
            assert not any(url == base + "publish" for _, url, _ in calls)
            assert not errors
            await browser.close()

    # Execute both snapshots after the browser and ComfyUI server have closed.
    def unpack(shot_id):
        package, = node.read(shot_id=shot_id)
        return channels.unpack(package)

    old = unpack(first)
    new = unpack(second)
    rendered = unpack(original)
    recolored = unpack(keyed_shot)
    assert rendered[14] == pytest.approx(115)
    assert rendered[0].equal(recolored[0]) and rendered[3].equal(recolored[3])
    assert recolored[30][0, 0, 0].tolist() == [0, 0, 1]
    assert rendered[4].max() > 0 and rendered[5].max() > 0
    assert new[18:20] == pytest.approx((16.5, 23.7), abs=0.01)
    for result, shot_id, focal, length in ((old, first, 55, 85), (new, second, 60, 110)):
        assert len(result) == len(channels.RETURN_TYPES)
        assert result[9] == shot_id
        assert result[7] is True
        assert result[29] is True
        assert len(json.loads(result[27])) > 0
        for index in (0, 4, 5, 6, 10, 26, 30):
            assert result[index].shape == (1, 648, 864, 3)
        assert result[30][0, 0, 0].tolist() == pytest.approx([18 / 255, 104 / 255, 250 / 255])
        for index in (1, 2, 3):
            assert result[index].shape == (1, 648, 864)
        assert result[2].equal(1 - result[1])
        scene = json.loads(result[8])
        assert scene["camera"]["focalLength"] == pytest.approx(focal)
        assert scene["products"][0]["design"]["length"] == pytest.approx(length)
        assert scene["files"]["stage"] == "stage.png"
        assert result[11:14] == (864, 648, len(scene["products"]))
        assert result[14] == pytest.approx(length)
        assert result[17] == pytest.approx(focal)
        assert json.loads(result[23]) == scene["camera"]
        assert json.loads(result[25]) == scene["products"]
    assert not old[0].equal(new[0])


def test_apply_packaging_camera_and_reuse_pinned_shot(packaging):
    asyncio.run(exercise(*packaging))

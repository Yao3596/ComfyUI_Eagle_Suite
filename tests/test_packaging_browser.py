"""Opt-in test with a real P9 workbench, Eagle API routes and a small ComfyUI host.

Set YQC_TEST_ROOT to the extracted platform root. The sample uses an isolated,
ephemeral workbench, so it never touches a running user's published shot.
"""

import asyncio
import importlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
from types import ModuleType

import pytest
from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer


browser_api = pytest.importorskip("playwright.async_api")
ROOT = Path(__file__).resolve().parents[1]
EXTENSION = "/extensions/ComfyUI_Eagle_Suite/"
HARNESS = f"""<!doctype html><meta charset="utf-8">
<main style="width:460px;height:680px"></main>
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
        this.size = [460, 680];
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
    node.onConfigure?.({widgets_values: ['']});
    window.shot = () => node.widgets.find(w => w.name === 'shot_id').value;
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
            page.on("pageerror", lambda error: errors.append(error.name))
            await page.goto(str(server.make_url("/")))
            card = page.locator(".eagle-pack-node-root")
            dialog = page.locator("dialog.eagle-pack-editor")
            editor = dialog.frame_locator("iframe")

            async def open_editor():
                await card.locator("[data-action=open]").click()
                await editor.locator("#director[open] #dcPresets").wait_for()

            async def apply_shot(previous):
                await dialog.locator("[data-action=apply]").click()
                await dialog.wait_for(state="hidden", timeout=120000)
                await page.wait_for_function("old => window.shot() && window.shot() !== old", arg=previous)
                await card.locator("img").first.wait_for()
                await page.wait_for_function("""() => {
                    const image = document.querySelector('.eagle-pack-node-root img');
                    return image && image.complete && image.naturalWidth > 0;
                }""")
                shot_id = await page.evaluate("window.shot()")
                assert re.fullmatch("[0-9a-f]{32}", shot_id)
                headers = {"Authorization": "Bearer " + os.environ["YQC_WORKBENCH_KEY"]}
                async with ClientSession(headers=headers) as client:
                    async with client.get(f"http://127.0.0.1:{port}/v1/health", allow_redirects=False) as response:
                        assert (await response.json())["latest"] == shot_id
                return shot_id

            await open_editor()
            await editor.locator("#dcPresets button").nth(1).click()
            await editor.locator("#srSize").select_option("add")
            await editor.locator("#srW").fill("864")
            await editor.locator("#srH").fill("648")
            await editor.locator("#srApply").click()
            first = await apply_shot("")

            await open_editor()
            await browser_api.expect(editor.locator("#dir-yaw")).to_have_value("30")
            await browser_api.expect(editor.locator("#dir-focal")).to_have_value("55")
            await editor.locator("#dcPresets button").first.click()
            second = await apply_shot(first)
            assert not errors
            await browser.close()

    # The workbench now holds only the second shot. The original must still run.
    old = node.read(shot_id=first)
    new = node.read(shot_id=second)
    for result, shot_id, focal in ((old, first, 55), (new, second, 60)):
        assert result[9] == shot_id
        assert result[7] is True
        assert result[0].shape == result[6].shape == (1, 648, 864, 3)
        scene = json.loads(result[8])
        assert scene["camera"]["focalLength"] == pytest.approx(focal)
        assert scene["files"]["stage"] == "stage.png"
    assert not old[0].equal(new[0])


def test_apply_packaging_camera_and_reuse_pinned_shot(packaging):
    asyncio.run(exercise(*packaging))

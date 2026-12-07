"""Exercise the MOSS Vue node with the real embedded layout workbench."""

import json
import hashlib
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit

import pytest


playwright = pytest.importorskip("playwright.sync_api")
ROOT = Path(__file__).resolve().parents[1]
EXTENSION = "/extensions/ComfyUI_Eagle_Suite/"
STUDIO = "/api/eagle_moss_layout/studio/"
ORIGIN = "http://moss-layout.test"

HARNESS = f"""<!doctype html>
<meta charset="utf-8">
<main id="node-body" style="width: 1160px; height: 720px"></main>
<script type="module" src="{EXTENSION}js/moss_layout_director.js"></script>
"""

COMFY_APP = """
class MOSSNode {
    constructor() {
        this.id = 1;
        this.size = [210, 100];
        this.widgets = [{ name: 'layout_state', type: 'text', value: '{}', options: {} }];
        this.graph = { id: 'layout-graph', beforeChange() {}, afterChange() {} };
    }
    addWidget(type, name, value, callback, options) {
        const widget = { type, name, value, callback, options };
        this.widgets.push(widget);
        return widget;
    }
    addDOMWidget(name, type, element, options) {
        document.getElementById('node-body').append(element);
        const widget = { name, type, element, options };
        this.widgets.push(widget);
        return widget;
    }
    setSize(size) {
        this.size = size;
        this.onResize?.(size);
    }
    setDirtyCanvas() {}
    onConfigure(info) {
        this.widgets[0].value = info.widgets_values[0];
    }
}

export const app = {
    extensionManager: {workflow: {activeWorkflow: {path: 'workflows/moss-test.json'}}},
    registerExtension(extension) {
        extension.beforeRegisterNodeDef?.(MOSSNode, {
            name: 'EagleMossLayoutDirector',
            output: ['IMAGE','BOUNDING_BOX','ARRAY','INT','INT','STRING','STRING','CONDITIONING','IMAGE','IMAGE'],
            output_name: ['预览图','边界框','元素列表','宽','高','通用 JSON','MOSS JSON','正面条件','颜色图','深度图']
        });
        window.configureWorkflow = workflow => { extension.beforeConfigureGraph?.(workflow); return workflow; };
    }
};

window.setMossWorkflow = path => { app.extensionManager.workflow.activeWorkflow.path = path; };

window.mountNode = function (state) {
    window.mossNode?.onRemoved?.();
    document.getElementById('node-body').replaceChildren();
    const node = new MOSSNode();
    window.mossNode = node;
    node.onNodeCreated();
    node.onConfigure({ widgets_values: [state] });
};
"""


def serve_workbench(route):
    path = urlsplit(route.request.url).path
    if path == "/":
        route.fulfill(body=HARNESS, content_type="text/html; charset=utf-8")
        return
    if path == "/scripts/app.js":
        route.fulfill(body=COMFY_APP, content_type="text/javascript; charset=utf-8")
        return
    if path == "/scripts/api.js":
        route.fulfill(
            body="export const api = {apiURL: path => '/api' + path};",
            content_type="text/javascript; charset=utf-8",
        )
        return
    if path.startswith(EXTENSION):
        source = ROOT / "web" / path.removeprefix(EXTENSION)
    elif path.startswith(STUDIO):
        source = ROOT / "prototypes" / "eagle-layout-studio" / path.removeprefix(STUDIO)
    else:
        route.fulfill(status=404)
        return
    if not source.is_file():
        route.fulfill(status=404)
        return
    content_type = {
        ".js": "text/javascript; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".webp": "image/webp",
    }.get(source.suffix)
    route.fulfill(body=source.read_bytes(), content_type=content_type)


@pytest.fixture
def browser_page():
    system_browsers = (
        Path("C:/Program Files/Google/Chrome/Application/chrome.exe"),
        Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"),
    )
    with playwright.sync_playwright() as runtime:
        managed = Path(runtime.chromium.executable_path)
        executable = next((path for path in (managed, *system_browsers) if path.is_file()), None)
        if executable is None:
            pytest.skip("Playwright Chromium or a system Chrome/Edge installation is required")
        browser = runtime.chromium.launch(executable_path=str(executable), headless=True)
        try:
            page = browser.new_page(viewport={"width": 1320, "height": 950})
            page.set_default_timeout(6000)
            page.set_default_navigation_timeout(45000)
            page.route(f"{ORIGIN}/**", serve_workbench)
            yield page
        finally:
            browser.close()


def test_inline_vue_workbench_applies_and_restores_workflow_layout(browser_page):
    layout = {
        "width": 512,
        "height": 384,
        "size": {"mode": "manual", "manualWidth": 512, "manualHeight": 384},
        "summary": "A simple poster",
        "regions": [{
            "id": "r1", "number": 1, "type": "object", "name": "Poster circle",
            "x": 32, "y": 48, "width": 86, "height": 72, "caption": "Original circle",
        }],
        "backgrounds": [],
    }
    errors = []
    browser_page.on("pageerror", lambda error: errors.append(str(error)))
    browser_page.goto(ORIGIN)
    browser_page.evaluate("value => window.mountNode(value)", json.dumps(layout))
    iframe = "#node-body [data-v-app] iframe"
    playwright.expect(browser_page.locator(iframe)).to_be_visible(timeout=3000)
    studio = browser_page.frame_locator(iframe)
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    studio.locator("#layer-list [data-layer=r1]").click()
    caption = studio.locator("#region-caption")
    playwright.expect(caption).to_have_value("Original circle")
    caption.fill("A vermilion circle")
    caption.press("Tab")
    widget_value = "window.mossNode.widgets.find(widget => widget.name === 'layout_state').value"
    assert json.loads(browser_page.evaluate(widget_value))["regions"][0]["caption"] == "Original circle"
    # Both ComfyUI renderers may reparent the same widget, which reloads an iframe.
    browser_page.evaluate("""() => {
        const body = document.querySelector('#node-body');
        const widget = body.querySelector('[data-v-app]');
        const wrapper = document.createElement('div');
        wrapper.style.height = '100%';
        body.replaceChildren(wrapper);
        wrapper.append(widget);
    }""")
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    studio.locator("#layer-list [data-layer=r1]").click()
    playwright.expect(caption).to_have_value("A vermilion circle")
    studio.locator("#apply-node").click()

    browser_page.wait_for_function(f"JSON.parse({widget_value}).regions[0].caption === 'A vermilion circle'")
    saved = browser_page.evaluate(widget_value)
    assert json.loads(saved)["regions"][0]["caption"] == "A vermilion circle"
    playwright.expect(browser_page.locator(iframe)).to_be_visible()

    browser_page.evaluate("value => window.mountNode(value)", saved)
    studio.locator("#layer-list [data-layer=r1]").click()
    playwright.expect(caption).to_have_value("A vermilion circle")
    assert errors == []


def test_inline_exports_only_show_distinct_layout_representations(browser_page):
    layout = {
        "width": 512, "height": 384, "summary": "Poster",
        "regions": [{"id": "r1", "number": 1, "type": "object", "x": 32, "y": 48,
                     "width": 86, "height": 72, "caption": "Vermilion circle"}],
        "backgrounds": [],
    }
    browser_page.goto(ORIGIN)
    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", layout)
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    playwright.expect(studio.locator(".inspector-footer")).to_be_hidden()
    playwright.expect(browser_page.locator(".eagle-moss-node-status")).to_have_text("布局已应用")
    studio.locator("#export-layout").click()
    tabs = studio.locator("#export-tabs [data-format]:visible")
    playwright.expect(tabs).to_have_text(["MOSS JSON", "通用 JSON", "预览图"])
    active = studio.locator('#export-tabs [aria-pressed="true"]')
    playwright.expect(active).to_have_text("MOSS JSON")
    assert json.loads(studio.locator("#dialog-content").input_value())["items"][0]["caption"] == "Vermilion circle"

    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", {**layout, "prefix": "Warm paper"})
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    studio.locator("#export-layout").click()
    prompt = studio.get_by_role("button", name="带前后缀的提示词")
    prompt.click()
    assert studio.locator("#dialog-content").input_value().startswith("Warm paper\n{")


def click_control(locator):
    locator.evaluate("element => { element.focus(); element.click(); }")


def set_text_field(locator, value, event="change"):
    locator.evaluate("""(element, update) => {
        element.value = update.value;
        element.dispatchEvent(new Event(update.event, {bubbles: true}));
    }""", {"value": value, "event": event})


def test_region_color_code_syncs_with_picker_and_shared_lock(browser_page):
    layout = {
        "width": 512, "height": 384,
        "regions": [{"id": "r1", "number": 1, "type": "object", "color": "#59BEF4",
                     "x": 32, "y": 48, "width": 86, "height": 72, "palette": ["#112233"]}],
        "backgrounds": [],
    }
    browser_page.goto(ORIGIN)
    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", layout)
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    click_control(studio.locator("#layer-list [data-layer=r1]"))
    code = studio.get_by_role("textbox", name="框颜色色号")
    picker = studio.locator('[data-region="color"]')
    region = studio.locator('#region-overlay [data-row-id="r1"]')
    playwright.expect(code).to_have_value("#59BEF4")

    code.fill("a1B2c3")
    code.press("Enter")
    playwright.expect(code).to_have_value("#A1B2C3")
    playwright.expect(picker).to_have_value("#a1b2c3")
    playwright.expect(region).to_have_css("border-top-color", "rgb(161, 178, 195)")
    code.fill("#123XYZ")
    code.press("Tab")
    playwright.expect(code).to_have_value("#A1B2C3")
    playwright.expect(picker).to_have_value("#a1b2c3")

    set_text_field(picker, "#224466")
    playwright.expect(code).to_have_value("#224466")
    lock = studio.get_by_role("button", name="锁定字段 框颜色", exact=True)
    click_control(lock)
    playwright.expect(code).to_be_disabled()
    playwright.expect(picker).to_be_disabled()
    click_control(studio.locator("#apply-node"))
    widget_value = "window.mossNode.widgets.find(widget => widget.name === 'layout_state').value"
    browser_page.wait_for_function(f"JSON.parse({widget_value}).regions[0].color === '#224466'")
    saved = json.loads(browser_page.evaluate(widget_value))
    assert saved["regions"][0]["palette"] == ["#112233"]
    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", saved)
    click_control(studio.locator("#layer-list [data-layer=r1]"))
    playwright.expect(code).to_have_value("#224466")
    playwright.expect(code).to_be_disabled()


def test_queue_uses_unapplied_fields_and_uploads_an_oversized_reference_once(browser_page):
    from io import BytesIO
    from PIL import Image

    requests = []
    digest = "a" * 64

    def receive_reference(route):
        with Image.open(BytesIO(route.request.post_data_buffer)) as preview:
            requests.append((preview.size, preview.mode))
        route.fulfill(status=200, json={"asset": digest})

    browser_page.route(f"{ORIGIN}/api/eagle_moss_layout/assets", receive_reference)
    browser_page.goto(ORIGIN)
    browser_page.evaluate("""() => window.mountNode(JSON.stringify({
        width: 512, height: 384, regions: [{id: 'r1', type: 'object', number: 1,
            x: 40, y: 50, width: 190, height: 100, caption: 'Saved caption'}], backgrounds: []
    }))""")
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    image_file = BytesIO()
    with Image.new("RGBA", (6400, 8192), (130, 70, 40, 160)) as image:
        image.save(image_file, format="PNG", compress_level=1)
    studio.locator("#reference-file").set_input_files({
        "name": "large-reference.png", "mimeType": "image/png", "buffer": image_file.getvalue(),
    })
    playwright.expect(studio.locator("#image-list .layer")).to_have_count(1, timeout=30000)
    click_control(studio.locator("#layer-list [data-layer=r1]"))
    result = browser_page.evaluate("""async () => {
        const frame = document.querySelector('#node-body iframe');
        const caption = frame.contentDocument.querySelector('#region-caption');
        caption.value = 'Current queue caption';
        caption.dispatchEvent(new Event('input', {bubbles: true}));
        const node = window.mossNode;
        const widget = node.widgets.find(widget => widget.name === 'layout_state');
        const [first, second] = await Promise.all([widget.serializeValue(node, 0), widget.serializeValue(node, 0)]);
        return {first: JSON.parse(first), second: JSON.parse(second), applied: JSON.parse(widget.value)};
    }""")
    assert requests == [((3200, 4096), "RGBA")]
    assert result["first"] == result["second"]
    assert result["first"]["regions"][0]["caption"] == "Current queue caption"
    assert result["first"]["backgrounds"][0]["serverAsset"] == digest
    assert result["first"]["backgrounds"][0]["naturalWidth"] == 6400
    assert result["applied"]["regions"][0]["caption"] == "Saved caption"


def test_single_chain_resizes_dimensions_and_lock_turns_yellow(browser_page):
    browser_page.goto(ORIGIN)
    browser_page.evaluate("""() => window.mountNode(JSON.stringify({
        width: 512, height: 384, regions: [{
            id: 'r1', type: 'object', number: 1, name: 'Box', x: 30, y: 30,
            width: 120, height: 60
        }], backgrounds: []
    }))""")
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    layer = studio.locator("#layer-list [data-layer=r1]")
    click_control(layer)
    fields = studio.locator("#region-fields .dimensions-fields")
    chain = fields.get_by_role("button", name="等比例缩放")
    playwright.expect(chain).to_have_count(1)
    playwright.expect(fields.locator(".field-lock")).to_have_count(0)
    width = fields.locator('[data-region="width"]')
    height = fields.locator('[data-region="height"]')
    click_control(chain)
    playwright.expect(chain).to_have_attribute("aria-pressed", "true")
    color = chain.evaluate("button => getComputedStyle(button).color")
    set_text_field(width, "180")
    playwright.expect(height).to_have_value("90")
    click_control(chain)
    set_text_field(height, "60")
    playwright.expect(width).to_have_value("180")
    click_control(layer.get_by_role("button", name="锁定 Box", exact=True))
    lock = layer.get_by_role("button", name="解锁 Box", exact=True)
    playwright.expect(lock).to_have_css("color", color)
    playwright.expect(chain).to_be_disabled()


def import_reference(studio):
    studio.locator("#reference-file").evaluate("""async input => {
        const response = await fetch('./mountain.webp');
        const images = new DataTransfer();
        images.items.add(new File([await response.blob()], 'mountain.webp', {type: 'image/webp'}));
        input.files = images.files;
        input.dispatchEvent(new Event('change', {bubbles: true}));
    }""")


def test_original_canvas_long_edge_applies_and_restores_without_switching_source(browser_page):
    state = {
        "width": 900, "height": 1600, "size": {"mode": "original", "multiple": 16},
        "original": {"id": "original", "assetId": "test-original", "serverAsset": "a" * 64,
                     "naturalWidth": 900, "naturalHeight": 1600, "x": 0, "y": 0, "width": 900, "height": 1600},
        "regions": [{"id": "r1", "type": "object", "number": 1, "x": 100, "y": 200, "width": 300, "height": 400}],
        "backgrounds": [],
    }
    browser_page.goto(ORIGIN)
    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", state)
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    playwright.expect(studio.locator("#editor-size")).to_contain_text("900 × 1600")
    click_control(studio.locator('[data-panel="size"]'))
    target = studio.locator('[data-size="imageLongEdge"]')
    playwright.expect(target).to_be_visible()
    playwright.expect(target).to_have_value("")
    target.fill("1001")
    target.press("Tab")
    playwright.expect(studio.locator("#size-mode")).to_have_value("original")
    playwright.expect(studio.locator("#size-readout")).to_have_text("560 × 1008 px")
    click_control(studio.locator("#apply-node"))
    widget = "window.mossNode.widgets.find(widget => widget.name === 'layout_state').value"
    browser_page.wait_for_function(f"JSON.parse({widget}).size?.imageLongEdge === 1001")
    saved = browser_page.evaluate(widget)
    saved_layout = json.loads(saved)
    assert (saved_layout["width"], saved_layout["height"]) == (560, 1008)
    assert [saved_layout["regions"][0][key] for key in ("x", "y", "width", "height")] == [62, 126, 187, 252]

    browser_page.evaluate("value => window.mountNode(value)", saved)
    playwright.expect(studio.locator("#editor-size")).to_contain_text("560 × 1008")
    click_control(studio.locator('[data-panel="size"]'))
    playwright.expect(target).to_be_visible()
    playwright.expect(target).to_have_value("1001")
    target.clear()
    target.press("Tab")
    playwright.expect(studio.locator("#size-readout")).to_have_text("900 × 1600 px · MOSS 需要宽高为 16 的倍数")
    click_control(studio.locator("#apply-node"))
    browser_page.wait_for_function(f"JSON.parse({widget}).size?.imageLongEdge === null")
    cleared = json.loads(browser_page.evaluate(widget))
    assert (cleared["width"], cleared["height"], cleared["size"]["mode"]) == (900, 1600, "original")


def test_reads_upstream_images_repeatedly_as_independent_reference_layers(browser_page):
    from urllib.parse import parse_qs
    from PIL import Image

    requested = []

    def serve_reference(route):
        query = parse_qs(urlsplit(route.request.url).query)
        name = query["filename"][0]
        requested.append((name, query["type"][0], query.get("subfolder", [""])[0]))
        blob = BytesIO()
        color = "red" if name == "Clipboard 1.png" else "blue"
        Image.new("RGB", (40, 24), color).save(blob, format="PNG")
        route.fulfill(body=blob.getvalue(), content_type="image/png")

    browser_page.route(f"{ORIGIN}/api/view?*", serve_reference)
    browser_page.route(f"{ORIGIN}/api/eagle_moss_layout/assets", lambda route: route.fulfill(
        json={"asset": hashlib.sha256(route.request.post_data_buffer).hexdigest()}))
    browser_page.goto(ORIGIN)
    browser_page.evaluate("""() => {
        window.mountNode(JSON.stringify({width:512,height:384,regions:[],backgrounds:[]}));
        const node = window.mossNode;
        const link = {id: 12, origin_id: 2, origin_slot: 0, target_id: node.id, target_slot: 0};
        const source = {id: 2, type: 'LoadImage', comfyClass: 'LoadImage', outputs: [{type: 'IMAGE'}],
                        widgets: [{name: 'image', value: 'screens/Clipboard 1.png [input]'}]};
        node.inputs = [{name: 'reference_images', type: 'IMAGE', link: 12}];
        node.graph.getLink = id => id === link.id ? link : null;
        node.graph.getNodeById = id => id === source.id ? source : null;
        node.getInputLink = () => node.inputs[0].link ? link : null;
        node.getInputNode = () => node.inputs[0].link ? source : null;
        window.upstreamImage = source.widgets[0];
    }""")
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    read = studio.get_by_role("button", name="读取上游图像")
    layers = studio.locator("#image-list .layer .layer-copy strong")
    read.click()
    playwright.expect(layers).to_have_text(["Clipboard 1.png"])
    browser_page.evaluate("window.upstreamImage.value = 'Clipboard 2.png [temp]'")
    read.click()
    playwright.expect(layers).to_have_text(["Clipboard 2.png", "Clipboard 1.png"])
    read.click()
    playwright.expect(layers).to_have_text(["Clipboard 2.png", "Clipboard 2.png", "Clipboard 1.png"])
    assert requested == [("Clipboard 1.png", "input", "screens"), ("Clipboard 2.png", "temp", ""), ("Clipboard 2.png", "temp", "")]

    browser_page.evaluate("""() => {
        window.mossNode.inputs[0].link = null;
        window.mossNode.graph.getNodeById = () => null;
    }""")
    read.click()
    playwright.expect(studio.locator("#toast")).to_contain_text("参考图输入")
    playwright.expect(studio.locator("#background-overlay img[src]")).to_have_count(3)
    click_control(studio.locator("#apply-node"))
    widget = "window.mossNode.widgets.find(widget => widget.name === 'layout_state').value"
    browser_page.wait_for_function(f"JSON.parse({widget}).backgrounds?.length === 3")
    saved = browser_page.evaluate(widget)
    assert len({row["assetId"] for row in json.loads(saved)["backgrounds"]}) == 3
    browser_page.evaluate("state => window.mountNode(state)", saved)
    playwright.expect(layers).to_have_text(["Clipboard 2.png", "Clipboard 2.png", "Clipboard 1.png"])
    playwright.expect(studio.locator("#background-overlay img[src]")).to_have_count(3)


def test_reads_an_executed_image_batch_only_from_the_current_link(browser_page):
    picture = ROOT / "prototypes" / "eagle-layout-studio" / "mountain.webp"
    browser_page.route(f"{ORIGIN}/api/view?*", lambda route: route.fulfill(path=picture, content_type="image/webp"))
    browser_page.goto(ORIGIN)
    browser_page.evaluate("""() => {
        window.mountNode(JSON.stringify({width:512,height:384,regions:[],backgrounds:[]}));
        const node = window.mossNode;
        const sources = [2, 3].map(id => ({id, type: 'ResizeImage', outputs: [{type: 'IMAGE'}]}));
        node.inputs = [{name:'reference_images', type:'IMAGE', link:12}];
        node.graph.getLink = id => ({origin_id: id - 10, origin_slot: 0});
        node.graph.getNodeById = id => sources.find(source => source.id === id);
        window.deliverImageBatch = source => node.onExecuted({
            eagle_moss_reference_source: [[String(source), 0]],
            eagle_moss_references: ['first.png', 'second.png'].map(filename => ({filename,type:'temp',subfolder:'refs'})),
        });
        window.deliverImageBatch(2);
        node.inputs[0].link = 13;
        window.deliverImageBatch(2);
    }""")
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    read = studio.get_by_role("button", name="读取上游图像")
    rows = studio.locator("#image-list .layer .layer-copy strong")
    read.click()
    playwright.expect(studio.locator("#toast")).to_contain_text("请先运行一次")
    playwright.expect(rows).to_have_count(0)
    browser_page.evaluate("window.deliverImageBatch(3)")
    read.click()
    playwright.expect(rows).to_have_text(["second.png", "first.png"])


def test_reference_rotation_handle_angle_lock_and_readback(browser_page):
    state = {"width": 512, "height": 384, "regions": [], "backgrounds": []}
    browser_page.route(f"{ORIGIN}/api/eagle_moss_layout/assets", lambda route: route.fulfill(json={"asset": "a" * 64}))
    browser_page.goto(ORIGIN)
    browser_page.evaluate("value => window.mountNode(JSON.stringify(value))", state)
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    import_reference(studio)
    image_layer = studio.locator("#image-list .layer").first
    click_control(image_layer)
    angle = studio.locator('[data-image="rotation"]')
    image = studio.locator("#background-overlay .canvas-image")
    playwright.expect(angle).to_have_value("0")
    set_text_field(angle, "90")
    playwright.expect(image).to_have_css("transform", "matrix(0, 1, -1, 0, 0, 0)")
    click_control(studio.locator("#undo"))
    playwright.expect(angle).to_have_value("0")

    grip = studio.locator('#artboard [data-handle="rotate"]')
    box = image.bounding_box()
    handle = grip.bounding_box()
    center_x = box["x"] + box["width"] / 2
    center_y = box["y"] + box["height"] / 2
    handle_x = handle["x"] + handle["width"] / 2
    handle_y = handle["y"] + handle["height"] / 2
    offset = (center_y - handle_y) * .7071
    browser_page.mouse.move(handle_x, handle_y)
    browser_page.keyboard.down("Shift")
    browser_page.mouse.down()
    browser_page.mouse.move(center_x + offset, center_y - offset, steps=5)
    browser_page.mouse.up()
    browser_page.keyboard.up("Shift")
    playwright.expect(angle).to_have_value("45")

    click_control(studio.get_by_role("button", name="锁定字段 旋转角度 (°)", exact=True))
    playwright.expect(angle).to_be_disabled()
    playwright.expect(grip).to_be_hidden()
    click_control(studio.locator("#apply-node"))
    widget_value = "window.mossNode.widgets.find(widget => widget.name === 'layout_state').value"
    browser_page.wait_for_function(f"JSON.parse({widget_value}).backgrounds?.[0]?.rotation === 45")
    saved = browser_page.evaluate(widget_value)
    browser_page.evaluate("value => window.mountNode(value)", saved)
    click_control(image_layer)
    playwright.expect(angle).to_have_value("45")
    playwright.expect(angle).to_be_disabled()


def test_unapplied_draft_and_reference_survive_refresh_per_workflow(browser_page):
    seeded = json.dumps({
        "width": 512, "height": 384,
        "regions": [{"id": "r1", "number": 1, "type": "object", "x": 32, "y": 48,
                     "width": 256, "height": 96, "caption": "Applied caption"}],
        "backgrounds": [],
    })
    browser_page.goto(ORIGIN)
    browser_page.evaluate("value => window.mountNode(value)", seeded)
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    import_reference(studio)
    image = studio.locator("#background-overlay img")
    playwright.expect(image).to_be_visible()
    click_control(studio.locator("#layer-list [data-layer=r1]"))
    caption = studio.locator("#region-caption")
    caption.evaluate("""input => {
        input.focus();
        input.value = 'Typed before refreshing';
        input.dispatchEvent(new Event('input', {bubbles: true}));
    }""")
    browser_page.wait_for_function("""() => Object.keys(localStorage).some(
        key => key.startsWith('EagleSuite.MossLayoutDirector.draft.') &&
               localStorage.getItem(key).includes('Typed before refreshing'))""")
    assert browser_page.evaluate("window.mossNode.widgets[0].value") == seeded

    browser_page.reload(wait_until="domcontentloaded")
    browser_page.evaluate("value => window.mountNode(value)", seeded)
    click_control(studio.locator("#layer-list [data-layer=r1]"))
    playwright.expect(caption).to_have_value("Typed before refreshing")
    playwright.expect(image).to_be_visible()
    image.evaluate("element => element.decode()")
    assert browser_page.evaluate("window.mossNode.widgets[0].value") == seeded

    browser_page.evaluate("""value => {
        window.setMossWorkflow('workflows/another-layout.json');
        window.mountNode(value);
    }""", seeded)
    click_control(studio.locator("#layer-list [data-layer=r1]"))
    playwright.expect(caption).to_have_value("Applied caption")
    playwright.expect(image).to_have_count(0)


def test_text_shadow_is_opt_in_and_saved_with_the_workflow(browser_page):
    layout = {
        "width": 512, "height": 384,
        "regions": [{"id": "r1", "number": 1, "type": "text", "x": 32, "y": 48,
                     "width": 256, "height": 96, "text": "Eagle poster"}],
        "backgrounds": [],
    }
    browser_page.goto(ORIGIN)
    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", layout)
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    text = studio.locator(".region-content")
    playwright.expect(text).to_have_text("Eagle poster")
    playwright.expect(text).to_have_css("text-shadow", "none")
    region = studio.locator(".region[data-row-id=r1]")
    playwright.expect(region).to_have_css("border-top-color", "rgb(255, 207, 115)")
    click_control(studio.locator('[data-panel="size"]'))
    toggle = studio.get_by_role("checkbox", name="文字阴影")
    playwright.expect(toggle).not_to_be_checked()

    studio.locator("#artboard").evaluate("""() => {
        const original = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
            if (text === 'Eagle poster') window.mossPreviewShadow = this.shadowBlur;
            return original.call(this, text, ...args);
        };
    }""")

    def preview_shadow():
        click_control(studio.locator("#export-layout"))
        click_control(studio.locator('[data-format="preview"]'))
        image = studio.locator("#preview-result")
        playwright.expect(image).to_be_visible()
        blur = image.evaluate("() => window.mossPreviewShadow")
        click_control(studio.locator("#close-dialog"))
        return blur

    assert preview_shadow() == 0
    click_control(toggle)
    playwright.expect(text).not_to_have_css("text-shadow", "none")
    playwright.expect(region).to_have_css("border-top-color", "rgb(255, 207, 115)")
    assert preview_shadow() > 0

    click_control(studio.locator("#apply-node"))
    widget = "window.mossNode.widgets.find(widget => widget.name === 'layout_state').value"
    browser_page.wait_for_function(f"JSON.parse({widget}).textShadow === true")
    browser_page.evaluate("value => window.mountNode(value)", browser_page.evaluate(widget))
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    click_control(studio.locator('[data-panel="size"]'))
    playwright.expect(toggle).to_be_checked()
    click_control(toggle)
    playwright.expect(text).to_have_css("text-shadow", "none")


def test_selection_focus_and_layer_solo_only_change_the_editor_view(browser_page):
    layout = {
        "width": 512, "height": 384,
        "regions": [
            {"id": "r1", "number": 1, "name": "Title", "type": "text", "x": 30, "y": 30,
             "width": 220, "height": 70, "text": "Eagle"},
            {"id": "r2", "number": 2, "name": "Frame", "type": "object", "x": 150, "y": 80,
             "width": 240, "height": 160, "caption": "A cube"},
        ],
        "backgrounds": [],
    }
    browser_page.goto(ORIGIN)
    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", layout)
    visual = browser_page.frame_locator("#node-body [data-v-app] iframe")
    import_reference(visual)
    reference = visual.locator("#background-overlay .canvas-image")
    playwright.expect(reference).to_be_visible()
    click_control(visual.locator("#layer-list [data-layer=r1]"))
    title = visual.locator('#region-overlay [data-row-id="r1"]')
    other = visual.locator('#region-overlay [data-row-id="r2"]')
    playwright.expect(title).to_have_css("opacity", "1")
    playwright.expect(other).to_have_css("opacity", "0.25")
    playwright.expect(reference).to_have_css("opacity", "1")

    click_control(visual.locator("#layer-list [data-layer=r1]").get_by_role("button", name="独显 Title"))
    playwright.expect(title).to_be_visible()
    playwright.expect(other).to_be_hidden()
    playwright.expect(reference).to_be_hidden()
    click_control(visual.locator("#export-layout"))
    click_control(visual.locator('[data-format="moss"]'))
    output = json.loads(visual.locator("#dialog-content").input_value())
    assert {item["label"] for item in output["items"]} == {"text", "object"}
    click_control(visual.locator("#close-dialog"))
    click_control(visual.locator('#layer-list [data-layer=r1]').get_by_role("button", name="退出独显 Title"))
    playwright.expect(other).to_be_visible()
    playwright.expect(reference).to_be_visible()

    click_control(visual.locator("#image-list .layer").get_by_role("button", name="独显 mountain.webp"))
    playwright.expect(reference).to_be_visible()
    playwright.expect(title).to_be_hidden()
    playwright.expect(other).to_be_hidden()
    visual.locator("#artboard").evaluate(
        "() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))"
    )
    playwright.expect(title).to_be_visible()
    playwright.expect(other).to_be_visible()


def test_category_tools_and_reference_overflow_are_scoped_to_their_layers(browser_page):
    layout = {
        "width": 512, "height": 384,
        "regions": [
            {"id": "r1", "number": 1, "name": "Title", "type": "text", "x": 30, "y": 30,
             "width": 160, "height": 60, "text": "Eagle"},
            {"id": "r2", "number": 2, "name": "Frame", "type": "object", "x": 230, "y": 110,
             "width": 190, "height": 125},
        ],
        "backgrounds": [],
    }
    browser_page.goto(ORIGIN)
    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", layout)
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    title = studio.locator('#region-overlay [data-row-id="r1"]')
    obj = studio.locator('#region-overlay [data-row-id="r2"]')
    def select_on_canvas(box):
        box.evaluate("""element => {
            const board = element.closest('#artboard');
            const rect = element.getBoundingClientRect();
            const init = {pointerId: 1, button: 0, bubbles: true,
                          clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2};
            const capture = board.setPointerCapture;
            board.setPointerCapture = () => {};
            try {
                element.dispatchEvent(new PointerEvent('pointerdown', init));
                board.dispatchEvent(new PointerEvent('pointerup', init));
            } finally {
                board.setPointerCapture = capture;
            }
        }""")

    select_on_canvas(obj)
    playwright.expect(obj).to_have_class("region is-selected")
    click_control(studio.locator('[data-tool="text"]'))
    select_on_canvas(obj)
    playwright.expect(studio.locator(".region.is-selected")).to_have_count(0)
    select_on_canvas(title)
    playwright.expect(title).to_have_class("region is-selected")
    tex_lock = studio.locator("#layer-list [data-layer=r1]").get_by_role("button", name="锁定 Title", exact=True)
    playwright.expect(tex_lock).to_have_text("🔓︎")
    click_control(tex_lock)
    playwright.expect(studio.get_by_role("button", name="解锁 Title", exact=True)).to_have_text("🔒︎")

    import_reference(studio)
    click_control(studio.locator("#image-list .layer"))
    playwright.expect(studio.locator('#drawing-tools [data-tool="select"]')).to_have_attribute("aria-pressed", "true")
    x = studio.locator('#image-fields [data-image="x"]')
    x.evaluate("""element => {
        element.value = '-64';
        element.dispatchEvent(new Event('change', {bubbles: true}));
    }""")
    overflow = studio.locator('#image-fields [data-image="allowOverflow"]')
    playwright.expect(overflow).not_to_be_checked()
    board = studio.locator("#artboard")
    hit_test = """board => {
        const rect = board.getBoundingClientRect();
        return !!document.elementFromPoint(rect.left - 5, rect.top + 25)?.closest('.canvas-image');
    }"""
    assert not board.evaluate(hit_test)
    click_control(overflow)
    assert board.evaluate(hit_test)
    click_control(studio.locator("#export-layout"))
    click_control(studio.locator('[data-format="preview"]'))
    preview = studio.locator("#preview-result")
    playwright.expect(preview).to_be_visible()
    assert preview.evaluate("image => [image.naturalWidth, image.naturalHeight]") == [512, 384]
    click_control(studio.locator("#close-dialog"))
    click_control(overflow)
    assert not board.evaluate(hit_test)


def test_reference_sidebar_native_file_drop_reorder_and_apply(browser_page, tmp_path):
    from PIL import Image

    page = browser_page
    assets = {}
    def handle_asset(route):
        if route.request.method == "POST":
            blob = route.request.post_data_buffer
            digest = hashlib.sha256(blob).hexdigest()
            assets[digest] = blob
            route.fulfill(json={"asset": digest})
        else:
            route.fulfill(body=assets[route.request.url.rsplit("/", 1)[1]], content_type="image/png")
    page.route(f"{ORIGIN}/api/eagle_moss_layout/assets**", handle_asset)
    page.goto(ORIGIN)
    page.evaluate("""() => {
      window.mountNode(JSON.stringify({width:512,height:384,regions:[],backgrounds:[]}));
      for (const name of ['dragover','drop']) window.addEventListener(name, e => {
        e.preventDefault(); e.stopImmediatePropagation();
      }, true);
    }""")
    studio = page.frame_locator("#node-body iframe")
    box = studio.locator("#image-list")
    rows = box.locator("[data-layer] .layer-copy strong")
    playwright.expect(box).to_be_visible()
    files = []
    for name, color in [("blue.png", "blue"), ("red.png", "red")]:
        path = tmp_path / name
        Image.new("RGB", (32, 24), color).save(path)
        files.append(str(path))
    # CDP dispatches browser drag input at screen coordinates through the iframe.
    # No JS handler is invoked directly, and the parent page consumes its own drops.
    cdp = page.context.new_cdp_session(page)
    def drop(target, data):
        target.scroll_into_view_if_needed()
        rect = target.bounding_box()
        for kind in ("dragEnter", "dragOver", "drop"):
            cdp.send("Input.dispatchDragEvent", {"type": kind, "x": rect["x"] + rect["width"]/2,
                     "y": rect["y"] + rect["height"]/2, "data": data})
    drop(box, {"items": [], "files": files, "dragOperationsMask": 1})
    playwright.expect(rows).to_have_text(["red.png", "blue.png"])
    original = studio.locator("#original-list [data-layer]")
    playwright.expect(original).to_have_count(0)
    first, second = (box.locator("[data-layer]").nth(i) for i in (0, 1))
    second.drag_to(first, target_position={"x": 12, "y": 2})
    playwright.expect(rows).to_have_text(["blue.png", "red.png"])

    buf = BytesIO()
    Image.new("RGB", (40, 16), "green").save(buf, format="PNG")
    url = ORIGIN + "/api/view?filename=green.png&type=output"
    page.route(ORIGIN + "/api/view?**", lambda route: route.fulfill(body=buf.getvalue(), content_type="image/png"))
    drop(first, {"items": [{"mimeType": "text/uri-list", "data": url}], "dragOperationsMask": 2})
    playwright.expect(rows).to_have_text(["green.png", "blue.png", "red.png"])
    endpoint = ORIGIN + "/api/assets/14763365-53bf-4d26-a353-f87ba422c740/content"
    page.route(endpoint, lambda route: route.fulfill(body=buf.getvalue(), content_type="image/png"))
    mime = "application/x-comfy-asset-info"
    for filename, with_uri in [("library.png", True), ("sidebar.png", False)]:
        info = {"filename": filename, "type": "output", "media_kind": "image"}
        if not with_uri:
            info["media_url"] = endpoint
        items = [{"mimeType": mime, "data": json.dumps(info)}]
        if with_uri:
            items.append({"mimeType": "text/uri-list", "data": endpoint})
        drop(box, {"items": items, "dragOperationsMask": 1 if with_uri else 16})
        playwright.expect(rows.first).to_have_text(filename)
    with page.expect_file_chooser() as picker:
        studio.locator("#upload-reference").click()
    picker.value.set_files(files[0])
    playwright.expect(rows).to_have_count(6)

    studio.locator("#apply-node").click()
    widget = "window.mossNode.widgets.find(w => w.name === 'layout_state').value"
    page.wait_for_function(f"JSON.parse({widget}).backgrounds.length === 6")
    saved = page.evaluate(widget)
    assert all(row["serverAsset"] in assets for row in json.loads(saved)["backgrounds"])
    page.evaluate("state => window.mountNode(state)", saved)
    playwright.expect(rows).to_have_text(["blue.png", "sidebar.png", "library.png", "green.png", "blue.png", "red.png"])


@pytest.mark.parametrize("count", [7, 9])
def test_saved_output_links_migrate_once_in_root_and_subgraphs(browser_page, count):
    names = ["布局提示词", "预览图", "边界框", "元素列表", "宽", "高", "草稿 JSON", "通用 JSON", "MOSS JSON"]
    types = ["STRING", "IMAGE", "BOUNDING_BOX", "ARRAY", "INT", "INT", "STRING", "STRING", "STRING"]
    node = {"id": 1, "type": "EagleMossLayoutDirector", "outputs": [
        {"name": names[i], "type": types[i], "links": [i + 10]} for i in range(count)]}
    old_links = [[i + 10, 1, i, 2, i, types[i]] for i in range(count)]
    modern_links = [dict(zip(("id","origin_id","origin_slot","target_id","target_slot","type"), link)) for link in old_links]
    workflow = {"nodes": [node], "links": old_links, "definitions": {"subgraphs": [{
        "nodes": [node], "links": modern_links, "floatingLinks": [dict(modern_links[1], id=99)],
    }]}}
    browser_page.goto(ORIGIN)
    new = browser_page.evaluate("json => window.configureWorkflow(JSON.parse(json))", json.dumps(workflow))
    slots = [6, 0, 1, 2, 3, 4, 5, 5, 6][:count]
    assert [link[2] for link in new["links"]] == slots
    subgraph = new["definitions"]["subgraphs"][0]
    assert [link["origin_slot"] for link in subgraph["links"]] == slots
    assert subgraph["floatingLinks"][0]["origin_slot"] == 0
    for graph in (new, subgraph):
        ports = graph["nodes"][0]["outputs"]
        assert [port["name"] for port in ports] == [*names[1:6], *names[7:], "正面条件", "颜色图", "深度图"]
        assert [port["links"] for port in ports[:7]] == [
            [i + 10 for i in range(count) if slots[i] == index] for index in range(7)]
        assert ports[7]["type"] == "CONDITIONING" and ports[7]["links"] is None
    assert browser_page.evaluate("g => window.configureWorkflow(g)", new) == new


@pytest.mark.parametrize("count", (7, 8, 10))
def test_adds_missing_output_ports_after_current_links(browser_page, count):
    types = ["IMAGE", "BOUNDING_BOX", "ARRAY", "INT", "INT", "STRING", "STRING", "CONDITIONING", "IMAGE", "IMAGE"]
    names = ["预览图", "边界框", "元素列表", "宽", "高", "通用 JSON", "MOSS JSON", "正面条件", "颜色图", "深度图"]
    ports = [{"type": kind, "name": names[index], "links": [index + 10]} for index, kind in enumerate(types[:count])]
    links = [[index + 10, 1, index, 2, index, kind] for index, kind in enumerate(types[:count])]
    workflow = {"nodes": [{"id": 1, "type": "EagleMossLayoutDirector", "outputs": ports}], "links": links}
    browser_page.goto(ORIGIN)
    upgraded = browser_page.evaluate("g => window.configureWorkflow(g)", workflow)
    new_ports = upgraded["nodes"][0]["outputs"]
    assert upgraded["links"] == links and new_ports[:count] == ports
    assert new_ports[count:] == [
        {"type": types[index], "name": names[index], "slot_index": index, "links": None}
        for index in range(count, 10)
    ]


def test_embedded_side_panels_resize_fold_and_restore_without_editing_layout(browser_page):
    layout = {
        "width": 512, "height": 384, "regions": [], "backgrounds": [],
    }
    browser_page.goto(ORIGIN)
    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", layout)
    studio = browser_page.frame_locator("#node-body [data-v-app] iframe")
    playwright.expect(studio.locator("#editor-size")).to_contain_text("512 × 384")
    layers = studio.locator("#layers-panel")
    inspector = studio.locator("#properties-panel")
    editor = studio.locator(".editor")
    left_splitter = studio.locator("#resize-layers")
    right_splitter = studio.locator("#resize-inspector")
    left_divider = studio.locator("#divider-layers")
    right_divider = studio.locator("#divider-inspector")
    left = studio.locator("#toggle-layers")
    right = studio.locator("#toggle-inspector")
    playwright.expect(left_splitter).to_be_visible()
    initial_left = layers.bounding_box()["width"]
    initial_right = inspector.bounding_box()["width"]
    initial_center = editor.bounding_box()["width"]
    stored = "window.mossNode.widgets.find(widget => widget.name === 'layout_state').value"
    before = browser_page.evaluate(stored)

    def expect_centered(toggle, divider):
        playwright.expect(divider).to_be_visible()
        button = toggle.bounding_box()
        rail = divider.bounding_box()
        assert button["x"] + button["width"] / 2 == pytest.approx(rail["x"] + rail["width"] / 2, abs=1)
        assert button["y"] + button["height"] / 2 == pytest.approx(rail["y"] + rail["height"] / 2, abs=1)

    expect_centered(left, left_divider)
    expect_centered(right, right_divider)

    def drag_separator(splitter, offset):
        separator = splitter.bounding_box()
        start_x = separator["x"] + separator["width"] / 2
        start_y = separator["y"] + separator["height"] / 4
        browser_page.mouse.move(start_x, start_y)
        browser_page.mouse.down()
        browser_page.mouse.move(start_x + offset, start_y, steps=5)
        browser_page.mouse.up()

    drag_separator(left_splitter, 42)
    wider_left = layers.bounding_box()["width"]
    assert wider_left == pytest.approx(initial_left + 42, abs=2)
    assert inspector.bounding_box()["width"] == pytest.approx(initial_right, abs=1)
    assert editor.bounding_box()["width"] == pytest.approx(initial_center - 42, abs=2)

    drag_separator(right_splitter, -36)
    assert inspector.bounding_box()["width"] == pytest.approx(initial_right + 36, abs=2)
    right_splitter.press("ArrowLeft")
    wider_right = inspector.bounding_box()["width"]
    assert wider_right == pytest.approx(initial_right + 48, abs=2)
    assert layers.bounding_box()["width"] == pytest.approx(wider_left, abs=1)
    center_before_folding = editor.bounding_box()["width"]

    original_rail_width = left_divider.bounding_box()["width"]
    left.click()
    playwright.expect(left).to_have_attribute("aria-expanded", "false")
    playwright.expect(layers).to_be_hidden()
    playwright.expect(left_splitter).to_be_hidden()
    expect_centered(left, left_divider)
    assert left_divider.bounding_box()["x"] == pytest.approx(studio.locator(".workspace").bounding_box()["x"], abs=1)
    assert inspector.bounding_box()["width"] == pytest.approx(wider_right, abs=1)
    expected_center = center_before_folding + wider_left + original_rail_width - left_divider.bounding_box()["width"]
    assert editor.bounding_box()["width"] == pytest.approx(expected_center, abs=2)
    right.press("Enter")
    playwright.expect(inspector).to_be_hidden()
    expect_centered(right, right_divider)
    browser_page.wait_for_function("""() => {
        const workbench = document.querySelector('#node-body iframe').contentDocument;
        const view = workbench.querySelector('#viewport').getBoundingClientRect();
        const board = workbench.querySelector('#artboard').getBoundingClientRect();
        return Math.abs(board.left + board.width / 2 - view.left - view.width / 2) < 2
            && Math.abs(board.top + board.height / 2 - view.top - view.height / 2) < 2;
    }""")
    left.click()
    playwright.expect(layers).to_be_visible()
    assert layers.bounding_box()["width"] == pytest.approx(wider_left, abs=1)
    assert browser_page.evaluate(stored) == before

    browser_page.reload()
    browser_page.evaluate("state => window.mountNode(JSON.stringify(state))", layout)
    playwright.expect(layers).to_be_visible()
    playwright.expect(right).to_have_attribute("aria-expanded", "false")
    assert layers.bounding_box()["width"] == pytest.approx(wider_left, abs=1)
    right.click()
    playwright.expect(inspector).to_be_visible()
    assert inspector.bounding_box()["width"] == pytest.approx(wider_right, abs=1)

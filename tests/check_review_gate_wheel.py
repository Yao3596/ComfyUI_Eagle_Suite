"""Compare Review Gate wheel gestures against the installed frontend's blank canvas."""

import argparse
from math import isclose
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, ROOT, install_fixture


ORIGIN = "http://127.0.0.1:8189"
GATE = "EagleReviewGate"
VIEW = ".eg-review__viewport"
INPUTS = {
    "required": {"value": ["*", {"lazy": True}], "需要确认": ["BOOLEAN", {"default": True}],
                 "确认令牌": ["STRING", {"default": ""}]},
    "optional": {"保存后重新开始": ["BOOLEAN", {"default": False}], "对比图像": ["IMAGE"],
                 "颜色校准强度": ["FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.05, "display": "slider"}]},
}


def install_gate(page, frontend, web, modern, navigation):
    install_fixture(page, ORIGIN, modern, True, navigation, frontend)

    def route_gate(route):
        path = urlparse(route.request.url).path
        endpoint = path.removeprefix("/api")
        if endpoint == "/extensions":
            return route.fulfill(json=[EAGLE_PREFIX + "js/review_gate.js"])
        if endpoint == "/object_info":
            return route.fulfill(json={GATE: {
                "name": GATE, "display_name": "Review", "input": INPUTS,
                "input_order": {k: list(v) for k, v in INPUTS.items()},
                "category": "Eagle Suite", "description": "", "output": ["*"],
                "output_name": ["结果"], "output_is_list": [False], "output_node": True,
                "python_module": "custom_nodes.ComfyUI_Eagle_Suite",
            }, "LoadImage": {
                "name": "LoadImage", "display_name": "Load Image", "input": {"required": {"image": [["test.png"]]}},
                "input_order": {"required": ["image"]}, "category": "image", "description": "",
                "output": ["IMAGE"], "output_name": ["IMAGE"], "output_is_list": [False],
                "output_node": False, "python_module": "nodes",
            }})
        if endpoint == "/view":
            return route.fulfill(content_type="image/svg+xml", body=(
                '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">'
                '<rect width="256" height="256" fill="#627ead"/></svg>'))
        if path.startswith(EAGLE_PREFIX):
            return route.fulfill(path=web / path.removeprefix(EAGLE_PREFIX))
        return route.fallback()

    page.route("**/*", route_gate)
    page.goto(ORIGIN, wait_until="domcontentloaded")
    page.wait_for_function("!!window.LiteGraph?.registered_node_types?.EagleReviewGate")
    page.evaluate("""() => {
        const app = window.comfyAPI.app.app;
        app.graph.clear();
        const gate = window.LiteGraph.createNode('EagleReviewGate');
        gate.pos = [200,150];
        app.graph.add(gate);
        gate.setSize([560,580]);
        for (let i = 0; i < 8; i++) {
            const target = window.LiteGraph.createNode('LoadImage');
            target.pos = [2100, 150 + i * 200];
            app.graph.add(target);
            // The strength slider only appears when a reference is connected.
            if (i === 0) target.connect(0, gate, gate.findInputSlot('对比图像'));
        }
        gate.onExecuted({eagle_review:[{state:'pending', token:'fixture',
            images:[{filename:'candidate.png', type:'temp'}],
            reference_images:[{filename:'reference.png', type:'temp'}]}]});
    }""")
    page.locator(VIEW).wait_for()
    page.wait_for_function("document.querySelector('.eg-review__image')?.naturalWidth > 0")


def reset_camera(page):
    page.evaluate("""() => {
        const canvas = window.comfyAPI.app.app.canvas;
        canvas.ds.scale = 0.85;
        canvas.ds.offset = [5,10];
        canvas.setDirty(true,true);
    }""")
    page.wait_for_timeout(180)


def camera(page):
    return page.evaluate("""() => {
        const ds = window.comfyAPI.app.app.canvas.ds;
        return [ds.scale,...ds.offset];
    }""")


def wheel(page, point, dx, dy, control):
    page.mouse.move(*point)
    if control:
        page.keyboard.down("Control")
    try:
        page.mouse.wheel(dx, dy)
        page.wait_for_timeout(180)
    finally:
        if control:
            page.keyboard.up("Control")
    return camera(page)


def compare_canvas_gesture(page, point, dx, dy, control, description):
    reset_camera(page)
    blank = (1300, point[1])
    start = camera(page)
    baseline = wheel(page, blank, dx, dy, control)
    assert start != baseline, ("canvas fixture did not respond", description)
    reset_camera(page)
    actual = wheel(page, point, dx, dy, control)
    assert isclose(actual[0], baseline[0], abs_tol=1e-5), (
        "canvas scale", description, dx, dy, control, start, baseline, actual)
    for axis in range(2):
        # A native zoom anchors at the wheel pointer; a native pan has the same offset delta everywhere.
        expected = baseline[axis+1] + (point[axis] - blank[axis]) * (1/baseline[0] - 1/start[0])
        assert isclose(actual[axis+1], expected, abs_tol=1.0), (
            "canvas pan or zoom anchor", description, dx, dy, control, axis, expected, actual)


def test_navigation(page, modern, navigation, compact):
    reset_camera(page)
    viewport = page.locator(VIEW)
    if compact:
        page.locator(".eg-review").evaluate("el => el.style.maxHeight = '185px'")
        assert page.locator(".eg-review").evaluate("el => el.scrollHeight > el.clientHeight + 1")
    box = viewport.bounding_box()
    inside = (round(box["x"] + box["width"] * 0.5), round(box["y"] + box["height"] * 0.5))
    assert page.evaluate("([x,y])=>!!document.elementFromPoint(x,y)?.closest('.eg-review__viewport')", inside)
    gestures = [(0, -100, False), (12, 21, False), (0, -50, True)]
    for dx, dy, control in gestures:
        compare_canvas_gesture(page, inside, dx, dy, control, ("preview", modern, navigation, compact))
    reset_camera(page)
    width = min(box["height"], box["width"])
    positions = []
    for direction in (-1, 1):
        page.mouse.move(inside[0] + direction * width * 0.2, inside[1])
        page.wait_for_function("document.querySelector('.eg-review__viewport').classList.contains('wiping')")
        positions.append(viewport.locator("input[type=range]").input_value())
    assert float(positions[1]) > float(positions[0]), ("pointer comparison", positions)
    for selector in (".eg-review", ".eg-review__heading", ".eg-review__toolbar"):
        reset_camera(page)
        surface = page.locator(selector)
        surface.evaluate("el => el.scrollIntoView({block:'nearest'})")
        box = surface.bounding_box()
        if selector == ".eg-review":
            point = (box["x"] + 2, box["y"] + 15)
        else:
            point = (box["x"] + box["width"] * 0.3, box["y"] + box["height"] * 0.5)
        assert page.evaluate("([x,y,sel]) => !!document.elementFromPoint(x,y)?.closest(sel)", [*point, selector])
        compare_canvas_gesture(page, point, 0, -100, False, (selector, modern, navigation, compact))


def test_native_slider(page, modern, navigation):
    reset_camera(page)
    if modern:
        widget = page.locator('[data-testid="node-widget"]').filter(has_text="颜色校准强度")
        box = widget.bounding_box()
        point = (box["x"] + box["width"] * 0.75, box["y"] + box["height"] * 0.5)
    else:
        point = page.evaluate("""() => {
            const {canvas, graph} = window.comfyAPI.app.app;
            const gate = graph._nodes[0];
            const slider = gate.widgets.find(w => w.name === '颜色校准强度');
            const local = canvas.ds.convertOffsetToCanvas([gate.pos[0] + gate.size[0] * .75, gate.pos[1] + slider.last_y + 10]);
            const rect = canvas.canvas.getBoundingClientRect();
            return [rect.x + local[0], rect.y + local[1]];
        }""")
    compare_canvas_gesture(page, point, 0, -100, False, ("color slider", modern, navigation))
    assert page.evaluate("window.comfyAPI.app.app.graph._nodes[0].widgets.find(w=>w.name === '颜色校准强度').value") == 0


def test_target_picker(page):
    reset_camera(page)
    picker = page.locator(".eg-review__target-picker")
    picker.locator("summary").click()
    options = picker.locator(".eg-review__target-options")
    options.locator("button").nth(7).wait_for(state="attached", timeout=3000)
    box = options.bounding_box()
    point = (box["x"] + box["width"] / 2, box["y"] + 25)
    assert page.evaluate("([x,y])=>!!document.elementFromPoint(x,y)?.closest('.eg-review__target-options')", point)
    before = camera(page)
    after = wheel(page, point, 0, 75, False)
    assert after == before and options.evaluate("el => el.scrollTop > 0"), ("target picker", before, after)
    picker.locator("summary").click()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", required=True, type=Path)
    parser.add_argument("--web-dir", default=ROOT / "web", type=Path)
    args = parser.parse_args()
    with sync_playwright() as pw, pw.chromium.launch(channel="chrome", headless=True) as browser:
        for modern in (False, True):
            for navigation in ("legacy", "standard"):
                with browser.new_context(viewport={"width":1600,"height":1000}) as context:
                    page = context.new_page()
                    install_gate(page, args.frontend_dir, args.web_dir, modern, navigation)
                    test_native_slider(page, modern, navigation)
                    test_navigation(page, modern, navigation, False)
                    test_target_picker(page)
                    test_navigation(page, modern, navigation, True)
                    print(f"Nodes {2 if modern else 1}.0/{navigation} wheel, compact panel, comparison and picker PASS", flush=True)


if __name__ == "__main__":
    main()

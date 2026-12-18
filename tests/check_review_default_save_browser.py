"""Check review-output default creation in the installed native canvas renderers.

All HTTP and WebSocket traffic is fulfilled locally by the existing frontend
fixture. This never loads user workflows, queues jobs, or writes backend state.
"""

import argparse
import json
import re
from copy import deepcopy
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, install_fixture
from check_review_image_preview import DEFINITIONS, ORIGIN, info


def definitions():
    result = deepcopy(DEFINITIONS)
    result["FixtureAny"] = info("FixtureAny", {"required": {}}, ["*"])
    result["EagleSaver"] = info("EagleSaver", {"required": {
        "images": ["IMAGE"], "eagle_folder": ["STRING", {"default": ""}],
    }}, [], terminal=True)
    result["EagleSaver"]["display_name"] = "🦅 Eagle 图片保存"
    return result


def drag_output(page, node_id, destination=(1100, 320), shift=False):
    origin = page.evaluate("""id => {
        const app = window.comfyAPI.app.app;
        const canvas = app.canvas;
        const node = app.graph.getNodeById(id);
        const area = canvas.canvas.getBoundingClientRect();
        const [x, y] = canvas.ds.convertCanvasToOffset(node.getConnectionPos(false, 0));
        return [area.left + x, area.top + y];
    }""", node_id)
    if shift:
        page.keyboard.down("Shift")
    try:
        page.mouse.move(*origin)
        page.mouse.down()
        page.mouse.move(*destination, steps=8)
        page.mouse.up()
    finally:
        if shift:
            page.keyboard.up("Shift")


def arrange(page, input_type="FixtureImage"):
    return page.evaluate("""inputType => {
        const app = window.comfyAPI.app.app;
        const graph = app.graph;
        graph.clear();
        const source = window.LiteGraph.createNode(inputType);
        const gate = window.LiteGraph.createNode('EagleReviewGate');
        source.pos = [80, 180];
        gate.pos = [350, 180];
        graph.add(source);
        graph.add(gate);
        gate.setSize([500, 450]);
        if (!source.connect(0, gate, 0)) throw Error('Fixture source connection failed');
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [0, 0];
        app.canvas.setDirty(true, true);
        return {gateId: gate.id, sourceId: source.id};
    }""", input_type)


def inspect(page):
    return page.evaluate("""() => {
        const app = window.comfyAPI.app.app;
        const gate = app.graph._nodes.find(n => n.type === 'EagleReviewGate');
        const savers = app.graph._nodes.filter(n => n.type === 'EagleSaver' || n.type === 'SaveImage');
        return {
            outputType: gate.outputs[0].type,
            definitionOutput: gate.constructor.nodeData.output,
            savers: savers.map(n => ({type: n.type, title: n.title,
                link: n.getInputLink(n.findInputSlot('images'))?.serialize()})),
            defaults: JSON.stringify(window.LiteGraph.slot_types_default_out),
            modern: app.extensionManager.setting.get('Comfy.VueNodes.Enabled'),
        };
    }""")


def check_ports(page, ids):
    states = page.evaluate("""async ({ gateId, sourceId }) => {
        const app = window.comfyAPI.app.app;
        const graph = app.graph;
        const make = name => {
            const node = window.LiteGraph.createNode(name);
            graph.add(node);
            return node;
        };
        const gate = graph.getNodeById(gateId);
        const saver = make('EagleSaver');
        if (gate.connect(0, saver, 0)) throw Error('Text must not connect to an image input');
        const next = make('EagleReviewGate');
        gate.connect(0, next, 0);
        const states = [];
        function capture() {
            const first = app.graph.getNodeById(gateId), second = app.graph.getNodeById(next.id);
            states.push([first.inputs[0].type, first.outputs[0].type, second.getInputLink(0)?.type,
                         second.outputs[0].type, first.inputs[0].name, first.outputs[0].name,
                         first.inputs[0].localized_name, first.outputs[0].localized_name]);
        }
        capture();
        make('FixtureImage').connect(0, gate, 0);
        capture();
        gate.disconnectInput(0);
        capture();
        make('FixtureAny').connect(0, gate, 0);
        capture();
        graph.getNodeById(sourceId).connect(0, gate, 0);
        const saved = graph.serialize();
        const legacy = saved.nodes.find(n => String(n.id) === String(gateId));
        legacy.outputs[0].type = '*';
        delete legacy.inputs[0].localized_name;
        delete legacy.outputs[0].localized_name;
        await app.loadGraphData(saved);
        await new Promise(resolve => setTimeout(resolve, 0));
        capture();
        return states;
    }""", ids)
    assert states == [["*", t, t, t, "value", "结果", "预览输入", "确认结果"]
                      for t in ("STRING", "IMAGE", "*", "*", "STRING")], states


def check_any_mode(page, mode, output):
    ids = arrange(page)
    page.locator(".eg-review").wait_for(state="visible")

    def toggle(checked):
        page.mouse.click(620, 165, button="right")
        item = page.get_by_text(("☑ " if checked else "☐ ") + "输出始终使用 ANY", exact=True)
        item.wait_for(state="visible", timeout=3500)
        if checked:
            page.screenshot(path=str(output / f"{mode}-always-any.png"))
        item.click()

    toggle(False)
    assert inspect(page)["outputType"] == "*"
    drag_output(page, ids["gateId"])
    image = inspect(page)
    assert image["outputType"] == "*" and [n["type"] for n in image["savers"]] == ["EagleSaver"], image
    state = page.evaluate("""async ({gateId}) => {
        const app = window.comfyAPI.app.app;
        const graph = app.graph, gate = graph.getNodeById(gateId);
        gate.disconnectOutput(0);
        const next = window.LiteGraph.createNode("EagleReviewGate");
        next.pos = [950, 480];
        graph.add(next);
        gate.connect(0, next, 0);
        const text = window.LiteGraph.createNode("FixtureText");
        text.pos = [50, 440];
        graph.add(text);
        gate.disconnectInput(0);
        text.connect(0, gate, 0);
        gate.outputs[0].label = "保留标签";
        const saved = graph.serialize();
        const stored = saved.nodes.find(n => String(n.id) === String(gateId));
        const before = [stored.properties.eagleReviewAlwaysAny, stored.outputs[0].type, next.outputs[0].type];
        stored.outputs[0].type = "IMAGE";
        await app.loadGraphData(saved);
        await new Promise(resolve => setTimeout(resolve, 0));
        const restored = app.graph.getNodeById(gateId);
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [0, 0];
        app.canvas.setDirty(true, true);
        return [before, restored.properties.eagleReviewAlwaysAny, restored.outputs[0].type,
                restored.outputs[0].label, app.graph.getNodeById(next.id).outputs[0].type];
    }""", ids)
    assert state == [[True, "*", "*"], True, "*", "保留标签", "*"], state
    toggle(True)
    restored = page.evaluate("""() => window.comfyAPI.app.app.graph._nodes
        .filter(n => n.type === "EagleReviewGate").map(n => n.outputs[0].type)""")
    assert restored == ["STRING", "STRING"], restored


def run_case(browser, frontend, modern, output):
    mode = "nodes2" if modern else "classic"
    context = browser.new_context(viewport={"width": 1600, "height": 1000})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors, mutations = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: mutations.append(req.url)
            if req.method not in ("GET", "HEAD", "OPTIONS")
            and urlsplit(req.url).path.removeprefix("/api").startswith(
                ("/prompt", "/eagle_review", "/upload", "/userdata")) else None)
    install_fixture(page, ORIGIN, modern, False, "legacy", frontend)
    page.route(re.compile(r"/(?:api/)?extensions$"), lambda route: route.fulfill(
        json=[EAGLE_PREFIX + "js/review_gate.js"]))
    page.route(re.compile(r"/(?:api/)?object_info$"), lambda route: route.fulfill(json=definitions()))
    try:
        page.goto(ORIGIN, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.comfyAPI?.app?.app?.graph && "
                               "window.LiteGraph?.registered_node_types?.EagleSaver)", timeout=60000)
        ids = arrange(page)
        page.locator(".eg-review").wait_for(state="visible")
        before = inspect(page)
        assert before["modern"] is modern, before
        assert before["definitionOutput"] == ["*"], before
        drag_output(page, ids["gateId"])
        page.wait_for_function("window.comfyAPI.app.app.graph._nodes.some(n => "
                               "n.type === 'EagleSaver' || n.type === 'SaveImage')")
        image = inspect(page)
        assert [n["type"] for n in image["savers"]] == ["EagleSaver"], image
        assert image["savers"][0]["title"] == "🦅 Eagle 图片保存", image
        assert str(image["savers"][0]["link"][1]) == str(ids["gateId"]), image
        assert image["savers"][0]["link"][2] == 0, image
        assert image["outputType"] == "IMAGE", image
        assert image["defaults"] == before["defaults"], "Global output defaults changed"
        page.screenshot(path=str(output / f"{mode}-eagle-saver.png"))

        # Other image-producing nodes must retain the frontend's drop behavior.
        ids = arrange(page)
        drag_output(page, ids["sourceId"], (300, 800))
        foreign = inspect(page)
        assert not foreign["savers"], foreign
        assert foreign["defaults"] == before["defaults"], foreign
        page.keyboard.press("Escape")

        # Shift keeps the normal menu/search path available for the review node.
        ids = arrange(page)
        drag_output(page, ids["gateId"], shift=True)
        shifted = inspect(page)
        assert not shifted["savers"], shifted
        page.keyboard.press("Escape")

        # Text still passes through the gate's wildcard input without a saver.
        ids = arrange(page, "FixtureText")
        drag_output(page, ids["gateId"])
        text = inspect(page)
        assert not text["savers"] and text["outputType"] == "STRING", text
        assert text["defaults"] == before["defaults"], text
        assert text["definitionOutput"] == ["*"], text
        page.keyboard.press("Escape")
        check_ports(page, ids)
        check_any_mode(page, mode, output)
        assert not errors and not mutations, (errors, mutations)
        report = {"mode": mode, "image": image, "foreign": foreign,
                  "shift": shifted, "text": text, "errors": errors, "mutations": mutations}
        (output / f"{mode}-result.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), "utf8")
        print(f"{mode}: image save, Shift, typed ports, ANY menu, rewire and reload PASS", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (False, True):
                run_case(browser, args.frontend_dir, modern, args.output_dir)

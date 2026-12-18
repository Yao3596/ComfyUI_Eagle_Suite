"""Check review color strength and reference gating in native ComfyUI Chrome."""

import argparse
import re
from copy import deepcopy
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, install_fixture
from check_review_image_preview import DEFINITIONS, ORIGIN


STRENGTH = "颜色校准强度"
REFERENCE = "对比图像"


def node_definitions():
    definitions = deepcopy(DEFINITIONS)
    gate = definitions["EagleReviewGate"]
    gate["input"]["optional"][STRENGTH] = ["FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.05, "display": "slider"}]
    gate["input_order"]["optional"].append(STRENGTH)
    return definitions


def create_gate(page):
    return page.evaluate("""() => {
        const app = window.comfyAPI.app.app;
        const graph = app.graph;
        graph.clear();
        const make = (type, x, y) => {
            const node = window.LiteGraph.createNode(type);
            node.pos = [x, y];
            graph.add(node);
            return node;
        };
        const image = make('FixtureImage', 30, 100);
        const reference = make('FixtureImage', 30, 420);
        const gate = make('EagleReviewGate', 350, 100);
        gate.setSize([640, 650]);
        if (!image.connect(0, gate, gate.findInputSlot('value'))) throw new Error('Fixture value link failed');
        app.canvas.ds.scale = 0.9;
        app.canvas.ds.offset = [20, 30];
        app.canvas.setDirty(true, true);
        return {gateId: gate.id, referenceId: reference.id};
    }""")


def set_reference(page, ids, connected):
    page.evaluate("""({gateId, referenceId, name, connected}) => {
        const graph = window.comfyAPI.app.app.graph;
        const gate = graph.getNodeById(gateId);
        const slot = gate.findInputSlot(name);
        if (connected) {
            const source = graph.getNodeById(referenceId);
            if (!source.connect(0, gate, slot)) throw new Error('Fixture reference link failed');
        } else {
            gate.disconnectInput(slot);
        }
    }""", {**ids, "name": REFERENCE, "connected": connected})


def native_strength_state(page, ids):
    return page.evaluate("""({gateId, name}) => {
        const node = window.comfyAPI.app.app.graph.getNodeById(gateId);
        const widget = node.widgets.find(entry => entry.name === name);
        return {
            value: widget?.value,
            active: !!widget && !widget.hidden && !widget.disabled && widget.type !== 'hidden' &&
                widget.options?.hidden !== true && widget.options?.disabled !== true,
        };
    }""", {**ids, "name": STRENGTH})


def strength_label(page):
    return page.get_by_test_id("widget-layout-field-label").filter(has_text=re.compile(f"^{STRENGTH}$"))


def assert_control_state(page, ids, modern, active):
    if modern:
        strength_label(page).wait_for(state="visible" if active else "hidden")
    state = native_strength_state(page, ids)
    assert state["active"] is active, state


def prompt_strength(page, ids):
    return page.evaluate("""async ({gateId, name}) => {
        const {output} = await window.comfyAPI.app.app.graphToPrompt();
        const inputs = output[String(gateId)]?.inputs;
        if (!inputs || !Object.hasOwn(inputs, name)) throw new Error('Executable prompt lost the strength field');
        return inputs[name];
    }""", {**ids, "name": STRENGTH})


def set_strength(page, ids, modern):
    if modern:
        thumb = strength_label(page).locator("..").get_by_role("slider")
        thumb.press("End")
        for _ in range(5):
            thumb.press("ArrowLeft")
        return
    page.evaluate("""({gateId, name, value}) => {
        const node = window.comfyAPI.app.app.graph.getNodeById(gateId);
        const widget = node.widgets.find(entry => entry.name === name);
        widget.value = value;
        widget.callback?.(value, window.comfyAPI.app.app.canvas, node);
    }""", {**ids, "name": STRENGTH, "value": 0.75})


def reload_workflow(page, ids, variant=None):
    page.evaluate("""async ({gateId, name, variant}) => {
        const app = window.comfyAPI.app.app;
        const gate = app.graph.getNodeById(gateId);
        const slot = gate.widgets.findIndex(widget => widget.name === name);
        const data = app.graph.serialize();
        const saved = data.nodes.find(node => String(node.id) === String(gateId));
        if (variant === 'missing') {
            saved.widgets_values.splice(slot, 1);
            saved.inputs = saved.inputs.filter(input => input.name !== name);
        } else if (variant === 'blank') {
            saved.widgets_values[slot] = '';
        }
        await app.loadGraphData(data);
        app.canvas.ds.scale = 0.9;
        app.canvas.ds.offset = [20, 30];
        app.canvas.setDirty(true, true);
    }""", {**ids, "name": STRENGTH, "variant": variant})
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def assert_prompt_value(page, ids, expected):
    value = prompt_strength(page, ids)
    assert type(value) in (int, float) and abs(value - expected) < 1e-9, (expected, value)


def run_case(browser, frontend, modern):
    mode = "nodes2" if modern else "classic"
    context = browser.new_context(viewport={"width": 1600, "height": 1000})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors, prompt_submissions = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def track_prompt(request):
        if request.method == "POST" and urlsplit(request.url).path.removeprefix("/api") == "/prompt":
            prompt_submissions.append(request.url)

    page.on("request", track_prompt)
    install_fixture(page, ORIGIN, modern, False, "legacy", frontend)
    page.route(re.compile(r"/(?:api/)?extensions$"), lambda route: route.fulfill(json=[EAGLE_PREFIX + "js/review_gate.js"]))
    page.route(re.compile(r"/(?:api/)?object_info$"), lambda route: route.fulfill(json=node_definitions()))
    try:
        page.goto(ORIGIN, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.comfyAPI?.app?.app?.graph && window.LiteGraph?.registered_node_types?.EagleReviewGate)", timeout=60000)
        ids = create_gate(page)
        assert_prompt_value(page, ids, 0)
        assert_control_state(page, ids, modern, False)

        for variant in ("blank", "missing"):
            reload_workflow(page, ids, variant)
            assert_prompt_value(page, ids, 0)
            assert_control_state(page, ids, modern, False)

        set_reference(page, ids, True)
        assert_control_state(page, ids, modern, True)
        assert_prompt_value(page, ids, 0)
        set_strength(page, ids, modern)
        assert_prompt_value(page, ids, 0.75)

        set_reference(page, ids, False)
        assert_control_state(page, ids, modern, False)
        assert_prompt_value(page, ids, 0)
        reload_workflow(page, ids)
        assert_control_state(page, ids, modern, False)
        assert_prompt_value(page, ids, 0)
        set_reference(page, ids, True)
        assert_control_state(page, ids, modern, True)
        assert_prompt_value(page, ids, 0.75)
        assert not errors and not prompt_submissions, (errors, prompt_submissions)
        print(f"{mode} color strength reference gating, legacy reload and numeric prompts passed", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True, help="Path to the installed frontend's static directory")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (True, False):
                run_case(browser, args.frontend_dir, modern)

"""Native Classic/Nodes2 prompt-style combo smoke; all HTTP/WebSocket is local.

No user workflow is read, no API or model is called, and browser state exists
only in fresh headless contexts. The node definition comes from current Python.
"""
import argparse
import json
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, install_fixture
from test_api_h3_krea_styles import api, H3, KREA


ORIGIN = "http://127.0.0.1:8189"


def definition():
    cls = api.EagleAPIUnifiedNode
    inputs = cls.INPUT_TYPES()
    return {"EagleAPIUnifiedNode": {
        "name": "EagleAPIUnifiedNode", "display_name": "API prompt style smoke", "description": "",
        "python_module": "custom_nodes.ComfyUI_Eagle_Suite", "input": inputs,
        "input_order": {key: list(value) for key, value in inputs.items()},
        "output": cls.RETURN_TYPES, "output_name": cls.RETURN_NAMES,
        "output_is_list": [False] * len(cls.RETURN_TYPES), "category": cls.CATEGORY,
        "output_node": cls.OUTPUT_NODE,
    }}


def choose(page, modern, value):
    if modern:
        field = page.get_by_test_id("widget-layout-field-label").filter(has_text="prompt_model_type")
        field.locator("..").get_by_role("combobox").click()
        page.get_by_role("option", name=value, exact=True).click()
    else:
        point = page.evaluate("""() => {
            const app = window.comfyAPI.app.app, node = app.graph._nodes[0];
            const widget = node.widgets.find(w => w.name === 'prompt_model_type');
            const canvas = app.canvas, area = canvas.canvas.getBoundingClientRect();
            const [x, y] = canvas.ds.convertCanvasToOffset([
                node.pos[0] + node.size[0] * .65, node.pos[1] + widget.last_y + 10]);
            return [area.left + x, area.top + y];
        }""")
        page.mouse.click(*point)
        page.wait_for_selector(".litecontextmenu", timeout=3000)
        page.locator(".litecontextmenu .litemenu-entry").filter(has_text=value).click()
    page.wait_for_function("""value => window.comfyAPI.app.app.graph._nodes[0].widgets
        .find(w => w.name === 'prompt_model_type')?.value === value""", arg=value)
    page.evaluate("""async () => {
        const canvas = window.comfyAPI.app.app.canvas;
        canvas.setDirty(true, true);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }""")


def snapshot(page):
    return page.evaluate("""async () => {
        const app = window.comfyAPI.app.app, node = app.graph._nodes[0];
        const widget = node.widgets.find(w => w.name === 'prompt_model_type');
        const index = node.widgets.indexOf(widget), workflow = app.graph.serialize();
        const prompt = await app.graphToPrompt();
        return {value: widget.value, options: widget.options.values,
            serialized: workflow.nodes[0].widgets_values[index],
            promptValue: prompt.output[String(node.id)]?.inputs?.prompt_model_type,
            modern: app.extensionManager.setting.get('Comfy.VueNodes.Enabled')};
    }""")


def run(browser, frontend, artifacts, modern):
    mode = "nodes2" if modern else "classic"
    context = browser.new_context(viewport={"width": 1600, "height": 1100})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors, mutations = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    install_fixture(page, ORIGIN, modern, False, "legacy", frontend)

    def local(route):
        request = route.request
        path = urlparse(request.url).path
        if path in ("/extensions", "/api/extensions"):
            return route.fulfill(json=[EAGLE_PREFIX + "js/api_prompt_styles.js"])
        if path in ("/object_info", "/api/object_info"):
            return route.fulfill(json=definition())
        if request.method not in ("GET", "HEAD", "OPTIONS") and path.removeprefix("/api").startswith(
                ("/prompt", "/api_loader", "/eagle", "/userdata")):
            mutations.append(path)
            return route.fulfill(status=400, json={"error": "No model or persistent writes in fixture"})
        return route.fallback()

    page.route("**/*", local)
    try:
        page.goto(ORIGIN, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.comfyAPI?.app?.app?.graph && "
                               "window.LiteGraph?.registered_node_types?.EagleAPIUnifiedNode)", timeout=60000)
        page.evaluate("""() => {
            const app = window.comfyAPI.app.app;
            app.graph.clear();
            const node = window.LiteGraph.createNode('EagleAPIUnifiedNode');
            node.pos = [220, 100];
            app.graph.add(node);
            node.setSize([720, 950]);
            app.canvas.ds.scale = 1;
            app.canvas.ds.offset = [0, 0];
            app.canvas.setDirty(true, true);
        }""")
        if modern:
            page.locator(".lg-node").wait_for(state="visible")
        else:
            page.wait_for_function("window.comfyAPI.app.app.graph._nodes[0].widgets.find(w => "
                                   "w.name === 'prompt_model_type')?.last_y > 0")
        states = []
        for value, filename in ((H3, "h3"), (KREA, "krea2")):
            choose(page, modern, value)
            state = snapshot(page)
            assert state["modern"] is modern, state
            assert H3 in state["options"] and KREA in state["options"], state
            assert state["value"] == state["serialized"] == state["promptValue"] == value, state
            page.screenshot(path=str(artifacts / f"{mode}-{filename}-selected.png"))
            page.evaluate("async () => {const app = window.comfyAPI.app.app; "
                          "await app.loadGraphData(app.graph.serialize());}")
            page.wait_for_function("""value => window.comfyAPI.app.app.graph._nodes[0].widgets
                .find(w => w.name === 'prompt_model_type')?.value === value""", arg=value)
            after = snapshot(page)
            assert after["value"] == after["serialized"] == after["promptValue"] == value, after
            states.append({"selected": state, "reloaded": after})
        assert not errors and not mutations, (errors, mutations)
        report = {"mode": mode, "states": states, "errors": errors, "mutations": mutations}
        (artifacts / f"{mode}-dropdown-smoke.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), "utf8")
        print(f"{mode}: H3 + Krea2 native selections, serialization, prompt fields and reload PASS", flush=True)
    except Exception:
        page.screenshot(path=str(artifacts / f"{mode}-dropdown-failure.png"))
        raise
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path, required=True)
    args = parser.parse_args()
    args.artifacts.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (False, True):
                run(browser, args.frontend_dir, args.artifacts, modern)

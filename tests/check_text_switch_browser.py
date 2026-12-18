"""Open a pre-list text switch workflow and reconnect its new port in the installed frontend."""

import argparse
import json
import runpy
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, ROOT, install_fixture


BASE = "http://127.0.0.1:8189"
KEY = "EagleTextSwitchMulti"
EXTENSION = EAGLE_PREFIX + "js/text_switch_node_vue.js"
LEGACY = Path(__file__).parent / "fixtures" / "text_switch_v1.json"
SWITCH = runpy.run_path(str(ROOT / "eagle_suite/text_switch_node.py"))[KEY]


def definition(name, inputs, outputs, names, lists, sink=False):
    return {
        "name": name, "display_name": name, "description": "", "python_module": "nodes",
        "category": "Fixture", "input": inputs, "input_order": {k: list(v) for k, v in inputs.items()},
        "output": outputs, "output_name": names, "output_is_list": lists, "output_node": sink,
    }


def run_case(browser, frontend, web, modern):
    definitions = {
        KEY: definition(KEY, SWITCH.INPUT_TYPES(), SWITCH.RETURN_TYPES, SWITCH.RETURN_NAMES, SWITCH.OUTPUT_IS_LIST),
        "Source": definition("Source", {"required": {"text": ["STRING", {"default": ""}]}}, ["STRING"], ["STRING"], [False]),
        "Sink": definition("Sink", {"required": {"prompt": ["STRING", {"forceInput": True}]}}, [], [], [], sink=True),
    }
    with browser.new_context(viewport={"width": 1600, "height": 1000}) as context:
        page = context.new_page()
        install_fixture(page, BASE, modern, True, "legacy", frontend)

        def serve(route):
            path = urlparse(route.request.url).path
            if path.removeprefix("/api") == "/extensions":
                return route.fulfill(json=[EXTENSION])
            if path.removeprefix("/api") == "/object_info":
                return route.fulfill(json=definitions)
            if path == EXTENSION:
                return route.fulfill(path=web / "js/text_switch_node_vue.js")
            return route.fallback()

        page.route("**/*", serve)
        page.goto(BASE, wait_until="domcontentloaded")
        page.wait_for_function("!!window.LiteGraph?.registered_node_types?.EagleTextSwitchMulti")
        preview = page.locator(".eagle-text-switch-preview__text")
        count = page.locator(".eagle-text-switch-preview__count")
        load = "async workflow => { await window.comfyAPI.app.app.loadGraphData(workflow); }"
        prompt = "async () => await window.comfyAPI.app.app.graphToPrompt()"
        for positional_only in (False, True):
            workflow = json.loads(LEGACY.read_text("utf-8"))
            if positional_only:
                for node in workflow["nodes"]:
                    node.pop("widgets_values_named", None)
            page.evaluate(load, workflow)
            page.wait_for_function("document.querySelector('.eagle-text-switch-preview__text')?.value === 'saved, before migration'")
            assert "组" not in count.inner_text()
            snapshot = page.evaluate(prompt)
            original = snapshot["output"]["1"]["inputs"]
            assert [original[f"字符串_{i}"] for i in (1, 2, 3)] == [["2", 0], ["3", 0], ["4", 0]]
            assert [original[k] for k in ("输入数量", "模式", "分隔符", "seed", "选择编号")] == [3, "输出全部", " | ", 37, ""]
            assert snapshot["output"]["5"]["inputs"]["prompt"] == ["1", 0]
            ports = next(n for n in snapshot["workflow"]["nodes"] if n["id"] == 1)["outputs"]
            assert [p["name"] for p in ports] == ["字符串", "字符串列表"]
            assert ports[0]["links"] == [4], ports
            new_sink = page.evaluate("""() => {
                const app = window.comfyAPI.app.app;
                const n = app.graph.getNodeById(1);
                n.widgets.find(w => w.name === '选择编号').value = '1,3';
                const sink = LiteGraph.createNode('Sink');
                app.graph.add(sink);
                n.connect(1, sink, 0);
                return String(sink.id);
            }""")
            graph = page.evaluate(prompt)["output"]
            args = graph["1"]["inputs"].copy()
            for key, value in args.items():
                if isinstance(value, list):
                    args[key] = graph[value[0]]["inputs"]["text"]
            result = SWITCH().run(**args)
            expected = ["wide, blue sky", "portrait, warm light"]
            assert result["result"] == (" | ".join(expected), expected)
            assert graph[new_sink]["inputs"]["prompt"] == ["1", 1]
            page.evaluate("data => window.comfyAPI.app.app.graph.getNodeById(1).onExecuted(data)", result["ui"])
            assert preview.input_value() == " | ".join(expected)
            assert "2 组" in count.inner_text()
            saved = page.evaluate(prompt)["workflow"]
            page.evaluate(load, saved)
            page.wait_for_function("document.querySelector('.eagle-text-switch-preview__count')?.textContent.includes('2 组')")
            reread = page.evaluate(prompt)["output"]
            assert preview.input_value() == " | ".join(expected)
            assert reread["1"]["inputs"] == graph["1"]["inputs"]
            assert reread["5"]["inputs"]["prompt"] == ["1", 0]
            assert reread[new_sink]["inputs"]["prompt"] == ["1", 1]
        print(f"{'Nodes 2' if modern else 'Classic'} legacy links, widgets, selection, list output and persisted preview PASS")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--web-dir", type=Path, default=ROOT / "web")
    options = parser.parse_args()
    with sync_playwright() as runtime, runtime.chromium.launch(channel="chrome") as browser:
        for modern in (False, True):
            run_case(browser, options.frontend_dir, options.web_dir, modern)

"""Check Text Studio output with the installed ComfyUI frontend and isolated I/O."""

import argparse
import logging
import runpy
import sys
from pathlib import Path
from types import ModuleType
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, ROOT, install_fixture
from check_text_switch_browser import definition


BASE = "http://127.0.0.1:8189"
KEY = "EagleTextStudio"
EXTENSION = EAGLE_PREFIX + "js/text_studio.js"
TEXT = "First output\n第二行"


def load_studio():
    package_name = "text_studio_fixture"
    package = ModuleType(package_name)
    package.__path__ = [str(ROOT / "eagle_suite")]
    logger = ModuleType(package_name + ".logger")
    logger.logger = logging.getLogger(package_name)
    sys.modules[package_name] = package
    sys.modules[logger.__name__] = logger
    return runpy.run_path(str(ROOT / "eagle_suite/text_nodes.py"), run_name=package_name + ".nodes")[KEY]


def run_case(browser, frontend, web, modern):
    studio = load_studio()
    definitions = {
        KEY: definition(KEY, studio.INPUT_TYPES(), studio.RETURN_TYPES, studio.RETURN_NAMES, studio.OUTPUT_IS_LIST, sink=True),
        "Source": definition("Source", {"required": {"text": ["STRING", {"default": ""}]}}, ["STRING"], ["STRING"], [False]),
    }
    with browser.new_context(viewport={"width": 1600, "height": 1000}) as context:
        page = context.new_page()
        install_fixture(page, BASE, modern, True, "legacy", frontend)

        def serve(route):
            path = urlparse(route.request.url).path
            endpoint = path.removeprefix("/api")
            if endpoint == "/extensions":
                return route.fulfill(json=[EXTENSION])
            if endpoint == "/object_info":
                return route.fulfill(json=definitions)
            if endpoint == "/settings" and route.request.method == "GET":
                return route.fulfill(json={
                    "Comfy.VueNodes.Enabled": modern,
                    "Comfy.TutorialCompleted": True,
                    "Comfy.Workflow.Persist": True,
                })
            if path == EXTENSION:
                return route.fulfill(path=web / "js/text_studio.js")
            return route.fallback()

        page.route("**/*", serve)
        page.goto(BASE, wait_until="domcontentloaded")
        page.wait_for_function("!!window.comfyAPI?.app?.app?.isGraphReady")
        node_id = page.evaluate("""([key, text]) => {
            const app = window.comfyAPI.app.app;
            app.graph.clear();
            const source = LiteGraph.createNode('Source');
            const node = LiteGraph.createNode(key);
            app.graph.add(source);
            app.graph.add(node);
            source.widgets.find(widget => widget.name === 'text').value = text;
            source.connect(0, node, 0);
            return String(node.id);
        }""", [KEY, TEXT])

        def send(event, detail):
            page.evaluate("""([type, detail]) => {
                window.comfyAPI.api.api.dispatchEvent(new CustomEvent(type, { detail }));
            }""", [event, detail])

        def emit(ui, job="first"):
            send("executed", {"node": node_id, "display_node": node_id, "output": ui, "prompt_id": job})

        def current_preview():
            return (
                page.locator(".eagle-text-studio__preview").text_content(),
                page.locator(".eagle-text-studio__stats").text_content(),
                page.locator(".eagle-text-studio__status").text_content(),
            )

        page.locator(".eagle-text-studio__preview").wait_for(state="attached")
        assert current_preview() == ("暂无输出", "等待执行", "连接下游或直接运行节点即可查看结果")
        prompt = "async () => await window.comfyAPI.app.app.graphToPrompt()"
        load = "async workflow => await window.comfyAPI.app.app.loadGraphData(workflow)"
        initial_graph = page.evaluate(prompt)
        args = initial_graph["output"][node_id]["inputs"].copy()
        source_id, source_slot = args["input_text"]
        assert source_slot == 0
        args["input_text"] = initial_graph["output"][source_id]["inputs"]["text"]
        payload = studio().process(**args)["ui"]
        expected = (TEXT, payload["stats"][0], "处理完成")
        emit(payload)
        assert current_preview() == expected, current_preview()

        page.reload(wait_until="domcontentloaded")
        page.locator(".eagle-text-studio__preview").wait_for(state="attached")
        assert current_preview() == expected, ("browser refresh", current_preview())

        saved = page.evaluate(prompt)
        page.evaluate(load, saved["workflow"])
        assert current_preview() == expected, ("workflow reload", current_preview())
        assert page.evaluate(prompt)["output"] == initial_graph["output"]

        send("execution_start", {"prompt_id": "cached"})
        send("execution_cached", {"prompt_id": "cached", "nodes": [node_id]})
        assert current_preview() == expected, ("cache notification", current_preview())
        emit(payload, "cached")
        emit({"status": ["运行中"]}, "cached")
        assert current_preview() == expected, ("partial notification", current_preview())
        send("execution_success", {"prompt_id": "cached"})

        args["input_text"] = ""
        empty = studio().process(**args)["ui"]
        assert empty["text"] == [""]
        send("execution_start", {"prompt_id": "empty"})
        emit(empty, "empty")
        expected_empty = ("暂无输出", "0 字符 · 0 行 · 0 词 · UTF-8 0 B", "处理完成")
        assert current_preview() == expected_empty, current_preview()
        saved_empty = page.evaluate(prompt)
        page.evaluate(load, saved_empty["workflow"])
        assert current_preview() == expected_empty, current_preview()
        page.evaluate(load, initial_graph["workflow"])
        assert current_preview() == ("暂无输出", "等待执行", "连接下游或直接运行节点即可查看结果")

    print(f"{'Nodes 2' if modern else 'Classic'} Text Studio preview survives refresh and workflow reload, handles cached and empty results")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--web-dir", type=Path, default=ROOT / "web")
    options = parser.parse_args()
    with sync_playwright() as runtime, runtime.chromium.launch(channel="chrome") as browser:
        for modern in (False, True):
            run_case(browser, options.frontend_dir, options.web_dir, modern)

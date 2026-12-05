"""Exercise Danbooru annotation status in Chrome with isolated API fixtures."""

import argparse
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import install_fixture


BASE_URL = "http://127.0.0.1:8189"
EMPTY_MESSAGE = "没有待处理的注释候选"


def install_library_fixture(page):
    status = {"pending": 0, "approved": 0}

    def serve_library(route):
        pending = [{
            "name": "smile", "cn_name": "微笑", "facets": [], "rating": "safe",
            "confidence": 0.9, "note": "fixture", "model": "fixture-model",
            "updated_at": "2026-11-20T08:00:00Z", "status": "pending",
        }] if status["pending"] else []
        route.fulfill(json={
            "success": True,
            "bootstrap": {"ready": True},
            "status": {"total": 100, "translated": 50, "official": 100, "groups": 2, "annotations": status},
            "job": {"running": False},
            "pending": pending,
        })

    page.route("**/danbooru_search/library", serve_library)
    return status


def create_danbooru_node(page):
    page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_function("""() => Boolean(window.comfyAPI?.app?.app?.graph &&
        window.LiteGraph?.registered_node_types?.DanbooruVueSearchNode)""", timeout=60000)
    page.evaluate("""() => {
        const {canvas, graph} = window.comfyAPI.app.app;
        graph.clear();
        const node = window.LiteGraph.createNode('DanbooruVueSearchNode');
        node.pos = [100, 80];
        graph.add(node);
        node.setSize([1200, 850]);
        canvas.ds.scale = 0.9;
        canvas.ds.offset = [20, 30];
        canvas.setDirty(true, true);
        window.annotationFixtureNode = node;
    }""")


def emit_result(page, result):
    page.evaluate("""result => window.annotationFixtureNode.onExecuted({
        library_annotation_result: [JSON.stringify(result)],
    })""", result)


def read_selection_state(page):
    return page.evaluate("""() => JSON.parse(window.annotationFixtureNode.widgets
        .find(widget => widget.name === 'selection_data').value)""")


def install_early_queue_completion(page):
    return page.evaluate("""message => {
        const app = window.comfyAPI.app.app;
        const node = window.annotationFixtureNode;
        const slot = node.inputs.findIndex(input => input.name === 'api_config');
        const source = window.LiteGraph.createNode('EagleScrollAuditProbe');
        source.pos = [-500, -500];
        source.addOutput('api_config', node.inputs[slot].type);
        app.graph.add(source);
        const link = source.connect(source.outputs.length - 1, node, slot);
        if (!link || node.inputs[slot].link !== link.id) throw new Error('Fixture model link failed');

        window.annotationQueueCalls = [];
        app.queuePrompt = async (number, batch, targets) => {
            window.annotationQueueCalls.push({number, batch, targets});
            node.onExecuted({library_annotation_result: [JSON.stringify({status: 'empty', message})]});
            return true;
        };
        return String(node.id);
    }""", EMPTY_MESSAGE)


def run_case(browser, frontend, modern):
    # Preserve this entry point for callers of the former review-card check.
    # The current UI uses automatic annotations and an explicit search editor.
    from check_danbooru_background_browser import run_case as run_current_case
    return run_current_case(browser, frontend, modern)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True, help="Path to the installed frontend's static directory")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (True, False):
                run_case(browser, args.frontend_dir, modern)

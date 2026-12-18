"""Exercise native restoration of older video saver widgets in Chrome."""

import argparse
import re
from pathlib import Path

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, install_fixture
from check_video_media_inputs_browser import BASE_URL, fixture_node_info


LEGACY_SEPARATORS = {
    "EagleImagesToVideo": [0, 5, 10, 19],
    "EagleVideoConverter": [0, 5, 9, 19],
}
SECTION_NAMES = ["核心保存", "输出格式", "尺寸控制", "Eagle元数据"]
DEFAULTS = {
    "EagleImagesToVideo": {"crf": 20, "custom_width": 1920, "custom_height": 1080, "tags": "", "annotation": ""},
    "EagleVideoConverter": {"target_fps": 0, "custom_width": 1920, "custom_height": 1080, "tags": "", "annotation": ""},
}


def create_workflow(page):
    return page.evaluate("""types => {
        const {graph, canvas} = window.comfyAPI.app.app;
        graph.clear();
        types.forEach((type, i) => {
            const node = window.LiteGraph.createNode(type);
            node.pos = [100 + i * 520, 100];
            graph.add(node);
        });
        canvas.ds.scale = 0.9;
        canvas.ds.offset = [20, 30];
        canvas.setDirty(true, true);
        return graph.serialize();
    }""", list(DEFAULTS))


def load_workflow(page, workflow):
    page.evaluate("""workflow => window.comfyAPI.app.app.loadGraphData(workflow)""", workflow)
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def configure_nodes_directly(page, workflow):
    page.evaluate("""workflow => {
        const graph = window.comfyAPI.app.app.graph;
        for (const saved of workflow.nodes) graph.getNodeById(saved.id).configure(saved);
    }""", workflow)
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def snapshot(page):
    return page.evaluate("""() => Object.fromEntries(window.comfyAPI.app.app.graph._nodes.map(node => [
        node.type, Object.fromEntries(node.widgets.map(({name,value,type,hidden}) => [name, {value,type,hidden}]))
    ]))""")


def assert_values(stage, observed, expected):
    for node, expected_widgets in expected.items():
        widgets = observed[node]
        actual = {name: widgets[name]["value"] for name in expected_widgets}
        assert actual == expected_widgets, (stage, node, expected_widgets, actual)


def legacy_workflow(workflow, include_named):
    for node in workflow["nodes"]:
        if not include_named:
            node.pop("widgets_values_named", None)
        for index, section in zip(LEGACY_SEPARATORS[node["type"]], SECTION_NAMES):
            label = f"── {section} ──"
            node["widgets_values"].insert(index, label)
            if include_named:
                node["widgets_values_named"][f"__sep__{section}"] = label
    return workflow


def workflow_with_resaved_numeric_metadata(workflow):
    for node in workflow["nodes"]:
        # Old multiline-widget restoration duplicated these earlier numeric
        # parameters in both metadata fields before serializing again.
        crf_or_fps, width = node["widgets_values"][10:12]
        node["widgets_values"][13:15] = [crf_or_fps, width]
        node["widgets_values_named"].update(tags=crf_or_fps, annotation=width)
    return workflow


def set_current_widget_values(page, tags="20", annotation="1920"):
    return page.evaluate("""([tags,annotation]) => {
        const graph = window.comfyAPI.app.app.graph;
        for (const node of graph._nodes) {
            const values = {custom_width: 1536, custom_height: 864, tags, annotation};
            if (node.type === 'EagleImagesToVideo') values.crf = 27;
            else values.target_fps = 30;
            for (const widget of node.widgets) {
                if (Object.hasOwn(values, widget.name)) widget.value = values[widget.name];
            }
        }
        return graph.serialize();
    }""", [tags, annotation])


def run_case(browser, frontend, definitions, modern):
    mode = "nodes2" if modern else "classic"
    context = browser.new_context(viewport={"width": 1600, "height": 1000})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
    scripts = ["eagle_saver_labels.js", "video_saver.js", "workflow_persistence.js"]
    page.route(re.compile(r"/(?:api/)?extensions$"), lambda route: route.fulfill(json=[EAGLE_PREFIX + "js/" + name for name in scripts]))
    page.route(re.compile(r"/(?:api/)?object_info$"), lambda route: route.fulfill(json=definitions))
    try:
        page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("!!window.LiteGraph?.registered_node_types?.EagleImagesToVideo", timeout=60000)
        create_workflow(page)
        fresh = snapshot(page)
        assert_values("fresh defaults", fresh, DEFAULTS)
        assert fresh["EagleImagesToVideo"]["crf"]["hidden"]
        assert all(widgets["custom_width"]["hidden"] and widgets["custom_height"]["hidden"] for widgets in fresh.values())
        assert all(widgets["tags"]["type"] == "customtext" and widgets["annotation"]["type"] == "customtext" for widgets in fresh.values())

        load_workflow(page, set_current_widget_values(page))
        changed = {node: {**values, "custom_width": 1536, "custom_height": 864, "tags": "20", "annotation": "1920"}
                   for node, values in DEFAULTS.items()}
        changed["EagleImagesToVideo"]["crf"] = 27
        changed["EagleVideoConverter"]["target_fps"] = 30
        assert_values("current saved widgets", snapshot(page), changed)

        for include_named in (True, False):
            load_workflow(page, legacy_workflow(create_workflow(page), include_named))
            assert_values(f"legacy separators, named={include_named}", snapshot(page), DEFAULTS)

        create_workflow(page)
        with_metadata = set_current_widget_values(page, "fixture tags", "fixture annotation")
        expected = {node: {name: item["value"] for name, item in widgets.items()}
                    for node, widgets in snapshot(page).items()}
        configure_nodes_directly(page, legacy_workflow(with_metadata, include_named=False))
        assert_values("direct legacy configure", snapshot(page), expected)

        load_workflow(page, workflow_with_resaved_numeric_metadata(create_workflow(page)))
        assert_values("resaved legacy numeric metadata", snapshot(page), DEFAULTS)
        assert not errors, errors
        print(f"{mode} native video widget mapping passed for current and legacy workflows", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True, help="Path to the installed frontend's static directory")
    args = parser.parse_args()
    definitions = fixture_node_info()
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (True, False):
                run_case(browser, args.frontend_dir, definitions, modern)

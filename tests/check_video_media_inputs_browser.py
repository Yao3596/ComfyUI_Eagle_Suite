"""Check native ComfyUI media slot connections and workflow reload in Chrome."""

import argparse
import ast
import re
from pathlib import Path

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, ROOT, install_fixture


BASE_URL = "http://127.0.0.1:8189"
PROBE = "EagleFixtureMediaSource"
NODES = {
    "EagleImagesToVideo": ("video_nodes", "images", "IMAGE", "input_video", "VIDEO"),
    "EagleVideoConverter": ("video_nodes", "video", "VIDEO", "images", "IMAGE"),
    "EagleBatchVideoLoader": ("batch_video_nodes", "video", "VIDEO", "images", "IMAGE"),
    "EagleAdvancedVideoSaver": ("advanced_video_saver", "images", "IMAGE", "video", "VIDEO"),
    "EagleVideoGifPreviewNode": ("video_preview_node", "video", "VIDEO", "images", "IMAGE"),
}


def fixture_node_info():
    """Evaluate the actual declaration without importing ComfyUI or torch."""
    definitions = {}
    metadata = {"RETURN_TYPES", "RETURN_NAMES", "OUTPUT_IS_LIST", "CATEGORY", "OUTPUT_NODE"}
    for name, (module, *_media_slots) in NODES.items():
        tree = ast.parse((ROOT / "eagle_suite" / f"{module}.py").read_text("utf-8-sig"))
        cls = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == name)
        constants = {"STAR_OPTIONS", "RESOLUTION_PRESETS"}
        fields = metadata | {"VIDEO_FORMATS", "FORMATS", "SIZE_MODES"}
        declarations = [node for node in tree.body if assignment_is(node, constants)]
        cls.body = [node for node in cls.body if assignment_is(node, fields) or
                    isinstance(node, ast.FunctionDef) and node.name == "INPUT_TYPES"]
        namespace = {}
        exec(compile(ast.Module(body=[*declarations, cls], type_ignores=[]), f"{module}.py", "exec"), namespace)
        cls = namespace[name]
        inputs = cls.INPUT_TYPES()
        definitions[name] = {
            "name": name, "display_name": name, "description": "",
            "python_module": "custom_nodes.ComfyUI_Eagle_Suite",
            "category": cls.CATEGORY, "output_node": getattr(cls, "OUTPUT_NODE", False),
            "input": inputs, "input_order": {key: list(value) for key, value in inputs.items()},
            "output": cls.RETURN_TYPES, "output_name": cls.RETURN_NAMES,
            "output_is_list": getattr(cls, "OUTPUT_IS_LIST", [False] * len(cls.RETURN_TYPES)),
        }
    definitions[PROBE] = {
        "name": PROBE, "display_name": PROBE, "description": "", "python_module": "fixtures",
        "category": "Fixtures", "output_node": False, "input": {"required": {}}, "input_order": {"required": []},
        "output": ["IMAGE", "VIDEO", "AUDIO"], "output_name": ["image", "video", "audio"],
        "output_is_list": [False, False, False],
    }
    return definitions


def assignment_is(node, names):
    return (isinstance(node, ast.Assign) and len(node.targets) == 1 and
            isinstance(node.targets[0], ast.Name) and node.targets[0].id in names)


def create_and_switch(page):
    return page.evaluate("""({probe, specs}) => {
        const app = window.comfyAPI.app.app;
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        app.graph.clear();
        const source = window.LiteGraph.createNode(probe);
        source.pos = [20, 70];
        app.graph.add(source);
        const outputs = {IMAGE: 0, VIDEO: 1};
        const targets = Object.entries(specs).map(([type, [, primary, primaryType, alias, aliasType]], i) => {
            const node = window.LiteGraph.createNode(type);
            node.pos = [230 + (i % 3) * 440, 70 + Math.floor(i / 3) * 510];
            app.graph.add(node);
            const index = node.inputs.findIndex(input => input.name === primary);
            const socket = node.inputs[index];
            check(socket?.type === `${primaryType},${aliasType}`, `${type} has wrong media type`);
            check(socket?.label === '视频 / 图像', `${type} missing unified socket label`);
            check(!node.inputs.some(input => input.name === alias), `${type} exposes an unused legacy port`);
            check(!source.connect(2, node, index), `${type} accepted AUDIO into its media socket`);
            const first = source.connect(outputs[primaryType], node, index);
            check(first && socket.link === first.id, `${type} could not connect ${primaryType}`);
            const second = source.connect(outputs[aliasType], node, index);
            check(second && socket.link === second.id && first.id !== second.id,
                  `${type} could not replace ${primaryType} with ${aliasType}`);
            return {id: node.id, type, primary, primaryType, alias, aliasType};
        });
        app.canvas.ds.scale = 0.8;
        app.canvas.ds.offset = [20, 30];
        app.canvas.setDirty(true, true);
        return {source: source.id, targets};
    }""", {"probe": PROBE, "specs": NODES})


def check_widgets(page, targets):
    page.evaluate("""targets => {
        const graph = window.comfyAPI.app.app.graph;
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const set = (node, widget, value) => { widget.value = value; widget.callback?.(value, null, node); };
        for (const {id, type} of targets) {
            const node = graph.getNodeById(id);
            const widget = name => node.widgets.find(entry => entry.name === name);
            if (type === 'EagleImagesToVideo' || type === 'EagleVideoConverter') {
                const size = widget('size_mode'), resolution = widget('resolution');
                const width = widget('custom_width'), height = widget('custom_height');
                check(resolution.hidden && width.hidden && height.hidden, `${type} shows unused resize widgets`);
                set(node, size, 'stretch');
                check(!resolution.hidden && width.hidden && height.hidden, `${type} shows unused custom dimensions`);
                set(node, resolution, 'custom');
                check(!width.hidden && !height.hidden && width.type === 'number' && height.type === 'number',
                      `${type} dimensions are not native number widgets`);
                set(node, widget('tags'), '20');
                set(node, widget('annotation'), '1920');
            }
            if (type === 'EagleImagesToVideo') {
                const crf = widget('crf');
                check(crf.hidden, 'CRF visible for preset quality');
                set(node, widget('quality'), 'custom');
                check(!crf.hidden && crf.type === 'number', 'CRF is not a native number widget');
            }
            if (type === 'EagleAdvancedVideoSaver') {
                const factor = widget('interpolation_multiplier');
                check(factor.hidden, 'Factor visible with interpolation disabled');
                set(node, widget('enable_interpolation'), true);
                check(!factor.hidden && factor.type === 'number', 'Interpolation factor missing');
                check(!widget('audio_codec').hidden, 'Audio settings are unavailable');
            }
        }
    }""", targets)


def reload_legacy_workflows(page, fixture):
    page.evaluate("""async ({source, targets}) => {
        const app = window.comfyAPI.app.app;
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const record = (workflow, id) => workflow.nodes.find(node => String(node.id) === String(id));
        const output = {IMAGE: 0, VIDEO: 1};
        const stored = app.graph.serialize();
        for (const {id, type, primary, primaryType, alias, aliasType} of targets) {
            const node = record(stored, id);
            const index = node.inputs.findIndex(input => input.name === primary);
            const socket = node.inputs[index];
            const movedLink = stored.links.find(link => (Array.isArray(link) ? link[0] : link.id) === socket.link);
            check(movedLink, `${type} native serialization lost socket link`);
            node.inputs.splice(index + 1, 0, {name: alias, type: aliasType, link: socket.link});
            socket.type = primaryType;
            socket.link = null;
            if (Array.isArray(movedLink)) movedLink[4] = index + 1;
            else movedLink.target_slot = index + 1;
        }
        await app.loadGraphData(stored);

        for (const {id, type, primary, primaryType, alias, aliasType} of targets) {
            const node = app.graph.getNodeById(id);
            const index = node.inputs.findIndex(input => input.name === primary);
            check(!node.inputs.some(input => input.name === alias), `${type} legacy single connection was not merged`);
            check(node.inputs[index]?.link != null, `${type} alias link lost on load`);
            const upstream = app.graph.getNodeById(source);
            check(upstream.outputs[output[aliasType]].links.includes(node.inputs[index].link), `${type} alias link source changed`);
            if (type === 'EagleImagesToVideo' || type === 'EagleVideoConverter') {
                const widget = name => node.widgets.find(entry => entry.name === name);
                check(String(widget('tags').value) === '20' && String(widget('annotation').value) === '1920',
                      `${type} changed user-entered tags/annotation`);
                check(widget('custom_width').type === 'number' && widget('custom_height').type === 'number',
                      `${type} reloaded custom dimensions lost numeric type`);
            }
            upstream.connect(output[primaryType], node, index);
            node.addInput(alias, aliasType);
            const link = upstream.connect(output[aliasType], node, node.inputs.length - 1);
            check(link, `${type} fixture could not set up historic dual input`);
        }
        await app.loadGraphData(app.graph.serialize());
        for (const {id, type, primary, primaryType, alias, aliasType} of targets) {
            const node = app.graph.getNodeById(id);
            const upstream = app.graph.getNodeById(source);
            for (const [name, inputType] of [[primary, primaryType], [alias, aliasType]]) {
                const socket = node.inputs.find(input => input.name === name);
                check(socket?.link != null && upstream.outputs[output[inputType]].links.includes(socket.link),
                      `${type} changed old dual input ${name}`);
            }
        }
    }""", fixture)


def run_case(browser, frontend, definitions, modern):
    mode = "nodes2" if modern else "classic"
    context = browser.new_context(viewport={"width": 1800, "height": 1100})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
    page.route(re.compile(r"/(?:api/)?extensions$"), lambda route: route.fulfill(json=[EAGLE_PREFIX + "js/video_saver.js"]))
    page.route(re.compile(r"/(?:api/)?object_info$"), lambda route: route.fulfill(json=definitions))
    try:
        page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("""name => Boolean(window.comfyAPI?.app?.app?.graph &&
            window.LiteGraph?.registered_node_types?.[name])""", arg=PROBE, timeout=60000)
        fixture = create_and_switch(page)
        if modern:
            labels = page.get_by_text("视频 / 图像", exact=True)
            labels.first.wait_for()
            assert labels.count() == len(NODES), labels.count()
        check_widgets(page, fixture["targets"])
        reload_legacy_workflows(page, fixture)
        assert not errors, errors
        print(f"{mode} switched each native media socket, restored single and dual links, and retained numeric widgets", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True, help="Path to the installed frontend's static directory")
    args = parser.parse_args()
    definitions = fixture_node_info()
    for name, (_module, primary, primary_type, alias, alias_type) in NODES.items():
        optional = definitions[name]["input"]["optional"]
        assert optional[primary][0] == f"{primary_type},{alias_type}", (name, optional[primary])
        assert optional[alias][0] == alias_type, (name, optional[alias])
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (True, False):
                run_case(browser, args.frontend_dir, definitions, modern)

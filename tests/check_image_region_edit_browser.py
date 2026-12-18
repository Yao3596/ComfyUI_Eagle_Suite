"""Exercise the real local crop and stitch controls in both ComfyUI frontends offline."""

import argparse
from copy import deepcopy
from importlib import import_module
from pathlib import Path
import re
import sys
from types import ModuleType

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, ROOT, install_fixture

BASE_URL = "http://127.0.0.1:8189"
CROP, STITCH = "EagleLocalInpaintCrop", "EagleLocalInpaintStitch"


def definitions():
    # Load the actual declarations without importing the ComfyUI server or starting any jobs.
    package = ModuleType("region_fixture")
    package.__path__ = [str(ROOT / "eagle_suite")]
    sys.modules[package.__name__] = package
    module = import_module(".image_region_edit", package.__name__)
    data = {}
    for name in (CROP, STITCH):
        cls = getattr(module, name)
        inputs = cls.INPUT_TYPES()
        data[name] = {
            "name": name, "display_name": name, "description": cls.DESCRIPTION,
            "python_module": "custom_nodes.ComfyUI_Eagle_Suite",
            "category": cls.CATEGORY, "output_node": False,
            "input": inputs, "input_order": {key: list(value) for key, value in inputs.items()},
            "output": cls.RETURN_TYPES, "output_name": cls.RETURN_NAMES,
            "output_is_list": [False] * len(cls.RETURN_TYPES),
        }
    return data


def setup(page, frontend, modern, data):
    install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
    page.route(re.compile(r"/(?:api/)?extensions$"), lambda route: route.fulfill(json=[
        EAGLE_PREFIX + "js/node_visibility.js", EAGLE_PREFIX + "js/image_region_edit.js"
    ]))
    page.route(re.compile(r"/(?:api/)?object_info$"), lambda route: route.fulfill(json=data))
    page.goto(BASE_URL, wait_until="domcontentloaded")
    page.wait_for_function("name => Boolean(window.LiteGraph?.registered_node_types?.[name])", arg=CROP)
    page.evaluate("""types => {
        const app = window.comfyAPI.app.app;
        app.graph.clear();
        types.forEach((type, i) => {
            const node = window.LiteGraph.createNode(type);
            node.pos = [120 + i * 490, 95];
            app.graph.add(node);
        });
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [20, 30];
        app.canvas.setDirty(true, true);
    }""", [CROP, STITCH])


def click_control(page, modern, name, label):
    if modern:
        page.get_by_text(label, exact=True).click()
    else:
        x, y = page.evaluate("""name => {
            const {graph,canvas} = window.comfyAPI.app.app;
            const node = graph._nodes[0];
            const widget = node.widgets.find(w => w.name === name);
            return [node.pos[0] + node.size[0] - 40 + canvas.ds.offset[0],
                    node.pos[1] + widget.y + 10 + canvas.ds.offset[1]];
        }""", name)
        page.mouse.click(x, y)
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def check_crop(page, modern, data, legacy):
    page.wait_for_function("""() => window.comfyAPI.app.app.graph._nodes[0]?.widgets[0].y > 0""")
    page.evaluate("""({legacy, names}) => {
        const [crop, stitch] = window.comfyAPI.app.app.graph._nodes;
        window.check = (ok, message) => { if (!ok) throw new Error(message); };
        window.widget = name => crop.widgets.find(w => w.name === name);
        window.setValue = (name, value) => {
            const w = widget(name);
            w.value = value;
            w.callback?.(value);
        };
        check(crop.outputs.map(o => o.name).join() === names.join(), 'port identities changed');
        check(crop.outputs[5].localized_name === '原图裁切宽' && crop.outputs[8].localized_name === '重绘图高',
              'source/working dimensions not distinguished');
        check(stitch.inputs[0].localized_name === '回填数据' && stitch.outputs[0].localized_name === '回填图像',
              'stitch labels missing');
        check(widget('x').hidden && !widget('target_width').hidden, 'initial fields');
        check(Boolean(widget('高级设置')) !== legacy, 'advanced button on wrong backend');
        setValue('mode', 'rectangle');
        check(!widget('width').hidden && !widget('y').hidden, 'missing rectangle fields');
        setValue('mode', 'mask');
        check(widget('height').hidden, 'rectangle mode did not close');
    }""", {"legacy": legacy, "names": data[CROP]["output_name"]})
    if legacy:
        return

    for name, label in (("高级设置", "展开高级设置"), ("preresize", "预缩放"), ("extend_for_outpainting", "扩展画布")):
        click_control(page, modern, name, label)
    page.evaluate("""() => {
        const [crop] = window.comfyAPI.app.app.graph._nodes;
        check(!widget('preresize_min_width').hidden && widget('preresize_max_width').hidden, 'minimum bounds');
        setValue('preresize_mode', '最大尺寸');
        check(widget('preresize_min_width').hidden && !widget('preresize_max_width').hidden, 'maximum bounds');
        setValue('preresize_mode', '最小和最大尺寸');
        check(!widget('preresize_min_height').hidden && !widget('preresize_max_height').hidden, 'both bounds');
        check(crop.outputs[6].localized_name === '扩图裁切高' && !widget('extend_left_factor').hidden, 'extension');
        setValue('output_resize_to_target_size', false);
        check(widget('target_height').hidden && widget('target_width').hidden, 'disabled resize');
    }""")
    if modern:
        page.get_by_text("扩图裁切高", exact=True).wait_for()
        page.get_by_text("预缩放最大高", exact=True).wait_for()
    page.evaluate("""async () => {
        const app = window.comfyAPI.app.app;
        const [crop] = app.graph._nodes;
        const upstream = window.LiteGraph.createNode(crop.type);
        app.graph.add(upstream);
        const index = crop.inputs.findIndex(i => i.name === 'preresize_max_width');
        upstream.connect(5, crop, index);
        widget('高级设置').callback();
        const wf = app.graph.serialize();
        const saved = wf.nodes.find(n => String(n.id) === String(crop.id));
        const prompt = (await app.graphToPrompt()).output[crop.id].inputs;
        check(Array.isArray(prompt.preresize_max_width) && prompt.preresize && !('高级设置' in prompt), 'API values');
        check(saved.widgets_values.length === crop.widgets.length - 1, 'UI button polluted positional values');
        await app.loadGraphData(wf);
        const restored = app.graph.getNodeById(saved.id);
        const slot = restored.inputs[index];
        check(slot.link != null && restored.getInputPos(index)[1] > restored.getInputPos(0)[1], 'link collision');
        check(restored.widgets.find(w => w.name === 'preresize').value, 'advanced state lost');
        const legacy = app.graph.serialize();
        const old = legacy.nodes.find(n => String(n.id) === String(saved.id));
        delete old.widgets_values_named;
        old.widgets_values = ['rectangle', 32, 768, 800, 8, 31, 32, 177, 191];
        await app.loadGraphData(legacy);
        const loaded = app.graph.getNodeById(old.id);
        const width = loaded.widgets.find(w => w.name === 'width');
        check(width.value === 177 && !width.hidden, 'legacy rectangle misaligned');
    }""")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    args = parser.parse_args()
    current = definitions()
    old = deepcopy(current)
    optional = old[CROP]["input"]["optional"]
    old[CROP]["input"]["optional"] = {k: optional[k] for k in ("mask", "x", "y", "width", "height")}
    old[CROP]["input_order"]["optional"] = list(old[CROP]["input"]["optional"])
    with sync_playwright() as p, p.chromium.launch(channel="chrome", headless=True) as browser:
        for modern in (False, True):
            for data in (current, old):
                page = browser.new_page(viewport={"width": 1350, "height": 1300})
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                setup(page, args.frontend_dir, modern, data)
                check_crop(page, modern, data, data is old)
                assert not errors, errors
                page.close()
                print("PASS", "nodes2" if modern else "classic", "legacy" if data is old else "current")


if __name__ == "__main__":
    main()

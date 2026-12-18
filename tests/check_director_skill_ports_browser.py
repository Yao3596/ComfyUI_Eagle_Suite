"""Offline connection and legacy workflow checks on Classic and Nodes 2.0.

Use --frontend-dir with a local ComfyUI frontend. The browser only sees fixture
skills and node definitions and never submits a prompt or accesses user files.
"""

import argparse
from copy import deepcopy
from importlib import import_module
from pathlib import Path
import re
import sys
from types import ModuleType
from unittest.mock import patch

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, ROOT, install_fixture

ORIGIN = "http://127.0.0.1:8189"
SKILL = "EagleDirectorSkillNode"
LOCAL = "EagleLocalLLMNode"
API = "EagleAPIUnifiedNode"
SERVER = "EagleLocalLLMServerNode"
QWEN = "QwenTE_ImageInfer"
EXTERNAL = "FixtureExternalSkill"
TYPES = [SKILL, QWEN, EXTERNAL, LOCAL, API, SERVER]
EXTENSIONS = ["node_visibility", "director_skill_node", "api_unified", "api_prompt_styles", "local_llm_source_state"]


def definitions():
    package = ModuleType("skill_port_fixture")
    package.__path__ = [str(ROOT / "eagle_suite")]
    sys.modules[package.__name__] = package
    local = import_module(".local_llm_node", package.__name__)
    api = import_module(".api_model_loader", package.__name__)
    skills = import_module(".director_skill_node", package.__name__)

    def definition(name, inputs, outputs, names, module="fixture"):
        return {
            "name": name, "display_name": name, "description": "",
            "python_module": "custom_nodes." + module, "category": "test", "output_node": name != SKILL,
            "input": inputs, "input_order": {key: list(value) for key, value in inputs.items()},
            "output": outputs, "output_name": names, "output_is_list": [False] * len(outputs),
        }

    with patch.object(local, "_scan_local_models", return_value=[]):
        data = {
            cls.__name__: definition(cls.__name__, cls.INPUT_TYPES(), cls.RETURN_TYPES,
                                     cls.RETURN_NAMES, "ComfyUI_Eagle_Suite")
            for cls in (skills.EagleDirectorSkillNode, local.EagleLocalLLMNode, api.EagleAPIUnifiedNode,
                        local.EagleLocalLLMServerNode)
        }
    data[QWEN] = definition(QWEN, {"required": {}, "optional": {"skill加载器": ("QWEN_TE_SKILL",)}},
                            ["STRING"], ["文本"])
    data[EXTERNAL] = definition(EXTERNAL, {"required": {}, "optional": {
        "text": ("STRING", {"forceInput": True}), "other": ("FIXTURE_SKILL_TEXT",),
    }}, ["IMAGE"], ["image"])
    return data


def old_definitions(current, *, qwen_port=False):
    data = deepcopy(current)
    if qwen_port:
        data[SKILL].update(output=["STRING", "*", "QWEN_TE_SKILL"],
                           output_name=["director_skill", "any", "Qwen TE Skill"],
                           output_is_list=[False] * 3)
        return data
    for name in (LOCAL, API, SERVER):
        data[name]["input"]["optional"].pop("director_skill")
        data[name]["input_order"]["optional"].remove("director_skill")
    for key in ("output", "output_name", "output_is_list"):
        data[SKILL][key] = data[SKILL][key][:1]
    return data


def open_graph(browser, frontend, modern, data, errors):
    page = browser.new_page(viewport={"width": 2820, "height": 1480})
    page.set_default_timeout(10000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    install_fixture(page, ORIGIN, modern, False, "legacy", frontend)
    page.route(re.compile(r"/(?:api/)?extensions$"), lambda r: r.fulfill(json=[
        EAGLE_PREFIX + "js/" + script + ".js" for script in EXTENSIONS
    ]))
    page.route(re.compile(r"/(?:api/)?object_info$"), lambda r: r.fulfill(json=data))
    page.route("**/eaglePromptPresets/config/read*", lambda r: r.fulfill(json={"success": True, "data": {}}))
    page.route("**/eaglePromptPresets/director_skills/list*", lambda r: r.fulfill(json={
        "success": True, "data": [{"id": "example", "name": "Fixture", "content": "Check framing. {x|y}"}],
    }))
    page.goto(ORIGIN, wait_until="domcontentloaded")
    page.wait_for_function("name => !!window.LiteGraph?.registered_node_types?.[name]", arg=SKILL)
    assert page.evaluate("window.comfyAPI.app.app.extensionManager.setting.get('Comfy.VueNodes.Enabled')") is modern
    page.evaluate("""types => {
        const app = window.comfyAPI.app.app;
        window.nodes = () => types.map(type => app.graph._nodes.find(n => n.type === type));
        window.input = (node, name) => node.inputs.findIndex(i => i.name === name);
        window.connect = (out, dest, name) => {
            const i = input(dest, name);
            if (i < 0 || !nodes()[0].connect(out, dest, i)) throw Error('Cannot connect ' + dest.type + '.' + name);
        };
    }""", TYPES)
    return page


def wait_for_skill(page):
    page.locator(".pp-skill-name", has_text="Fixture").wait_for()
    page.wait_for_function("""() => nodes()[0].widgets.find(w => w.name === 'director_skill')
                               .value.includes('Check framing.')""")


def make_workflow(page, qwen_slot=None, *, custom_labels=False):
    page.evaluate("""([types, qwenSlot, customLabels]) => {
        const app = window.comfyAPI.app.app;
        app.graph.clear();
        const positions = [[150,220], [1300,180], [1850,180], [1300,390], [1780,390], [2260,390]];
        types.forEach((type,i) => {
            const node = window.LiteGraph.createNode(type);
            node.pos = positions[i];
            app.graph.add(node);
        });
        const [skill, qwen, external, ...consumers] = nodes();
        if (skill.outputs.length !== (qwenSlot ?? 0) + 1) throw Error('unexpected initial outputs');
        if (customLabels) skill.outputs[0].label = '原始内容';
        connect(0, external, 'text');
        for (const node of consumers) {
            node.widgets.find(w => w.name === 'user_prompt').value = 'Previous request';
            external.connect(0, node, input(node,'image_9'));
        }
        if (qwenSlot !== null) {
            if (customLabels) skill.outputs[1].label = '通用内容';
            for (const node of consumers) connect(0, node, 'director_skill');
            connect(1, external, 'other');
            connect(qwenSlot, qwen, 'skill加载器');
        }
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [0,0];
        app.canvas.setDirty(true,true);
    }""", [TYPES, qwen_slot, custom_labels])
    wait_for_skill(page)
    return page.evaluate("() => window.comfyAPI.app.app.graph.serialize()")


def check_graph(page, workflow, linked):
    page.evaluate("""async wf => {
        if (await window.comfyAPI.app.app.loadGraphData(wf) === false) throw Error('workflow load failed');
    }""", workflow)
    wait_for_skill(page)
    saved = page.evaluate("""async linked => {
        const [skill, qwen, external, ...consumers] = nodes();
        const check = (ok, msg) => { if (!ok) throw Error(msg); };
        const output = (await window.comfyAPI.app.app.graphToPrompt()).output;
        const args = node => output[node.id].inputs;
        const link = (edge, source, slot) => edge?.[0] === String(source.id) && edge?.[1] === slot;
        check(args(skill).director_skill.includes('Check framing. {x|y}'), 'changed skill Markdown');
        check(skill.outputs.map(o => o.type).join() === 'STRING,*', 'output types');
        check(skill.outputs[0].name === 'director_skill' && skill.outputs[1].name === 'any', 'port order');
        check(link(args(external).text, skill, 0), 'lost old skill link');
        check(skill.getOutputPos(1)[1] > skill.getOutputPos(0)[1], 'overlapping skill outputs');
        const panel = skill.widgets.find(w => w.element?.querySelector('.pp-skill-name'));
        check(skill.pos[1] + panel.y > skill.getOutputPos(1)[1], 'skill panel covers last output');
        for (const node of consumers) {
            const i = input(node, 'director_skill');
            check(i >= 0 && node.inputs[i].type === 'STRING', node.type + ' skill input');
            check(!node.widgets.some(w => w.name === 'director_skill'), 'unwanted text widget');
            check(node.getInputPos(i)[1] > node.getInputPos(input(node, 'image_9'))[1], 'overlapping inputs');
            check(link(args(node).image_9, external, 0), 'lost last image link');
            check(args(node).user_prompt === 'Previous request', 'prompt moved');
            check(linked ? link(args(node).director_skill, skill, 0) : !('director_skill' in args(node)),
                  node.type + ' prompt link');
        }
        if (linked) {
            check(link(args(qwen)['skill加载器'], skill, 1), 'Qwen skill link');
            check(link(args(external).other, skill, 1), 'wildcard link');
        }
        return window.comfyAPI.app.app.graph.serialize();
    }""", linked)
    assert {n["id"]: n["type"] for n in saved["nodes"]} == {n["id"]: n["type"] for n in workflow["nodes"]}
    original = next(n for n in workflow["nodes"] if n["type"] == SKILL)["outputs"]
    restored = next(n for n in saved["nodes"] if n["type"] == SKILL)["outputs"]
    assert len(restored) == 2 and restored[0]["links"] == original[0]["links"]
    for before, after in zip(original, restored):
        assert before.get("label") == after.get("label"), ("changed output label", before, after)
    expected = [link for port in original[1:] for link in port["links"] or []]
    assert sorted(restored[1]["links"] or []) == sorted(expected)
    return saved


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path)
    args = parser.parse_args()
    if args.artifacts:
        args.artifacts.mkdir(parents=True, exist_ok=True)
    current = definitions()
    legacy = old_definitions(current)
    with sync_playwright() as p, p.chromium.launch(channel="chrome", headless=True) as browser:
        for modern in (False, True):
            errors = []
            old = open_graph(browser, args.frontend_dir, modern, legacy, errors)
            previous = make_workflow(old, custom_labels=True)
            old.close()
            old = open_graph(browser, args.frontend_dir, modern, old_definitions(current, qwen_port=True), errors)
            three_ports = make_workflow(old, qwen_slot=2, custom_labels=True)
            object_links = old.evaluate("() => window.comfyAPI.app.app.graph.asSerialisable()")
            old.close()
            page = open_graph(browser, args.frontend_dir, modern, current, errors)
            check_graph(page, previous, False)
            migrated = check_graph(page, three_ports, True)
            check_graph(page, migrated, True)
            check_graph(page, object_links, True)
            connected = make_workflow(page, qwen_slot=1)
            check_graph(page, connected, True)
            mode = "nodes2" if modern else "classic"
            if args.artifacts:
                page.evaluate("() => document.fonts.ready")
                page.screenshot(path=str(args.artifacts / f"{mode}-director-skill-ports.png"))
            assert not errors, errors
            page.close()
            print("PASS", mode, "1/3/2 ports, migrated Qwen TE, wildcard, labels, reload")


if __name__ == "__main__":
    main()

"""Check Eagle H3 socket layout, legacy links and prompt serialization."""

import argparse
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, install_fixture


def definitions():
    from test_h3_director_preflight import PACKAGE

    companions = {"EagleDirectorSkillNode", "EagleMediaTimelineEditor", "EagleAdvancedVideoSaver",
                  "EagleVideoGifPreviewNode", "EagleAPILoader"}
    result = {}
    for name, cls in PACKAGE.NODE_CLASS_MAPPINGS.items():
        if not name.startswith("EagleH3") and name not in companions:
            continue
        inputs = cls.INPUT_TYPES()
        outputs = cls.RETURN_TYPES
        result[name] = {
            "name": name, "display_name": name, "description": "",
            "python_module": "custom_nodes.ComfyUI_Eagle_Suite",
            "input": inputs, "input_order": {key: list(group) for key, group in inputs.items()},
            "output": outputs, "output_name": getattr(cls, "RETURN_NAMES", outputs),
            "output_is_list": getattr(cls, "OUTPUT_IS_LIST", [False] * len(outputs)),
            "category": cls.CATEGORY, "output_node": getattr(cls, "OUTPUT_NODE", False),
        }
    return result


def verify_director_ports(page):
    result = page.evaluate("""async () => {
        const app = window.comfyAPI.app.app;
        const makeDirector = () => window.LiteGraph.createNode('EagleH3DirectorNode');
        const source = makeDirector();
        const target = makeDirector();
        const publicInputs = ['LLM_HINT', 'foundation_input', 'api_config', 'local_model', 'director_skill'];
        app.graph.clear();
        app.graph.add(source);
        app.graph.add(target);
        const fresh = target.inputs.map(slot => slot.name);

        // Format emitted by the older frontend, including two hidden widget sockets.
        const legacy = JSON.parse(JSON.stringify(app.graph.serialize()));
        const saved = legacy.nodes.find(node => String(node.id) === String(target.id));
        const savedSource = legacy.nodes.find(node => String(node.id) === String(source.id));
        const byName = new Map(saved.inputs.map(slot => [slot.name, slot]));
        const linkId = 1;
        saved.inputs = [
            { name:'h3_state', type:'STRING', link:null, widget:{name:'h3_state'}, pos:[10,10] },
            ...publicInputs.slice(0, 4).map(name => byName.get(name)),
            { name:'skill_request', type:'STRING', link:null, widget:{name:'skill_request'}, pos:[10,10] },
            {...byName.get('director_skill'), link:linkId},
        ];
        savedSource.outputs[1].links = [linkId];
        legacy.last_link_id = linkId;
        legacy.links = [[linkId, source.id, 1, target.id, 6, 'STRING']];
        const widgetState = JSON.parse(saved.widgets_values[0]);
        widgetState.scenes[0].title = 'Retained H3 scene';
        saved.widgets_values[0] = JSON.stringify(widgetState);
        if (saved.widgets_values_named?.h3_state) saved.widgets_values_named.h3_state = saved.widgets_values[0];

        await app.loadGraphData(legacy);
        const restored = app.graph.getNodeById(target.id);
        await new Promise(resolve => requestAnimationFrame(resolve));
        restored._h3SkillRequest = '{"run":true}';
        const prompt = (await app.graphToPrompt()).output[restored.id].inputs;
        return {
            fresh,
            restored:restored.inputs.map(slot => slot.name),
            link:app.graph.getLink(linkId)?.target_slot,
            skillSource:prompt.director_skill,
            sourceId:String(source.id),
            savedTitle:JSON.parse(prompt.h3_state).scenes[0].title,
            skillRequest:prompt.skill_request,
        };
    }""")
    ports = ['LLM_HINT', 'foundation_input', 'api_config', 'local_model', 'director_skill']
    assert result['fresh'] == ports, result
    assert result['restored'] == ports and result['link'] == 4, result
    assert result['skillSource'] == [result['sourceId'], 1], result
    assert result['savedTitle'] == 'Retained H3 scene' and result['skillRequest'] == '{"run":true}', result


def verify_pipeline_ports(page, node_types):
    result = page.evaluate("""async (nodeTypes) => {
        const app = window.comfyAPI.app.app;
        const settle = () => new Promise(resolve => setTimeout(resolve, 70));
        app.graph.clear();
        const nodes = {};
        for (const [index, type] of nodeTypes.entries()) {
            const node = window.LiteGraph.createNode(type);
            node.pos = [(index % 5) * 2000, Math.floor(index / 5) * 1400];
            app.graph.add(node);
            nodes[type] = node;
        }
        const director = nodes.EagleH3DirectorNode;
        const timeline = nodes.EagleMediaTimelineEditor;
        const saver = nodes.EagleAdvancedVideoSaver;
        const wire = (source, output, target, input) =>
            source.connect(source.findOutputSlot(output), target, target.findInputSlot(input));
        const links = [
            wire(nodes.EagleDirectorSkillNode, 'director_skill', director, 'director_skill'),
            wire(nodes.EagleH3NativeLoopStartNode, 'state', nodes.EagleH3CheckpointReviewNode, 'state'),
            wire(nodes.EagleH3NativeLoopStartNode, 'state', nodes.EagleH3ReviewWorkspaceNode, 'state'),
            wire(nodes.EagleH3NativeLoopEndNode, 'manifest', timeline, 'manifest'),
            wire(timeline, 'video', saver, 'images'),
        ];
        await settle();
        const overlaps = () => app.graph._nodes.flatMap(node => {
            node.arrange?.();
            const inputs = node.inputs || [];
            const positions = inputs.map((_, i) => node.getConnectionPos(true, i)[1]);
            return inputs.flatMap((port, i) => inputs.slice(i + 1).flatMap((other, j) =>
                Math.abs(positions[i] - positions[i + j + 1]) < 10 ? [[node.type, port.name, other.name]] : []));
        });
        const freshOverlaps = overlaps();
        const legacy = JSON.parse(JSON.stringify(app.graph.serialize()));
        const shifts = new Map();
        for (const saved of legacy.nodes) {
            const node = app.graph.getNodeById(saved.id);
            const existing = new Set((saved.inputs || []).map(input => input.name));
            const hidden = (node.widgets || []).filter(widget => widget.hidden && !existing.has(widget.name));
            if (!hidden.length) continue;
            const defs = node.constructor.nodeData?.input || {};
            saved.inputs = hidden.map(widget => ({
                name:widget.name, type:defs.required?.[widget.name]?.[0] || defs.optional?.[widget.name]?.[0] || 'STRING',
                link:null, widget:{name:widget.name}, pos:[10,10],
            })).concat(saved.inputs || []);
            shifts.set(String(saved.id), hidden.length);
        }
        for (const link of legacy.links) {
            if (Array.isArray(link)) link[4] += shifts.get(String(link[3])) || 0;
            else link.target_slot += shifts.get(String(link.target_id)) || 0;
        }
        const expected = links.map(link => [
            link.id, String(link.origin_id), link.origin_slot, String(link.target_id),
            app.graph.getNodeById(link.target_id).inputs[link.target_slot].name,
        ]);
        await app.loadGraphData(legacy);
        await settle();
        const restoredOverlaps = overlaps();
        const exported = (await app.graphToPrompt()).output;
        const restoredLinks = expected.map(([id, source, slot, target, input]) => {
            const link = app.graph.getLink(id);
            const value = exported[target]?.inputs[input];
            return app.graph.getNodeById(target).inputs[link?.target_slot]?.name === input &&
                String(value?.[0]) === source && value?.[1] === slot;
        });
        const restoredSaver = app.graph.getNodeById(saver.id);
        const toggle = restoredSaver.widgets.find(widget => widget.name === 'enable_interpolation');
        const amount = 'interpolation_multiplier';
        const visibleWhenOff = restoredSaver.findInputSlot(amount) >= 0;
        toggle.value = true;
        toggle.callback(true);
        await settle();
        const visibleWhenOn = restoredSaver.inputs[restoredSaver.findInputSlot(amount)]?.widget?.name === amount;
        toggle.value = false;
        toggle.callback(false);
        await settle();
        const visibleAfterTurningOff = restoredSaver.findInputSlot(amount) >= 0;
        return {freshOverlaps, restoredOverlaps, restoredLinks, visibleWhenOff, visibleWhenOn,
                visibleAfterTurningOff, injected:shifts.size};
    }""", node_types)
    assert result["injected"] >= 6, result
    assert not result["freshOverlaps"] and not result["restoredOverlaps"], result
    assert all(result["restoredLinks"]), result
    assert result["visibleWhenOn"] and not result["visibleWhenOff"] and not result["visibleAfterTurningOff"], result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend-dir', type=Path, required=True)
    parser.add_argument('--comfyui-root', type=Path, required=True)
    parser.add_argument('--temp-dir', type=Path, help='Alternate directory for isolated browser profiles')
    args = parser.parse_args()
    sys.path.insert(0, str(args.comfyui_root))
    node_defs = definitions()
    base_url = 'http://127.0.0.1:8189'
    scripts = ('h3_director.js', 'h3_pipeline.js', 'h3_review_workspace_svelte.js',
               'director_skill_node.js', 'media_timeline_editor.js', 'api_key_input.js', 'video_saver.js')

    def route_api(route):
        path = urlparse(route.request.url).path.removeprefix('/api')
        if path == '/extensions':
            return route.fulfill(json=[EAGLE_PREFIX + 'js/' + script for script in scripts])
        if path == '/object_info':
            return route.fulfill(json=node_defs)
        if path.startswith(('/eagle', '/Eagle', '/h3_')):
            return route.fulfill(json={'success':True, 'status':'ok', 'items':[], 'data':[]})
        return route.fallback()

    with sync_playwright() as playwright, TemporaryDirectory(dir=args.temp_dir) as profiles:
        for modern in (False, True):
            with playwright.chromium.launch_persistent_context(
                Path(profiles) / str(modern), channel='chrome', headless=True, downloads_path=profiles,
            ) as context:
                page = context.pages[0]
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                install_fixture(page, base_url, modern, False, 'legacy', args.frontend_dir)
                page.route('**/*', route_api)
                page.goto(base_url, wait_until='domcontentloaded')
                page.wait_for_function('Boolean(window.LiteGraph?.registered_node_types?.EagleH3DirectorNode)')
                verify_director_ports(page)
                verify_pipeline_ports(page, list(node_defs))
                assert not errors, errors
                print(f'{("Nodes 2.0" if modern else "Classic")}: {len(node_defs)} nodes, legacy links and interpolation passed')


if __name__ == '__main__':
    main()

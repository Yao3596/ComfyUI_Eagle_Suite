"""Native graph connection test with mocked APIs; no workflows are submitted."""
import argparse
import json
from pathlib import Path
import re
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright
from check_gallery_browser_layout import install_fixture

PREFIX = '/extensions/ComfyUI_Eagle_Suite/'
TYPES = ['STRING', 'FLOAT', 'FLOAT', 'INT', 'INT', 'INT', 'VIDEO', 'VHS_FILENAMES', 'STRING']
NAMES = ['info', 'duration', 'fps', 'total_frames', 'width', 'height', 'video', 'filenames', 'file_path']


def definitions():
    def node(name, inputs, outputs, names=None):
        return {'name': name, 'display_name': name, 'category': 'Audit', 'description': '',
                'python_module': 'custom_nodes.ComfyUI_Eagle_Suite',
                'input': {'required': inputs}, 'input_order': {'required': list(inputs)},
                'output': outputs, 'output_name': names or outputs,
                'output_is_list': [False] * len(outputs), 'output_node': False}
    result = {'EagleVideoInfo': node('EagleVideoInfo', {'video_path': ['VIDEO,VHS_FILENAMES,STRING', {'forceInput': True}]}, TYPES, NAMES)}
    for datatype in ['VIDEO', 'VHS_FILENAMES', 'STRING', 'AUDIO']:
        result['Source_' + datatype] = node('Source_' + datatype, {}, [datatype])
    for datatype in ['VIDEO', 'VHS_FILENAMES']:
        result['Sink_' + datatype] = node('Sink_' + datatype, {'media': [datatype, {'forceInput': True}]}, [])
    return result


def run(browser, frontend, artifacts, modern):
    mode = 'nodes2' if modern else 'classic'
    context = browser.new_context(viewport={'width': 1500, 'height': 950})
    page = context.new_page()
    errors, prompts = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda request: prompts.append(request.url) if request.method == 'POST' and '/prompt' in request.url else None)
    install_fixture(page, 'http://127.0.0.1:8189', modern, False, 'legacy', frontend)
    def metadata(route):
        path = urlparse(route.request.url).path.removeprefix('/api')
        route.fulfill(json=[PREFIX + 'js/video_saver.js'] if path == '/extensions' else definitions())
    page.route(re.compile(r'/(?:api/)?(?:object_info|extensions)$'), metadata)
    try:
        page.goto('http://127.0.0.1:8189', wait_until='domcontentloaded')
        page.wait_for_function("Boolean(window.LiteGraph?.registered_node_types?.EagleVideoInfo)", timeout=10000)
        result = page.evaluate("""async()=>{
          const app=window.comfyAPI.app.app,L=window.LiteGraph;
          app.graph.clear();const info=L.createNode('EagleVideoInfo');app.graph.add(info);
          info.pos=[480,120];const saved=app.graph.serialize();
          saved.nodes[0].outputs=saved.nodes[0].outputs.slice(0,7);saved.nodes[0].size=[340,170];
          await app.loadGraphData(saved);const current=app.graph._nodes.find(n=>n.type==='EagleVideoInfo');
          const attempts={};
          for(const type of ['VIDEO','VHS_FILENAMES','STRING','AUDIO']){
            const source=L.createNode('Source_'+type);source.pos=[100,80+Object.keys(attempts).length*130];app.graph.add(source);
            attempts[type]=Boolean(source.connect(0,current,0));
            if(attempts[type])current.disconnectInput(0);
          }
          const native=L.createNode('Sink_VIDEO'),vhs=L.createNode('Sink_VHS_FILENAMES');
          native.pos=[900,130];vhs.pos=[900,340];app.graph.add(native);app.graph.add(vhs);
          const nativeLink=Boolean(current.connect(6,native,0)),vhsLink=Boolean(current.connect(7,vhs,0));
          const source=L.createNode('Source_VIDEO');source.pos=[100,650];app.graph.add(source);source.connect(0,current,0);
          app.canvas.ds.scale=.9;app.canvas.ds.offset=[20,20];app.canvas.setDirty(true,true);
          return {attempts,nativeLink,vhsLink,outputs:current.outputs.map(o=>o.type),count:current.outputs.length};
        }""")
        assert result['attempts'] == {'VIDEO': True, 'VHS_FILENAMES': True, 'STRING': True, 'AUDIO': False}, result
        assert result['outputs'] == TYPES and result['count'] == 9, result
        assert result['nativeLink'] and result['vhsLink'], result
        assert not errors and not prompts, (errors, prompts)
        page.wait_for_timeout(150)
        page.screenshot(path=str(artifacts / f'{mode}-video-info-ports.png'))
        print(json.dumps({'mode': mode, 'restored_tail_ports': True, 'connections': result['attempts'],
                          'native_video': True, 'vhs_filenames': True, 'model_or_queue_calls': 0}))
    except Exception:
        page.screenshot(path=str(artifacts / f'{mode}-video-info-failure.png'))
        print(json.dumps({'mode': mode, 'errors': errors, 'prompts': prompts}))
        raise
    finally:
        context.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend-dir', type=Path, required=True)
    parser.add_argument('--artifacts', type=Path, required=True)
    args = parser.parse_args()
    args.artifacts.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright, playwright.chromium.launch(channel='chrome', headless=True) as browser:
        for modern in [True, False]:
            run(browser, args.frontend_dir, args.artifacts, modern)

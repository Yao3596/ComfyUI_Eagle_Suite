"""Exercise the inline Pose Vue host with the real workbench and a local Comfy fixture."""

from base64 import b64decode
import gzip
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit

import pytest


playwright = pytest.importorskip("playwright.sync_api")
ROOT = Path(__file__).resolve().parents[1]
EXTENSION = "/extensions/ComfyUI_Eagle_Suite/"
STUDIO = "/api/eagle_pose_studio/studio/"
ORIGIN = "http://pose-studio.test"
HARNESS = f"""<!doctype html><meta charset="utf-8">
<main id="node-body" style="width: 1160px; height: 775px; transform: translate(24px); overflow: hidden"></main>
<script type="module" src="{EXTENSION}js/pose_studio.js"></script>
"""

COMFY_APP = """
const outputNames = ['白模图', '深度图', 'OpenPose 姿态图', 'Eagle 姿态 JSON', 'OpenPose JSON', '光照 JSON', 'MOSS JSON', '通用 JSON'];
const outputTypes = ['IMAGE', 'IMAGE', 'IMAGE', 'STRING', 'STRING', 'STRING', 'STRING', 'STRING'];
class PoseNode {
    constructor() {
        this.id = 1;
        this.size = [210, 100];
        this.inputs = [{name: 'reference_image', link: null}];
        this.outputs = outputNames.map((name, index) => ({name, type: outputTypes[index], links: []}));
        this.removedOutputLinks = [];
        this.widgets = [{name: 'pose_state', type: 'text', value: '{}', options: {}}];
        this.graph = {beforeChange() {}, afterChange() {}};
    }
    addDOMWidget(name, type, element, options) {
        document.querySelector('#node-body').append(element);
        const widget = {name, type, element, options};
        this.widgets.push(widget);
        return widget;
    }
    addWidget() { return {}; }
    addOutput(name, type) { this.outputs.push({name, type, links: []}); }
    removeOutput(index) { this.removedOutputLinks.push(...this.outputs.splice(index, 1)[0].links); }
    setSize(size) { this.size = size; }
    setDirtyCanvas() {}
    onConfigure(info) {
        this.widgets[0].value = info.widgets_values[0];
        if (info.outputs) this.outputs = info.outputs;
    }
}
export const app = {
    async graphToPrompt() {
        const widget = window.poseNode.widgets[0];
        const saved = widget.value;
        try {
            widget.value = await (widget.serializeValue?.() ?? widget.value);
            return widget.value;
        } finally {
            widget.value = saved;
        }
    },
    registerExtension(extension) {
        extension.beforeRegisterNodeDef?.(PoseNode, {name: 'EaglePoseStudio', output_name: outputNames, output: outputTypes});
        extension.setup?.();
    }
};
const graphToPrompt = app.graphToPrompt;
app.graphToPrompt = async function() {
    await graphToPrompt.call(this);
    return graphToPrompt.call(this);
};
window.serializePose = async function(queue = false) {
    if (queue) window.poseNode.widgets[0].beforeQueued?.({isPartialExecution:false});
    return app.graphToPrompt();
};
window.mountNode = function(value, outputs) {
    window.poseNode?.onRemoved?.();
    document.querySelector('#node-body').replaceChildren();
    window.poseNode = new PoseNode();
    window.poseNode.onNodeCreated();
    window.poseNode.onConfigure({widgets_values: [value], outputs});
};
window.connectReference = function() {
    const source = {id: 2, type: 'LoadImage', widgets: [{name: 'image', value: 'reference.png'}]};
    window.poseNode.graph.getNodeById = id => Number(id) === 2 ? source : window.poseNode;
    window.poseNode.graph.getLink = () => ({origin_id: 2, origin_slot: 0});
    window.poseNode.inputs[0].link = 10;
    window.poseNode.onConnectionsChange(1, 0, true);
};
"""


@pytest.fixture
def pose_page():
    system_browsers = (
        Path("C:/Program Files/Google/Chrome/Application/chrome.exe"),
        Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"),
    )
    reject_one = True
    uploads = set()

    def route_workbench(route):
        nonlocal reject_one
        path = urlsplit(route.request.url).path
        if path == "/":
            return route.fulfill(body=HARNESS, content_type="text/html; charset=utf-8")
        if path == "/scripts/app.js":
            return route.fulfill(body=COMFY_APP, content_type="text/javascript; charset=utf-8")
        if path == "/scripts/api.js":
            return route.fulfill(body="export const api={apiURL:path=>'/api'+path, fetchApi:(path, options)=>fetch('/api'+path, options)};",
                                 content_type="text/javascript")
        if path == STUDIO + "api/models/status":
            return route.fulfill(json={"models": {"wholebody": {"available": True, "detail": "测试环境"}}})
        if path in ("/view", "/api/view"):
            return route.fulfill(body=b64decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="
            ), content_type="image/png")
        if path == STUDIO + "api/models/wholebody/detect":
            assert route.request.post_data_buffer.startswith(b"\x89PNG\r\n\x1a\n")
            body = [(50, 13), (50, 27), (60, 30), (65, 49), (78, 52), (40, 30), (33, 38), (28, 53),
                    (57, 52), (62, 70), (68, 90), (43, 52), (40, 70), (37, 90), (52, 12), (48, 12), (55, 13), (45, 13)]
            return route.fulfill(json={"provider": "测试模型", "pose": {"people": [
                {"pose_keypoints_2d": [value for x, y in body for value in (x, y, 1)]}
            ]}})
        if path == "/api/eagle_moss_layout/assets":
            body = route.request.post_data_buffer
            assert body.startswith(b"\x89PNG\r\n\x1a\n")
            if reject_one:
                reject_one = False
                return route.fulfill(status=503)
            digest = hashlib.sha256(body).hexdigest()
            uploads.add(digest)
            return route.fulfill(json={"asset": digest})
        if path.startswith(EXTENSION):
            source = ROOT / "web" / path.removeprefix(EXTENSION)
        elif path.startswith(STUDIO):
            source = ROOT / "prototypes" / "eagle-pose-studio" / path.removeprefix(STUDIO)
        else:
            return route.fulfill(status=404)
        if not source.is_file():
            if source.name == 'eagle-human-adult-v1.mesh':
                packed = source.with_name('eagle-human-adult-v1.bin.gz')
                if packed.is_file():
                    return route.fulfill(body=gzip.decompress(packed.read_bytes()), content_type='application/vnd.eagle.pose-mesh')
            return route.fulfill(status=404)
        content_type = {".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html; charset=utf-8", ".css": "text/css"}.get(
            source.suffix, "application/octet-stream",
        )
        route.fulfill(body=source.read_bytes(), content_type=content_type)

    with playwright.sync_playwright() as runtime:
        managed = Path(runtime.chromium.executable_path)
        executable = next((path for path in (managed, *system_browsers) if path.is_file()), None)
        if executable is None:
            pytest.skip("Chromium is required for the Vue node test")
        browser = runtime.chromium.launch(
            executable_path=str(executable), headless=True,
            args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        )
        try:
            page = browser.new_page(viewport={"width": 1320, "height": 950})
            page.set_default_timeout(10000)
            page.route(f"{ORIGIN}/**", route_workbench)
            yield page, uploads
        finally:
            browser.close()


def select_left_elbow(studio):
    for joint in ('pelvis', 'spine', 'chest', 'shoulderCenter', 'leftShoulder'):
        summary = studio.locator(f'#rig-tree summary:has(> button[data-joint="{joint}"])')
        if not summary.evaluate('element => element.parentElement.open'):
            summary.press('Enter')
    studio.locator('#rig-tree button[data-joint="leftElbow"]').click()


@pytest.mark.parametrize('last_name', ['结构线稿', '额外图像'])
def test_old_pose_restores_original_links_and_removes_only_retired_lineart(pose_page, last_name):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.wait_for_function('typeof window.mountNode === "function"')
    legacy = [dict(name=name, type=kind, links=[index + 10]) for index, (name, kind) in enumerate(zip(
        ('白模图', '深度图', 'OpenPose 姿态图', 'Eagle 姿态 JSON', 'OpenPose JSON'),
        ('IMAGE', 'IMAGE', 'IMAGE', 'STRING', 'STRING'),
    ))]
    last = {'name': last_name, 'type': 'IMAGE', 'links': [15]}
    restored = page.evaluate('''outputs => {
        window.mountNode('{}', outputs);
        return {outputs: window.poseNode.outputs, removed: window.poseNode.removedOutputLinks};
    }''', [*legacy, last])
    assert restored['outputs'][:5] == legacy
    if last_name == '结构线稿':
        added = [dict(name=name, type='STRING', links=[]) for name in ('光照 JSON', 'MOSS JSON', '通用 JSON')]
        assert restored == {'outputs': legacy + added, 'removed': [15]}
    else:
        assert restored == {'outputs': [*legacy, last], 'removed': []}


def test_queued_pose_captures_offscreen_retries_and_preserves_applied_assets(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.wait_for_function('typeof window.mountNode === "function"')
    page.locator('#node-body').evaluate("element => element.style.cssText += ';position:absolute;top:2000px'")
    page.evaluate('''() => {
        window.mountNode('{}');
        window.poseWidget = () => window.poseNode.widgets[0];
    }''')
    assert page.evaluate('window.serializePose(true)') == '{}'
    page.evaluate('window.poseNode.outputs[0].links = [123]')
    assert page.evaluate('window.serializePose()') == '{}'
    assert page.locator('#node-body iframe').get_attribute('src') is None

    failed = page.evaluate('''async () => {
        try {return {value: await window.serializePose(true)};}
        catch (error) {return {error: error.message};}
    }''')
    assert '503' in failed.get('error', ''), failed
    assert page.evaluate('window.poseWidget().value') == '{}'
    saved, second_value = page.evaluate('''async () => {
        const first = window.serializePose(true);
        const second = window.serializePose(true);
        return Promise.all([first, second]);
    }''')
    assert second_value == saved
    state = json.loads(saved)
    assert set(state['assets']) == {'white', 'depth', 'pose'}
    assert page.evaluate('window.poseWidget().value') == saved

    state['assets']['lineart'] = '1' * 64
    legacy = json.dumps(state)
    page.evaluate('raw => window.poseNode.onConfigure({widgets_values: [raw]})', legacy)
    assert page.evaluate('window.serializePose(true)') == legacy


def test_embedded_pose_workbench_uses_the_gallery_palette(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    gallery = page.evaluate_handle("""() => {
        const gallery = document.createElement('div');
        gallery.className = 'eg-root';
        document.body.append(gallery);
        return gallery;
    }""")
    studio = page.frame_locator('#node-body iframe')
    header = studio.locator('.pose-header')
    apply = studio.locator('[data-action=apply-node]')
    playwright.expect(page.locator('.eg-root')).to_have_class('eg-root eagle-vue-default-blue')
    gallery_panel = gallery.evaluate("element => getComputedStyle(element).getPropertyValue('--eagle-vue-panel').trim()")
    assert gallery_panel == '#15171d'
    playwright.expect(header).to_have_css('background-color', 'rgb(21, 23, 29)')
    playwright.expect(apply).to_have_css('background-color', 'rgb(41, 79, 143)')

    page.evaluate("""() => {
        document.documentElement.dataset.theme = 'custom-test';
    }""")
    playwright.expect(page.locator('.eg-root')).to_have_class('eg-root')
    playwright.expect(header).to_have_css('background-color', 'rgb(26, 26, 34)')
    playwright.expect(studio.locator('#model-preset')).to_have_css('background-color', 'rgb(14, 14, 18)')
    page.evaluate("""() => {
        document.documentElement.style.setProperty('--eagle-vue-panel', '#302945');
        document.documentElement.style.setProperty('--eagle-vue-input', '#211d30');
    }""")
    playwright.expect(header).to_have_css('background-color', 'rgb(48, 41, 69)')
    playwright.expect(studio.locator('#model-preset')).to_have_css('background-color', 'rgb(33, 29, 48)')


def test_off_canvas_workbench_loads_only_when_visible(pose_page):
    page, _ = pose_page
    loads = []
    page.on('request', lambda request: loads.append(request.url) if STUDIO + 'index.html' in request.url else None)
    page.goto(ORIGIN)
    page.evaluate("""() => {
        document.querySelector('#node-body').style.transform = 'translateX(2200px)';
        window.mountNode('{}');
    }""")
    playwright.expect(page.locator('#node-body iframe')).to_have_count(1)
    page.wait_for_timeout(600)
    assert loads == []
    page.evaluate("document.querySelector('#node-body').style.transform = ''")
    apply = page.frame_locator('#node-body iframe').locator('[data-action=apply-node]')
    playwright.expect(apply).to_be_enabled(timeout=15000)
    assert len(loads) == 1


def test_connected_image_is_used_to_estimate_the_editable_pose(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    estimate = studio.locator('[data-action=detect-connected]')
    playwright.expect(estimate).to_be_visible(timeout=15000)
    playwright.expect(estimate).to_be_disabled()
    page.evaluate('window.connectReference()')
    playwright.expect(estimate).to_be_enabled()
    with page.expect_response(lambda response: response.url.endswith('/api/models/wholebody/detect')) as detected:
        estimate.click()
    assert detected.value.ok
    playwright.expect(studio.locator('#reference-status')).to_contain_text('已匹配')
    playwright.expect(studio.locator('#detection-image-name')).to_contain_text('reference.png')
    playwright.expect(studio.locator('#viewport-reference')).to_be_hidden()
    studio.locator('[data-action=outputs]').click()
    studio.locator('[data-output=json]').click()
    pose = json.loads(studio.locator('#output-data').input_value())
    assert pose['poseSource']['model'] == 'wholebody'
    assert pose['poseSource']['keypoints']['people'][0]['pose_keypoints_2d'][3:6] == [50, 27, 1]
    assert page.evaluate("window.poseNode.widgets.find(w => w.name === 'pose_state').value") == '{}'


def test_reference_and_detection_drop_zones_have_independent_effects(pose_page):
    page, _ = pose_page
    detections = []
    page.on('request', lambda request: detections.append(request.url) if request.url.endswith('/detect') else None)
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    playwright.expect(studio.locator('#reference-status')).to_contain_text('测试环境')
    reference = studio.locator('#viewport-reference')
    name = studio.locator('#detection-image-name')
    image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
    drop = '''(target, {image, name}) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([Uint8Array.from(atob(image), ch => ch.charCodeAt(0))], name, {type:'image/png'}));
        target.dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer: transfer}));
    }'''
    studio.locator('#viewport-reference-card').evaluate(drop, {'image': image, 'name': 'editor-reference.png'})
    playwright.expect(reference).to_be_visible()
    assert not detections
    playwright.expect(name).to_be_hidden()
    reference_url = reference.get_attribute('src')

    with page.expect_response(lambda response: response.url.endswith('/api/models/wholebody/detect')) as detected:
        studio.locator('#pose-canvas').evaluate(drop, {'image': image, 'name': 'pose-source.png'})
    assert detected.value.ok
    playwright.expect(studio.locator('#reference-status')).to_contain_text('已匹配')
    playwright.expect(name).to_contain_text('pose-source.png')
    playwright.expect(reference).to_have_attribute('src', reference_url)

    studio.locator('#viewport-reference-clear').click()
    playwright.expect(reference).to_be_hidden()
    playwright.expect(name).to_contain_text('pose-source.png')
    assert len(detections) == 1


def test_camera_frame_controls_match_export_dimensions(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    playwright.expect(studio.locator('[data-action=apply-node]')).to_be_enabled(timeout=15000)
    width = studio.locator('#output-width')
    height = studio.locator('#output-height')
    playwright.expect(width).to_have_value('768')
    playwright.expect(height).to_have_value('1024')
    width.fill('960')
    width.press('Enter')
    height.fill('640')
    height.press('Enter')
    frame = studio.locator('#camera-output-frame')
    playwright.expect(frame).to_be_visible()
    box = frame.bounding_box()
    assert abs(box['width'] / box['height'] - 1.5) < .02

    studio.locator('[data-action=outputs]').click()
    for mode in ('white', 'depth', 'pose'):
        studio.locator(f'[data-output={mode}]').click()
        canvas = studio.locator('#output-canvas')
        playwright.expect(canvas).to_be_visible()
        playwright.expect(canvas).to_have_attribute('width', '960')
        playwright.expect(canvas).to_have_attribute('height', '640')
    studio.locator('[data-output=json]').click()
    assert json.loads(studio.locator('#output-data').input_value())['image_size'] == [960, 640]


def test_chest_and_curved_body_presets_are_repeatable_and_undoable(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    playwright.expect(studio.locator('[data-action=apply-node]')).to_be_enabled(timeout=15000)
    size = studio.locator('#chest-volume-preset')
    chest = studio.locator('[data-body-percent=chest]')
    waist = studio.locator('[data-body=waist]')
    hips = studio.locator('[data-body=hips]')
    muscle = studio.locator('[data-body=muscle]')
    details = studio.locator('.chest-controls > summary')
    if not details.evaluate('element => element.parentElement.open'):
        details.click()
    sizes = []
    for label in ('A', 'B', 'C', 'D', 'E', 'F', 'G', 'xl'):
        size.select_option(label, timeout=5000)
        sizes.append(float(chest.input_value().rstrip('%')))
    assert all(low < high for low, high in zip(sizes, sizes[1:])), sizes
    studio.locator('#chest-shape-preset').select_option('round')
    playwright.expect(studio.locator('[data-body=chestRoundness]')).to_have_value('1.68')
    studio.locator('#chest-shape-preset').select_option('natural')

    lift = studio.locator('[data-body=chestLift]')
    old_lift = lift.input_value()
    studio.locator('#chest-shape-preset').select_option('upper')
    assert float(lift.input_value()) > float(old_lift)
    chosen_chest = chest.input_value()
    studio.locator('[data-action=curved-body]').click()
    assert float(waist.input_value()) < .5 < float(hips.input_value())
    assert float(muscle.input_value()) < .5
    assert chest.input_value() == chosen_chest
    studio.locator('[data-action=undo]').click()
    assert float(waist.input_value()) == .5 == float(hips.input_value())


def test_white_output_background_is_independent_and_reopens(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    apply = studio.locator('[data-action=apply-node]')
    playwright.expect(apply).to_be_enabled(timeout=15000)
    picker = studio.locator('#white-output-background')
    playwright.expect(picker).to_have_value('#4a5054')
    picker.fill('#d18a57')

    studio.locator('[data-action=outputs]').click()
    canvas = studio.locator('#output-canvas')
    for mode, expected in (('white', [209, 138, 87, 255]), ('depth', [0, 0, 0, 255]), ('pose', [0, 0, 0, 255])):
        studio.locator(f'[data-output={mode}]').click()
        playwright.expect(canvas).to_be_visible()
        pixel = canvas.evaluate('canvas => Array.from(canvas.getContext("2d").getImageData(0,0,1,1).data)')
        assert pixel == expected, (mode, pixel)
    studio.locator('[data-output=json]').click()
    pose = json.loads(studio.locator('#output-data').input_value())
    assert pose['whiteBackground'] == '#d18a57'
    page.evaluate('raw => window.mountNode(raw)', json.dumps({'pose': pose}))
    playwright.expect(apply).to_be_enabled(timeout=15000)
    playwright.expect(picker).to_have_value('#d18a57')


def test_chest_profile_controls_keep_custom_settings_after_preset_and_reopen(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    apply = studio.locator('[data-action=apply-node]')
    playwright.expect(apply).to_be_enabled(timeout=15000)
    body_details = studio.locator('.chest-controls')
    body_details.evaluate('details => { details.open = true; }')

    def slider(key):
        return studio.locator(f'[data-body={key}]')

    def set_slider(key, value):
        slider(key).evaluate("""(input, value) => {
          input.value = value;
          input.dispatchEvent(new Event('input', {bubbles: true}));
          input.dispatchEvent(new Event('change', {bubbles: true}));
        }""", value)

    controls = {'chestLift': .64, 'chestRoundness': 1.17, 'chestInward': .42}
    studio.locator('#chest-volume-preset').select_option('G')
    for key, value in controls.items():
        set_slider(key, value)
    studio.locator('[data-action=outputs]').click()
    studio.locator('[data-output=json]').click()
    pose = json.loads(studio.locator('#output-data').input_value())
    assert pose['body']['chest'] == 2.66
    assert {key: pose['body'][key] for key in controls} == controls

    page.evaluate('raw => window.mountNode(raw)', json.dumps({'pose': pose}))
    playwright.expect(apply).to_be_enabled(timeout=15000)
    for key, value in controls.items():
        playwright.expect(slider(key)).to_have_value(str(value))


def test_camera_aspect_lock_links_both_fields_and_reopens(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    apply = studio.locator('[data-action=apply-node]')
    playwright.expect(apply).to_be_enabled(timeout=15000)
    lock = studio.locator('#output-ratio-lock')
    width = studio.locator('#output-width')
    height = studio.locator('#output-height')
    lock.click()
    playwright.expect(lock).to_have_attribute('aria-pressed', 'true')
    width.fill('960')
    width.press('Enter')
    playwright.expect(height).to_have_value('1280')
    height.fill('640')
    height.press('Enter')
    playwright.expect(width).to_have_value('480')
    studio.locator('[data-action=outputs]').click()
    studio.locator('[data-output=json]').click()
    pose = json.loads(studio.locator('#output-data').input_value())
    page.evaluate('state => window.mountNode(state)', json.dumps({'pose': pose}))
    playwright.expect(apply).to_be_enabled(timeout=15000)
    playwright.expect(lock).to_have_attribute('aria-pressed', 'true')
    playwright.expect(width).to_have_value('480')
    playwright.expect(height).to_have_value('640')
    lock.click()
    width.fill('720')
    width.press('Enter')
    playwright.expect(height).to_have_value('640')


def test_public_model_catalog_has_only_available_builtin_figures(pose_page):
    page, _ = pose_page
    requested = []
    page.on('request', lambda request: requested.append(urlsplit(request.url).path))
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    playwright.expect(studio.locator('[data-action=apply-node]')).to_be_enabled(timeout=15000)
    values = studio.locator('#model-preset option').evaluate_all('options => options.map(option => option.value)')
    assert {'human', 'quaternius', 'segments', 'linked-mesh'} <= set(values)
    assert EXTENSION + 'lib/eagle-pose-fbx.mjs' in requested
    playwright.expect(studio.locator('#model-preset')).to_have_value('human')
    studio.locator('#model-preset').select_option('segments')
    playwright.expect(studio.locator('#body-shape')).to_be_hidden()
    studio.locator('#model-preset').select_option('human')
    assert not {'modular-female', 'modular-male', 'modular-petite', 'sprout'} & set(values)
    assert not [path for path in requested if '/assets/modular-' in path]
    playwright.expect(studio.locator('#body-shape')).to_be_visible()


def test_segments_remain_available_if_the_builtin_meshes_fail(pose_page):
    page, _ = pose_page
    page.route(ORIGIN + STUDIO + 'human-model.js', lambda route: route.fulfill(
        body="""export const heightRange = [.7, 1.3], legLengthRange = [.75, 1.25], torsoWidthRange = [0, 1.15];
        export async function createHumanModel() { throw new Error('mesh missing'); }""",
        content_type='text/javascript'))
    page.route(ORIGIN + STUDIO + 'assets/quaternius-mannequin.glb', lambda route: route.fulfill(status=404))
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    playwright.expect(studio.locator('[data-action=apply-node]')).to_be_enabled(timeout=15000)
    playwright.expect(studio.locator('#model-preset')).to_have_value('segments')
    playwright.expect(studio.locator('#retry-human-model')).to_be_visible()


@pytest.mark.parametrize('retired_model', ['modular-female', 'modular-male', 'modular-petite', 'sprout'])
def test_saved_modular_pose_reopens_on_cc0_adult_without_loading_removed_assets(pose_page, retired_model):
    page, _ = pose_page
    requested, missing = [], []
    page.on('request', lambda request: requested.append(urlsplit(request.url).path))
    page.on('response', lambda response: missing.append(urlsplit(response.url).path) if response.status == 404 else None)
    page.goto(ORIGIN)
    pose = {'schema': 'eagle-pose', 'version': 1, 'model': retired_model,
            'angles': {'leftElbow': [37, 0, 0]}, 'image_size': [960, 1280]}
    page.evaluate('raw => window.mountNode(raw)', json.dumps({'pose': pose}))
    studio = page.frame_locator('#node-body iframe')
    playwright.expect(studio.locator('[data-action=apply-node]')).to_be_enabled(timeout=15000)
    playwright.expect(studio.locator('#model-preset')).to_have_value('human')
    select_left_elbow(studio)
    playwright.expect(studio.locator('[data-axis-value=x]')).to_have_value('37')
    playwright.expect(studio.locator('#body-shape')).to_be_visible()
    studio.locator('[data-action=outputs]').click()
    studio.locator('[data-output=json]').click()
    restored = json.loads(studio.locator('#output-data').input_value())
    assert restored['model'] == 'human'
    assert restored['angles']['leftElbow'][0] == 37
    assert not [path for path in requested if '/assets/modular-' in path]
    assert not missing


@pytest.mark.skipif(not (ROOT / 'prototypes/eagle-pose-studio/assets/local-models/r2-bar-power.glb').is_file(),
                    reason='Optional user-imported local model is not distributed')
def test_power_body_and_separate_undergarments_survive_node_restore(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    studio = page.frame_locator('#node-body iframe')
    playwright.expect(studio.locator('[data-action=apply-node]')).to_be_enabled(timeout=15000)
    studio.locator('#model-preset').select_option('r2-bar-power')
    shapes = studio.locator('#model-shape-fields [data-model-shape]')
    playwright.expect(shapes).to_have_count(7)
    wardrobe = studio.locator('#model-garment-fields [data-model-garment]')
    playwright.expect(wardrobe).to_have_count(7)
    top = studio.locator('[data-model-garment=bikiniTop]')
    bottom = studio.locator('[data-model-garment=bikiniBottom]')
    playwright.expect(top).to_be_checked()
    playwright.expect(bottom).to_be_checked()
    studio.locator('[data-model-garment=jacket]').uncheck()
    studio.locator('[data-power-body-preset=hourglass]').click()

    def output_image(kind):
        studio.locator('[data-action=outputs]').click()
        studio.locator(f'[data-output={kind}]').click()
        image = studio.locator('#output-canvas').evaluate('(canvas) => canvas.toDataURL()')
        studio.locator('[data-action=close-output]').click()
        return image

    dressed = output_image('white')
    top.uncheck()
    playwright.expect(bottom).to_be_checked()
    top_hidden = output_image('white')
    assert top_hidden != dressed
    bottom.uncheck()
    assert output_image('white') != top_hidden

    for checkbox in wardrobe.all():
        checkbox.uncheck()
    studio.locator('[data-action=outputs]').click()
    studio.locator('[data-output=json]').click()
    pose = json.loads(studio.locator('#output-data').input_value())
    appearance = pose['modelAppearance']['r2-bar-power']
    assert appearance['waist'] == 86 and appearance['bs'] == .6
    assert not any(appearance[key] for key in (
        'jacket', 'shorts', 'collar', 'socks', 'shoes', 'bikiniTop', 'bikiniBottom',
    ))

    page.evaluate('raw => window.mountNode(raw)', json.dumps({'pose': pose}))
    playwright.expect(studio.locator('[data-power-body-preset=hourglass]')).to_have_attribute('aria-pressed', 'true')
    playwright.expect(wardrobe).to_have_count(7)
    playwright.expect(studio.locator('#model-garment-fields input:checked')).to_have_count(0)


def test_inline_pose_preserves_drafts_fullscreen_and_applied_assets(pose_page):
    page, uploads = pose_page
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(ORIGIN)
    page.evaluate("window.mountNode('{}')")
    frame_selector = "#node-body [data-v-app] iframe"
    playwright.expect(page.locator(frame_selector)).to_be_visible(timeout=3000)
    studio = page.frame_locator(frame_selector)
    apply = studio.locator("[data-action=apply-node]")
    playwright.expect(apply).to_be_enabled(timeout=15000)
    select_left_elbow(studio)
    angle = studio.locator("[data-axis-value=x]")
    initial_angle = angle.input_value()
    angle.fill("37")
    angle.press("Tab")
    raw_state = "window.poseNode.widgets[0].value"
    assert page.evaluate(raw_state) == "{}"

    page.evaluate("""() => {
        const container = document.querySelector('#node-body');
        const widget = container.firstElementChild;
        const wrapper = document.createElement('div');
        wrapper.style.height = '100%';
        container.append(wrapper);
        wrapper.append(widget);
    }""")
    playwright.expect(apply).to_be_enabled(timeout=15000)
    select_left_elbow(studio)
    playwright.expect(angle).to_have_value("37")

    studio.locator("html").evaluate("el => { el.requestFullscreen = async () => { throw new Error('Denied'); }; }")
    fullscreen = studio.locator("[data-action=fullscreen]")
    fullscreen.click()
    playwright.expect(fullscreen).to_have_attribute("aria-pressed", "true")
    expanded = page.locator(".eagle-pose-node-root:popover-open")
    playwright.expect(expanded).to_be_visible()
    assert expanded.bounding_box() == {"x": 12, "y": 12, "width": 1296, "height": 926}
    playwright.expect(angle).to_have_value("37")
    fullscreen.click()
    playwright.expect(fullscreen).to_have_attribute("aria-pressed", "false")
    playwright.expect(expanded).to_have_count(0)

    # The editor displays integer degrees, while the joint limit solver stores a full rotation.
    studio.locator('[data-action=outputs]').click()
    studio.locator('[data-output=json]').click()
    committed_elbow = json.loads(studio.locator('#output-data').input_value())['angles']['leftElbow']
    assert round(committed_elbow[0]) == 37
    studio.locator('[data-action=close-output]').click()
    apply.click()
    playwright.expect(studio.locator("#toast")).to_contain_text("503")
    assert page.evaluate(raw_state) == "{}"
    apply.click()
    expected_assets = {"white", "depth", "pose"}
    page.wait_for_function(f"Object.keys(JSON.parse({raw_state}).assets || {{}}).length === {len(expected_assets)}")
    playwright.expect(apply).to_be_enabled()
    saved = page.evaluate(raw_state)
    value = json.loads(saved)
    assert value["pose"]["angles"]["leftElbow"] == committed_elbow
    assert value["pose"]["light_rig"]["schema"] == "eagle-lighting"
    assert value["pose"]["universal_layout"]["schema"] == "eagle-layout"
    assert value["pose"]["moss_layout"]["bbox_format"] == "yxyx"
    assert set(value["assets"]) == expected_assets
    assert set(value["assets"].values()) <= uploads
    playwright.expect(page.locator(frame_selector)).to_be_visible()

    page.evaluate("value => window.mountNode(value)", saved)
    playwright.expect(apply).to_be_enabled(timeout=15000)
    select_left_elbow(studio)
    playwright.expect(angle).to_have_value("37")
    value["pose"]["angles"]["leftElbow"][0] = 52
    page.evaluate("value => window.poseNode.onConfigure({widgets_values: [value]})", json.dumps(value))
    playwright.expect(angle).to_have_value("52")
    page.evaluate("window.poseNode.onConfigure({widgets_values: ['{}']})")
    playwright.expect(angle).to_have_value(initial_angle)
    page.evaluate("window.poseNode.onRemoved()")
    playwright.expect(page.locator(frame_selector)).to_have_count(0)
    assert not errors, errors

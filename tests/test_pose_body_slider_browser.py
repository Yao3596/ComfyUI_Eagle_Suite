"""Verify that real pose controls apply the latest body edits once per frame."""

from pathlib import Path
import gzip
from urllib.parse import urlsplit

import pytest


playwright = pytest.importorskip("playwright.sync_api")
STUDIO = Path(__file__).resolve().parents[1] / "prototypes" / "eagle-pose-studio"
ORIGIN = "http://pose-slider.test"
HOST = """<!doctype html>
<script>
window.addEventListener('message', event => {
    if (event.origin !== location.origin) return;
    if (event.data.type === 'eagle-pose:ready') {
        event.source.postMessage({type:'eagle-pose:init', pose:null}, location.origin);
    }
    if (event.data.type === 'eagle-pose:apply') {
        window.appliedBody = event.data.pose.body;
        event.source.postMessage({type:'eagle-pose:saved'}, location.origin);
    }
});
</script>
<iframe src="/index.html?embed=1" style="width:1160px;height:830px"></iframe>
"""
RIG = """
export * from './rig.js?instrumented=1';
import {createPoseScene as create} from './rig.js?instrumented=1';
export async function createPoseScene(...args) {
    const scene = await create(...args);
    const setState = scene.setState;
    window.referenceState = scene.getState;
    window.bodyUpdates = [];
    scene.setState = state => {
        if (state.body && Object.keys(state).length === 1) bodyUpdates.push({...state.body});
        return setState(state);
    };
    return scene;
}
"""
SEND = """(changes, finish) => {
    for (const [key, value] of changes) {
        const control = document.querySelector(`input[data-body=${key}][type=range]`);
        control.value = String(value);
        control.dispatchEvent(new Event('input'));
    }
    if (finish) document.querySelector('input[data-body=height][type=range]').dispatchEvent(new Event(finish));
}"""


@pytest.fixture
def workbench():
    def serve(route):
        url = urlsplit(route.request.url)
        if url.path == "/":
            return route.fulfill(body=HOST, content_type="text/html")
        if url.path == "/rig.js" and not url.query:
            return route.fulfill(body=RIG, content_type="text/javascript")
        if url.path == "/extensions/ComfyUI_Eagle_Suite/lib/eagle-pose-fbx.mjs":
            return route.fulfill(path=STUDIO.parents[1] / "web/lib/eagle-pose-fbx.mjs", content_type="text/javascript")
        if url.path == "/api/models/status":
            return route.fulfill(json={"models": {}})
        path = STUDIO / url.path.lstrip("/")
        if not path.is_file():
            if path.name == 'eagle-human-adult-v1.mesh':
                packed = path.with_name('eagle-human-adult-v1.bin.gz')
                if packed.is_file():
                    return route.fulfill(body=gzip.decompress(packed.read_bytes()), content_type='application/vnd.eagle.pose-mesh')
            return route.fulfill(status=404)
        types = {".js": "text/javascript", ".html": "text/html; charset=utf-8", ".css": "text/css"}
        return route.fulfill(path=path, content_type=types.get(path.suffix, "application/octet-stream"))

    with playwright.sync_playwright() as runtime:
        candidates = (runtime.chromium.executable_path, "C:/Program Files/Google/Chrome/Application/chrome.exe",
                      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")
        executable = next((path for path in candidates if Path(path).is_file()), None)
        if not executable:
            pytest.skip("Chromium is required for the body slider test")
        browser = runtime.chromium.launch(executable_path=executable, headless=True,
                                          args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        try:
            page = browser.new_page(viewport={"width": 1320, "height": 950})
            page.route(f"{ORIGIN}/**", serve)
            page.goto(ORIGIN)
            editor = page.frame_locator("iframe")
            playwright.expect(editor.locator('[data-action="apply-node"]')).to_be_enabled(timeout=30000)
            frame = page.frame(url=f"{ORIGIN}/index.html?embed=1")
            assert frame is not None
            yield page, frame, editor
        finally:
            browser.close()


def test_body_sliders_merge_latest_values_and_keep_one_undo(workbench):
    _, frame, editor = workbench
    controls = [["height", 1.05], ["weight", .60], ["height", 1.16], ["weight", .74]]
    stats = frame.evaluate(f"""async controls => {{
        ({SEND})(controls);
        const immediate = bodyUpdates.length;
        await new Promise(requestAnimationFrame);
        return {{immediate, updates: bodyUpdates, body: referenceState().body}};
    }}""", controls)
    assert stats["immediate"] == 0
    assert stats["updates"] == [{"height": 1.16, "weight": .74}]
    assert stats["body"]["height"] == 1.16 and stats["body"]["weight"] == .74

    frame.evaluate(f"(finish) => ({SEND})([], finish)", "change")
    undo = editor.locator('[data-action="undo"]')
    undo.click()
    assert frame.evaluate("referenceState().body.height") == 1
    assert frame.evaluate("referenceState().body.weight") == .5
    playwright.expect(undo).to_be_disabled()
    editor.locator('[data-action="redo"]').click()
    assert frame.evaluate("referenceState().body.height") == 1.16
    assert frame.evaluate("referenceState().body.weight") == .74


def test_body_slider_final_events_and_apply_flush_before_the_next_frame(workbench):
    page, frame, editor = workbench
    for event, final in (("change", 1.07), ("blur", 1.11), ("pointercancel", 1.14)):
        values = frame.evaluate(f"""([event, final]) => {{
            bodyUpdates.length = 0;
            ({SEND})([['height', 1.24], ['height', final]], event);
            return [bodyUpdates, referenceState().body.height];
        }}""", [event, final])
        assert values == [[{"height": final}], final]

    body = frame.evaluate(f"""() => {{
        ({SEND})([['height', 1.18], ['weight', .77]]);
        document.querySelector('[data-action=apply-node]').click();
        return referenceState().body;
    }}""")
    assert body["height"] == 1.18 and body["weight"] == .77
    page.wait_for_function("window.appliedBody?.height === 1.18 && window.appliedBody?.weight === .77")
    playwright.expect(editor.locator('[data-action="apply-node"]')).to_be_enabled()


def test_changing_a_number_or_a_camera_slider_still_applies_synchronously(workbench):
    _, frame, editor = workbench
    height = editor.locator('[data-body-percent="height"]')
    height.fill("112%")
    height.press("Enter")
    assert frame.evaluate("referenceState().body.height") == 1.12
    playwright.expect(height).to_have_value("112%")
    state = frame.evaluate("""() => {
        const number = document.querySelector('[data-body-value=chest]');
        number.value = '0.67'; number.dispatchEvent(new Event('change'));
        const fov = document.querySelector('[data-setting=fov]');
        fov.value = '42'; fov.dispatchEvent(new Event('input'));
        return referenceState();
    }""")
    assert state["body"]["chest"] == .67
    assert state["camera"]["fov"] == 42

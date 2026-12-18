"""Native ComfyUI overlay integration: no-reference grading and queued model apply."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import re
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, install_fixture
from check_review_color_live_browser import definitions, emit_review, bind_live_fixture, request_at, respond, preview
from check_review_color_reference_browser import ORIGIN, create_gate
from check_review_image_preview import draw_image


def editor_definitions():
    result = definitions()
    gate = result['EagleReviewGate']
    for name in ('图像编辑设置', '编辑请求'):
        gate['input']['optional'][name] = ['STRING', {'default': '', 'multiline': False}]
        gate['input_order']['optional'].append(name)
    gate['input']['optional']['upscale_model'] = ['UPSCALE_MODEL', {'lazy': True}]
    gate['input_order']['optional'].append('upscale_model')
    return result


def run(browser, frontend, modern):
    context = browser.new_context(viewport={'width': 1700, 'height': 1050})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    install_fixture(page, ORIGIN, modern, False, 'legacy', frontend)
    page.route(re.compile(r'/(?:api/)?extensions$'), lambda route: route.fulfill(json=[EAGLE_PREFIX + 'js/review_gate.js']))
    page.route(re.compile(r'/(?:api/)?object_info$'), lambda route: route.fulfill(json=editor_definitions()))
    held = []
    block_upscaled = [True]
    def image_response(route):
        filename = parse_qs(urlsplit(route.request.url).query).get('filename', [''])[0]
        if filename == 'upscaled.png' and block_upscaled[0]:
            held.append(route)
        else:
            route.fulfill(content_type='image/png', body=draw_image('#7843be', (80, 56)))
    page.route(re.compile(r'/(?:api/)?view\?'), image_response)
    page.route(re.compile(r'/(?:api/)?models/upscale_models$'), lambda route: route.fulfill(json=['test_x2.pth']))
    try:
        page.goto(ORIGIN, wait_until='domcontentloaded', timeout=60000)
        page.wait_for_function('!!window.LiteGraph?.registered_node_types?.EagleReviewGate', timeout=60000)
        ids = create_gate(page)
        bind_live_fixture(page, ids)
        emit_review(page, ids, 'pending', candidate_id='image-editor-candidate', node_id=str(ids['gateId']),
                    revision=0, strength=0, method='Lab 颜色匹配', color_adjustable=False,
                    editor_adjustable=True, ready=True, token='initial-token', images=[preview('initial.png')])
        panel = page.locator('.eg-review')
        approve = panel.get_by_role('button', name='继续下游')
        launch = panel.get_by_role('button', name='调色 / 模型放大', exact=True)
        launch.click()
        dialog = page.get_by_role('dialog', name='图像调色与放大')
        expect(dialog).to_be_visible()
        expect(dialog.get_by_label('启用调色', exact=True)).not_to_be_checked()
        expect(dialog.get_by_label('启用模型放大', exact=True)).not_to_be_checked()
        dialog.get_by_label('启用调色', exact=True).check()
        dialog.get_by_label('曝光', exact=True).evaluate("el => {el.value='1';el.dispatchEvent(new Event('input',{bubbles:true}));}")
        first = request_at(page, 0)
        assert first['editor']['enabled'] and first['editor']['exposure'] == 1
        assert first['editor']['upscale']['enabled'] is False
        respond(page, 0, first, 'grade-token', ['grade.png'])
        expect(dialog.locator('.eg-image-editor__stage img[data-review-image="b"]')).to_have_attribute('src', re.compile('grade.png'))
        dialog.get_by_role('button', name='应用并关闭', exact=True).click()
        committed = request_at(page, 1)
        respond(page, 1, committed, 'committed-token', ['committed.png'])
        expect(dialog).not_to_be_visible()
        expect(approve).to_be_enabled()
        assert page.evaluate('window.reviewApprovals.length') == 0

        launch.click()
        dialog.get_by_label('曝光', exact=True).evaluate("el => {el.value='2';el.dispatchEvent(new Event('input',{bubbles:true}));}")
        draft = request_at(page, 2)
        respond(page, 2, draft, 'draft-token', ['draft.png'])
        expect(dialog.locator('.eg-image-editor__stage img[data-review-image="b"]')).to_have_attribute('src', re.compile('draft.png'))
        dialog.get_by_role('button', name='取消', exact=True).click()
        restored = request_at(page, 3)
        assert restored['editor']['exposure'] == 1
        respond(page, 3, restored, 'restored-token', ['restored.png'])
        expect(dialog).not_to_be_visible()
        saved = page.evaluate("""({gateId}) => JSON.parse(window.comfyAPI.app.app.graph.getNodeById(gateId).widgets.find(w=>w.name==='图像编辑设置').value)""", ids)
        assert saved['enabled'] and saved['exposure'] == 1

        launch.click()
        dialog.get_by_label('启用模型放大', exact=True).check()
        expect(dialog.get_by_label('本地放大模型', exact=True)).to_have_value('test_x2.pth')
        dialog.get_by_role('button', name='应用并关闭', exact=True).click()
        upscale_preview = request_at(page, 4)
        assert upscale_preview['editor']['upscale']['enabled']
        respond(page, 4, upscale_preview, '', ['pre-upscale.png'], ready=False, upscale_pending=True)
        expect(dialog).not_to_be_visible()
        page.wait_for_function('window.reviewApprovals.length === 1')
        queued = page.evaluate('window.reviewApprovals[0]')
        assert queued['targets'] == [str(ids['gateId'])], queued
        action = json.loads(queued['inputs']['编辑请求'])
        assert action['candidate_id'] == 'image-editor-candidate'
        assert action['editor']['upscale']['enabled'] and action['editor']['upscale']['model'] == 'test_x2.pth'
        expect(approve).to_be_disabled()
        page.evaluate("window.comfyAPI.api.api.dispatchCustomEvent('execution_error', {node_id:'unrelated-job-node'})")
        assert page.evaluate("({gateId}) => window.comfyAPI.app.app.graph.getNodeById(gateId)._eagleReviewView.editorApplying", ids)
        emit_review(page, ids, 'pending', edit_applied=True, candidate_id='image-editor-candidate',
                    node_id=str(ids['gateId']), revision=action['revision'], strength=0, method='Lab 颜色匹配',
                    editor=action['editor'], ready=True, editor_adjustable=True, token='model-token',
                    images=[preview('upscaled.png')])
        page.wait_for_function("document.querySelector('.eg-review__status').textContent.includes('正在加载确认预览')")
        expect(approve).to_be_disabled()
        page.wait_for_timeout(50)
        assert held, 'The full-resolution result must still be decoding'
        block_upscaled[0] = False
        for route in held:
            route.fulfill(content_type='image/png', body=draw_image('#7843be', (80, 56)))
        expect(approve).to_be_enabled()
        expect(panel.locator('img[alt="最终图像"]')).to_have_attribute('src', re.compile('upscaled.png'))
        expect(launch).to_be_enabled()
        assert page.evaluate("({gateId}) => window.comfyAPI.app.app.graph.getNodeById(gateId)._eagleReviewView.previousCandidate", ids) is None
        assert not errors, errors
        print(('Nodes 2' if modern else 'Classic') + ': no-reference grading, cancel restore and cached model action PASS', flush=True)
    finally:
        context.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--frontend-dir', type=Path, required=True)
    args = parser.parse_args()
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel='chrome', headless=True) as browser:
            for modern in (True, False):
                run(browser, args.frontend_dir, modern)

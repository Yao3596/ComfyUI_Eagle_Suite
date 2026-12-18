"""Edit completed and bypass results in native renderers without a real queue."""
import argparse
from pathlib import Path
import re

from playwright.sync_api import expect, sync_playwright
from check_gallery_browser_layout import EAGLE_PREFIX, install_fixture
from check_review_image_editor_integration import editor_definitions
from check_review_color_live_browser import (
    emit_review, bind_live_fixture, preview, adjust, METHODS, request_at, respond,
)
from check_review_color_reference_browser import ORIGIN, create_gate, set_reference, STRENGTH
from check_review_image_preview import draw_image


def run(browser, frontend, modern):
    context = browser.new_context(viewport={'width': 1700, 'height': 1050})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    install_fixture(page, ORIGIN, modern, False, 'legacy', frontend)
    page.route(re.compile(r'/(?:api/)?extensions$'), lambda route: route.fulfill(json=[EAGLE_PREFIX+'js/review_gate.js']))
    page.route(re.compile(r'/(?:api/)?object_info$'), lambda route: route.fulfill(json=editor_definitions()))
    page.route(re.compile(r'/(?:api/)?view\?'), lambda route: route.fulfill(content_type='image/png', body=draw_image('#886644', (80, 56))))
    page.route(re.compile(r'/(?:api/)?models/upscale_models$'), lambda route: route.fulfill(json=[]))
    try:
        page.goto(ORIGIN, wait_until='domcontentloaded')
        page.wait_for_function('!!window.LiteGraph?.registered_node_types?.EagleReviewGate')
        ids = create_gate(page)
        set_reference(page, ids, True)
        bind_live_fixture(page, ids)
        panel = page.locator('.eg-review')
        launch = panel.get_by_role('button', name='调色 / 模型放大', exact=True)
        index = 0
        for number, state in enumerate(('completed', 'bypass')):
            candidate_id = str(number + 1) * 32
            data = dict(candidate_id=candidate_id, node_id=str(ids['gateId']), token='initial',
                        strength=0, method=METHODS[0], revision=0, editor_adjustable=True,
                        images=[preview('result.png')], original_images=[preview('original.png')],
                        reference_images=[preview('reference.png')], editor={'enabled': False})
            emit_review(page, ids, 'pending', **data)
            if state == 'bypass':
                emit_review(page, ids, 'bypass', **{**data, 'token': ''})
            else:
                emit_review(page, ids, 'completed')
            adjust(page, ids, STRENGTH, .65)
            match = request_at(page, index)
            assert match['candidate_id'] == candidate_id and match['strength'] == .65
            respond(page, index, match, 'matched', ['matched.png'])
            index += 1
            expect(panel.locator('img[alt="最终图像"]')).to_have_attribute('src', re.compile('matched.png'))
            expect(panel.get_by_role('button', name='继续下游', exact=True)).to_be_enabled()

            launch.click()
            dialog = page.get_by_role('dialog', name='图像调色与放大')
            expect(dialog).to_be_visible()
            dialog.get_by_label('启用调色', exact=True).check()
            dialog.get_by_label('曝光', exact=True).evaluate("el => {el.value='1.5';el.dispatchEvent(new Event('input',{bubbles:true}));}")
            grade = request_at(page, index)
            assert grade['editor']['enabled'] and grade['editor']['exposure'] == 1.5
            respond(page, index, grade, 'graded', ['graded.png'])
            index += 1
            expect(dialog.locator('img[data-review-image="b"]')).to_have_attribute('src', re.compile('graded.png'))
            dialog.get_by_role('button', name='应用并关闭', exact=True).click()
            committed = request_at(page, index)
            respond(page, index, committed, 'committed', ['committed.png'])
            index += 1
            expect(dialog).not_to_be_visible()
            expect(panel.get_by_role('button', name='继续下游', exact=True)).to_be_enabled()
            assert page.evaluate('window.reviewApprovals.length') == 0, 'grading never queues generation or saves'

        # Disconnecting a comparison must not destroy independent grading.
        set_reference(page, ids, False)
        candidate = page.evaluate('({gateId}) => window.comfyAPI.app.app.graph.getNodeById(gateId)._eagleReviewView.candidate', ids)
        assert candidate['id'] == '2' * 32 and candidate['referenceChanged']
        launch.click()
        dialog.get_by_label('曝光', exact=True).evaluate("el => {el.value='2';el.dispatchEvent(new Event('input',{bubbles:true}));}")
        independent = request_at(page, index)
        assert independent['strength'] == 0, 'a changed reference must never silently reuse stale reference pixels'
        respond(page, index, independent, 'independent', ['independent.png'])
        index += 1
        expect(dialog.locator('img[data-review-image="b"]')).to_have_attribute('src', re.compile('independent.png'))
        dialog.get_by_role('button', name='应用并关闭', exact=True).click()
        final = request_at(page, index)
        respond(page, index, final, 'final', ['final.png'])
        expect(dialog).not_to_be_visible()
        assert not errors, errors
        assert page.evaluate('window.reviewApprovals.length') == 0
        print(('Nodes 2.0' if modern else 'Classic') + ': retained completed/bypass matching, grading, reference disconnect and zero queue PASS', flush=True)
    finally:
        context.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend-dir', type=Path, required=True)
    args = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel='chrome', headless=True) as browser:
        for modern in (False, True):
            run(browser, args.frontend_dir, modern)

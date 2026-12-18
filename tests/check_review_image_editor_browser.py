"""Exercise the review editor's native dialog without a ComfyUI queue."""
import json
import argparse
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "web/js/review_image_editor.js"


def main(screenshot=None):
    assert MODULE.exists(), "Missing full-screen review image editor module"
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome", headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        page.route("http://editor.test/review_image_editor.js", lambda route: route.fulfill(
            content_type="text/javascript", body=MODULE.read_text(encoding="utf-8")))
        page.route("http://editor.test/", lambda route: route.fulfill(
            content_type="text/html; charset=utf-8", body="<html><head><meta charset='utf-8'></head><body><button id='launch'>打开调色</button></body></html>"))
        page.goto("http://editor.test/")
        page.evaluate("""async () => {
            const {createReviewImageEditor} = await import('/review_image_editor.js');
            const svg = color => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><rect width="400" height="600" fill="${color}"/></svg>`);
            window.editorCalls = {previews: [], applied: [], closed: []};
            window.editorState = {imageUrl: svg('#8855aa'), referenceUrl: svg('#553377'), editable: true, externalModel: false, recipe: {enabled: false}};
            window.editor = createReviewImageEditor({
                getState: () => window.editorState,
                loadModels: async () => ['RealESRGAN_x4.pth', 'test_x2.safetensors'],
                onPreview: async (recipe, options) => {
                    window.editorCalls.previews.push({recipe: structuredClone(recipe), restore: !!options.restore});
                    return {imageUrl: svg(recipe.enabled ? '#aa77cc' : '#8855aa'), summary: '实际校正预览'};
                },
                onApply: async recipe => {window.editorCalls.applied.push(structuredClone(recipe));},
                onClose: result => window.editorCalls.closed.push(result.applied),
            });
            document.querySelector('#launch').onclick = () => window.editor.open();
        }""")
        page.get_by_role("button", name="打开调色", exact=True).click()
        dialog = page.get_by_role("dialog", name="图像调色与放大")
        expect(dialog).to_be_visible()
        expect(page.get_by_label("启用调色", exact=True)).not_to_be_checked()
        expect(page.get_by_label("曝光", exact=True)).to_be_disabled()
        expect(page.get_by_label("启用模型放大", exact=True)).not_to_be_checked()
        page.get_by_label("启用调色", exact=True).check()
        page.get_by_label("曝光", exact=True).evaluate("el => {el.value='1';el.dispatchEvent(new Event('input',{bubbles:true}));}")
        page.wait_for_function("window.editorCalls.previews.length === 1")
        assert page.evaluate("window.editorCalls.previews[0].recipe.exposure") == 1
        curves = page.get_by_role("img", name="颜色曲线编辑区")
        box = curves.bounding_box()
        page.mouse.dblclick(box["x"] + box["width"] * .4, box["y"] + box["height"] * .35)
        page.wait_for_function("window.editorCalls.previews.length === 2")
        assert len(page.evaluate("window.editorCalls.previews.at(-1).recipe.curves.master")) == 3
        if screenshot:
            screenshot.parent.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(screenshot))
        page.get_by_role("button", name="取消", exact=True).click()
        expect(dialog).not_to_be_visible()
        assert page.evaluate("window.editorCalls.previews.at(-1).restore") is True
        assert page.evaluate("window.editorCalls.previews.at(-1).recipe.enabled") is False
        assert page.evaluate("window.editorCalls.applied.length") == 0

        page.get_by_role("button", name="打开调色", exact=True).click()
        page.get_by_label("启用模型放大", exact=True).check()
        expect(page.get_by_label("本地放大模型", exact=True)).to_have_value("RealESRGAN_x4.pth")
        before = page.evaluate("window.editorCalls.previews.length")
        page.get_by_label("放大倍率", exact=True).fill("3")
        page.wait_for_timeout(180)
        assert page.evaluate("window.editorCalls.previews.length") == before, "Model controls must not trigger a model run"
        expect(page.get_by_label("模型来源", exact=True).locator('option[value="external"]')).to_have_js_property("disabled", True)
        page.get_by_role("button", name="应用并关闭", exact=True).click()
        expect(dialog).not_to_be_visible()
        assert page.evaluate("window.editorCalls.applied.length") == 1
        assert page.evaluate("window.editorCalls.applied[0].upscale.enabled") is True
        assert page.evaluate("window.editorCalls.applied[0].upscale.factor") == 3

        page.evaluate("window.editorState.editable=false")
        page.get_by_role("button", name="打开调色", exact=True).click()
        page.get_by_label("启用调色", exact=True).check()
        page.wait_for_timeout(180)
        assert page.evaluate("window.editorCalls.previews.length") == before
        expect(dialog.get_by_text("本轮已结束，修改将在下次运行生效", exact=True).first).to_be_visible()
        page.keyboard.press("Escape")
        expect(dialog).not_to_be_visible()

        page.evaluate("""async () => {
            window.editor.dispose();
            const {createReviewImageEditor} = await import('/review_image_editor.js');
            window.editorState.editable = true;
            window.heldPreviews = [];
            window.editor = createReviewImageEditor({
                getState: () => window.editorState,
                loadModels: async () => [],
                onPreview: (recipe, options) => new Promise(resolve => window.heldPreviews.push({recipe,options,resolve})),
            });
            document.querySelector('#launch').onclick = () => window.editor.open();
        }""")
        page.get_by_role("button", name="打开调色", exact=True).click()
        page.get_by_label("启用调色", exact=True).check()
        page.wait_for_function("window.heldPreviews.length === 1")
        page.get_by_label("曝光", exact=True).evaluate("el => {el.value='.5';el.dispatchEvent(new Event('input',{bubbles:true}));}")
        page.wait_for_function("window.heldPreviews.length === 2")
        page.evaluate("window.heldPreviews[1].resolve({imageUrl:window.editorState.imageUrl, summary:'latest color'})")
        expect(dialog.get_by_text("latest color", exact=True)).to_be_visible()
        page.evaluate("window.heldPreviews[0].resolve({imageUrl:window.editorState.referenceUrl, summary:'stale color'})")
        page.wait_for_timeout(50)
        expect(dialog.get_by_text("stale color", exact=True)).not_to_be_visible()
        # Reset the controls to their original values before the reset preview
        # runs: cancel must still restore pixels committed by earlier requests.
        page.get_by_label("启用调色", exact=True).uncheck()
        page.get_by_role("button", name="取消", exact=True).click()
        page.wait_for_function("window.heldPreviews.length === 3")
        assert page.evaluate("window.heldPreviews[2].options.restore") is True
        page.evaluate("window.heldPreviews[2].resolve({imageUrl:window.editorState.imageUrl, summary:'restored'})")
        expect(dialog).not_to_be_visible()
        page.evaluate("window.editor.dispose()")
        print(json.dumps({"dialog": "passed", "preview_cancel_curves": "passed", "upscale_explicit_only": "passed", "completed_state": "passed", "stale_response_and_reset_cancel": "passed"}))
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--screenshot", type=Path)
    main(parser.parse_args().screenshot)

"""Exercise multi-image masking and view-only rotation using local browser fixtures."""

import argparse
import io
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from PIL import Image
from playwright.sync_api import sync_playwright

from check_image_mask_editor import multipart
from check_image_mask_large_save import open_editor, save, position
from check_image_mask_viewport import WEB, mount, snapshot, source_png


def empty_editor(browser, web):
    page = browser.new_page()
    mount(page, web, (400, 300))
    files = {}

    def upload(route):
        name, folder, data = multipart(route.request)
        files[name] = data
        route.fulfill(json={"name": name, "subfolder": folder, "type": "input"})

    def load(route):
        name = parse_qs(urlparse(route.request.url).query)["filename"][0]
        route.fulfill(content_type="image/png", body=files[name])

    page.route("**/upload/image", upload)
    page.route("**/view?*", load)
    page.evaluate("""async () => {
        const {api} = await import('/scripts/api.js');
        api.fetchApi = (path, options) => fetch(path, options);
        node.inputs[0].link = null;
        node.onWidgetChanged("image","","",view.sourceWidget);
        if (view.ready) throw new Error("Expected empty node");
    }""")
    page.locator("input[type=file]").first.set_input_files([
        {"name": name, "mimeType": "image/png", "buffer": source_png(size)}
        for name, size in [("base.png", (400, 300)), ("second.png", (512, 256)), ("third.png", (300, 500))]
    ])
    page.evaluate("view.importing")
    assert page.evaluate("view.base.naturalWidth === 400 && view.filename === 'base.png'")
    rows = page.locator(".eime-layer-row")
    assert rows.count() == 2, page.locator(".eime-status").inner_text()
    assert not page.get_by_label("透明区转遮罩").is_checked()
    assert page.evaluate("view.planes.style.backgroundColor") == "rgb(255, 255, 255)"
    assert page.evaluate("view.surface.contexts.mask.getImageData(0,0,1,1).data[3]") == 0
    page.get_by_label("PNG 背景颜色").evaluate("""input => {
        input.value = '#13ac82';
        input.dispatchEvent(new Event('change', { bubbles:true }));
    }""")
    assert page.evaluate("view.planes.style.backgroundColor") == "rgb(19, 172, 130)"
    assert page.evaluate("JSON.parse(view.adjustmentsWidget.value).png_background") == "#13ac82"
    page.get_by_label("透明区转遮罩").check()
    assert page.evaluate("view.surface.contexts.mask.getImageData(0,0,1,1).data[3]") == 255
    page.get_by_label("透明区转遮罩").uncheck()
    assert page.evaluate("view.surface.contexts.mask.getImageData(0,0,1,1).data[3]") == 0
    assert page.evaluate("view.planes.style.backgroundColor") == "rgb(19, 172, 130)"
    manifest = save(page)
    assert "mask" not in manifest and len(files) == 3
    assert [layer["name"] for layer in manifest["overlays"]] == ["second.png", "third.png"]
    page.close()
    print("Empty canvas multi-import, white PNG background, color change and opt-in alpha mask PASS")


def run(browser, web):
    files = {}
    page = open_editor(browser, web, files)
    page.set_default_timeout(4000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)[:200]))
    def control(label):
        return page.get_by_role("button", name=label, exact=True)
    stage = page.locator(".eime-stage")
    stage.hover()
    page.keyboard.press("r")
    assert page.evaluate("view.turn === 90 && view.adjustments.rotation === 0")
    assert page.locator(".eime-viewbar").bounding_box()["y"] >= stage.bounding_box()["y"] + stage.bounding_box()["height"] - 1
    assert int(page.get_by_label("笔刷大小", exact=True).get_attribute("max")) > 512
    # Normalized screen coordinates (.75,.25) become (.25,.25) on the source.
    rect = page.locator(".eime-picture").bounding_box()
    page.mouse.click(rect["x"] + .75*rect["width"], rect["y"] + .25*rect["height"])
    page.wait_for_function("!view.activation && !view.pointer")
    assert page.evaluate("view.surface.contexts.mask.getImageData(1050,575,1,1).data[3] > 240")
    page.keyboard.press("Shift+r")
    assert page.evaluate("view.turn === 0")
    await_drop = """async () => {
        const transfer = new DataTransfer();
        const canvas = document.createElement('canvas');
        canvas.width=420;canvas.height=230;
        const ctx=canvas.getContext('2d');
        for(const color of ['red','blue']) {
            ctx.fillStyle=color;ctx.fillRect(0,0,420,230);
            const blob=await new Promise(done=>canvas.toBlob(done));
            transfer.items.add(new File([blob],color+'.png',{type:'image/png'}));
        }
        view.stage.dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true}));
        await view.importing;
    }"""
    page.evaluate(await_drop)
    assert page.evaluate("view.base.naturalWidth === 4200")
    assert page.locator(".eime-layer-row").count() == 2, page.locator(".eime-status").inner_text()
    rows = page.locator(".eime-layer-row")
    assert rows.first.locator("span").inner_text() == "blue.png"
    a, b = rows.first.bounding_box(), rows.last.bounding_box()
    page.mouse.move(a["x"]+30, a["y"]+10)
    page.mouse.down()
    page.mouse.move(b["x"]+30, b["y"]+b["height"]-3, steps=5)
    assert rows.last.get_attribute("data-drop") == "after"
    page.mouse.up()
    assert rows.first.locator("span").inner_text() == "red.png"
    assert [item["name"] for item in save(page)["overlays"]] == ["blue.png", "red.png"]
    control("撤销").click()
    assert rows.first.locator("span").inner_text() == "blue.png"
    page.mouse.move(b["x"]+30, b["y"]+10)
    page.mouse.down()
    page.mouse.move(a["x"]+30, a["y"]+3, steps=4)
    assert rows.first.get_attribute("data-drop") == "before"
    page.mouse.up()
    assert rows.first.locator("span").inner_text() == "red.png"
    control("锁定").click()
    assert rows.first.get_attribute("data-movable") is None
    control("撤销").click()
    control("撤销").click()
    assert rows.first.locator("span").inner_text() == "blue.png"
    control("隐藏局部").click()
    page.evaluate("view.size.set(256)")
    page.mouse.click(*position(page, 2100, 1150))
    alpha = """() => [...document.querySelectorAll('.eime-overlays canvas')].map(c=>
        [c.getContext('2d').getImageData(210,115,1,1).data[3],c.getContext('2d').getImageData(5,5,1,1).data[3]])"""
    assert page.evaluate(alpha) == [[255,255],[0,255]], page.evaluate(alpha)
    control("反相蒙版").click()
    assert page.evaluate(alpha) == [[255,255],[255,0]]
    control("撤销").click()
    assert page.evaluate(alpha) == [[255,255],[0,255]]
    control("重做").click()
    control("选择").click()
    page.mouse.move(*position(page, 2100, 1150))
    page.mouse.down()
    page.mouse.move(*position(page, 2310, 1265), steps=3)
    page.mouse.up()
    angle=page.get_by_label("图层旋转角度")
    angle.fill("90")
    angle.press("Tab")
    first = save(page)
    assert len(first["overlays"]) == 2 and "mask" in first
    top = first["overlays"][1]
    assert top["rotation"] == 90 and top["inverted"] and abs(top["x"]-210)<20, top
    assert top["mask"] in files and top["image"] in files
    with Image.open(io.BytesIO(files[top["mask"]])) as mask:
        assert mask.size == (420,230) and mask.getpixel((210,115))[3] == 255
    assert snapshot(page)["alpha"] == 0
    count = len(files)
    control("反相蒙版").click()
    second = save(page)
    assert not second["overlays"][1]["inverted"] and len(files) == count
    assert not errors, errors
    page.close()
    page = open_editor(browser, web, files, second)
    page.wait_for_function("document.querySelectorAll('.eime-overlays canvas').length===2",timeout=4500)
    assert page.evaluate(alpha) == [[255,255],[0,255]]
    control("图层").click()
    page.wait_for_function("!!view.surface")
    control("恢复局部").click()
    page.mouse.click(*position(page,2310,1265))
    assert page.evaluate(alpha) == [[255,255],[255,255]]
    control("撤销").click()
    assert page.evaluate(alpha) == [[255,255],[0,255]]
    control("选择").click()
    control("等比缩放").click()
    width = page.get_by_label("图层宽", exact=True)
    width.fill("2100")
    width.press("Tab")
    control("隐藏局部").click()
    page.mouse.move(*position(page, 1800, 1150))
    tip = page.locator(".eime-cursor")
    assert tip.evaluate("el => el.style.transform.includes('rotate(90deg)') && Math.abs(el.offsetWidth*2-el.offsetHeight)<2")
    page.close()
    files[second["overlays"][0]["image"]] = b"unavailable"
    page = open_editor(browser, web, files, second)
    recover = control("移除失效图层")
    recover.wait_for(state="visible", timeout=4000)
    recover.click()
    page.wait_for_function("!view.overlays.loading && !view.overlays.failed.size")
    assert page.evaluate("JSON.parse(view.layersWidget.value).overlays") == second["overlays"][1:]
    assert page.evaluate(alpha) == [[0,255]]
    page.close()
    print("Drag reorder, lock, masks, inversion, history, transform, save/reload and recovery PASS")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-dir", type=Path, default=WEB)
    args = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        empty_editor(browser, args.web_dir)
        run(browser, args.web_dir)

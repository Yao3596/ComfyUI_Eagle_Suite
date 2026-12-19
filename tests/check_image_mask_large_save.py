"""Round-trip full-resolution mask and paint PNGs through an isolated Chrome editor."""

import argparse
import io
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

from check_image_mask_editor import multipart
from check_image_mask_viewport import WEB, mount


SIZE = (4200, 2300)
PAINT = (3180, 620)
EXTRA = (4140, 2240)


def open_editor(browser, web, files, manifest=None):
    page = browser.new_page()
    mount(page, web, SIZE)

    def upload(route):
        name, folder, data = multipart(route.request)
        assert folder == "eagle_image_editor"
        files[f"{folder}/{name}"] = data
        route.fulfill(json={"name": name, "subfolder": folder, "type": "input"})

    def load(route):
        query = parse_qs(urlparse(route.request.url).query)
        if query["type"][0] != "input":
            return route.fallback()
        path = query["subfolder"][0] + "/" + query["filename"][0]
        route.fulfill(content_type="image/png", body=files[path])

    page.route("**/upload/image", upload)
    page.route("**/view?*", load)
    page.evaluate("""async manifest => {
        const {api} = await import('/scripts/api.js');
        api.fetchApi = (path, options) => fetch(path, options);
        if (manifest) {
            const widget = view.layersWidget;
            widget.value = JSON.stringify(manifest);
            node.onWidgetChanged(widget.name, widget.value, '', widget);
            await Promise.all(Object.values(view.saved).filter(image => image.src).map(image => image.decode()));
        }
    }""", manifest)
    page.wait_for_function("view.ready")
    return page


def position(page, x, y):
    rect = page.locator(".eime-picture").bounding_box()
    return (rect["x"] + x * rect["width"] / SIZE[0], rect["y"] + y * rect["height"] / SIZE[1])


def save(page):
    return page.evaluate("""async () => {
        if (view.save.disabled) throw new Error('No changes to save');
        view.save.click();
        await view.saving;
        return JSON.parse(view.layersWidget.value);
    }""")


def read_layer(data):
    with Image.open(io.BytesIO(data)) as image:
        assert image.format == "PNG" and image.size == SIZE and image.mode == "RGBA", (
            image.format, image.size, image.mode)
        return image.copy()


def run(browser, web):
    files = {}
    page = open_editor(browser, web, files)
    page.get_by_label("透明区转遮罩").check()
    page.mouse.move(*position(page, 1728, 1024))
    page.mouse.down()
    page.mouse.move(*position(page, 2112, 1024), steps=4)
    # Deliver the last 256 source pixels only on release, without a matching pointermove.
    page.evaluate("""([clientX, clientY]) => {
        view.stage.dispatchEvent(new PointerEvent('pointerup', {
            pointerId: view.pointer.id, pointerType: 'mouse', clientX, clientY, bubbles: true
        }));
    }""", position(page, 2368, 1024))
    page.mouse.up()
    page.mouse.click(*position(page, *EXTRA))
    page.wait_for_function("!view.activation && !view.pointer")
    page.keyboard.press("Control+z")
    page.keyboard.press("Control+z")
    page.keyboard.press("Control+y")
    page.keyboard.press("x")
    page.evaluate("view.color.value = '#19a76d'")
    page.mouse.click(*position(page, *PAINT))
    page.keyboard.press("i")
    page.get_by_label("取色来源").select_option("paint")
    page.mouse.click(*position(page, *PAINT))
    assert page.locator(".eime-status").inner_text().endswith("#19A76D")
    first = save(page)
    assert len(files) == 2
    mask = read_layer(files[first["mask"]]).getchannel("A")
    assert mask.crop((0, 0, 256, 1)).tobytes() == bytes(reversed(range(256))), "Source alpha changed"
    assert mask.crop((1728, 1020, 2369, 1029)).getextrema() == (255, 255), "Gap at tile edge or release"
    assert mask.getpixel(EXTRA) == mask.getpixel(PAINT) == 0, "Undo or layer isolation failed"
    paint = read_layer(files[first["paint"]])
    assert paint.getpixel(PAINT) == (25, 167, 109, 255)
    assert paint.getpixel((2048, 1024))[3] == 0
    page.close()

    # A fresh page has no draft to fall back to if reloading the uploaded layers fails.
    page = open_editor(browser, web, files, first)
    page.mouse.click(*position(page, *EXTRA))
    page.wait_for_function("!view.activation && !view.pointer")
    second = save(page)
    assert len(files) == 3 and second["paint"] == first["paint"] and second["mask"] != first["mask"]
    edited = read_layer(files[second["mask"]]).getchannel("A")
    assert edited.getpixel(EXTRA) == 255, "The new stroke in the partial edge tile was lost"
    left, top, right, bottom = ImageChops.difference(mask, edited).getbbox()
    assert left >= 4096 and top >= 2200 and right < SIZE[0] and bottom < SIZE[1], "Old mask changed"
    page.close()
    print(f"{SIZE[0]}x{SIZE[1]} PNG size, source alpha, end point, tile edges, undo/redo, picker and reload PASS")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-dir", type=Path, default=WEB)
    args = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        run(browser, args.web_dir)


if __name__ == "__main__":
    main()

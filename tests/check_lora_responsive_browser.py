"""Check LoRA gallery resizing in Chrome with the installed ComfyUI frontend."""

import argparse
import json
from pathlib import Path
import re
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import install_fixture


THUMBNAILS = [(96, 96), (72, 96), (144, 96), (24, 96), (384, 96)]


def serve_thumbnail(route):
    query = parse_qs(urlsplit(route.request.url).query)
    index = int(query["id"][0])
    if index >= len(THUMBNAILS):
        return route.fallback()
    width, height = THUMBNAILS[index]
    route.fulfill(content_type="image/svg+xml", body=(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}">'
        '<rect width="100%" height="100%" fill="dodgerblue"/></svg>'
    ))


def wait_for_thumbnails(page):
    page.wait_for_function("""sizes => {
        const images = [...document.querySelectorAll('.lg-grid .lg-img')];
        return sizes.every(([width, height], i) =>
            images[i]?.naturalWidth === width && images[i]?.naturalHeight === height);
    }""", arg=THUMBNAILS)
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def set_gallery_geometry(page, width, scale):
    page.evaluate("""([width, scale]) => {
        const {canvas, graph} = window.comfyAPI.app.app;
        graph._nodes[0].setSize([width, 720]);
        canvas.ds.scale = scale;
        canvas.ds.offset = [20, 30];
        canvas.setDirty(true, true);
    }""", [width, scale])
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def measure_gallery(page):
    return page.locator(".lg-grid").evaluate("""(grid, previewCount) => {
        const cards = [...grid.querySelectorAll('.lg-card')];
        const firstRowTop = cards[0].getBoundingClientRect().top;
        const previews = cards.slice(0, previewCount).map(card => {
            const box = card.querySelector('.lg-img-box').getBoundingClientRect();
            const image = card.querySelector('.lg-img');
            return {
                aspect: Number((box.width / box.height).toFixed(3)),
                fit: getComputedStyle(image).objectFit,
            };
        });
        return {
            width: grid.clientWidth,
            scrollWidth: grid.scrollWidth,
            columns: cards.filter(card => Math.abs(card.getBoundingClientRect().top - firstRowTop) < 1).length,
            previews,
        };
    }""", len(THUMBNAILS))


def check_narrow_navigation(page):
    folder_search = page.locator(".lg-folder-srch")
    folder_search.fill("Test folder 9")
    page.get_by_text("Test folder 9", exact=True).wait_for()
    folder_search.clear()

    picker = page.locator(".lg-quick-toggle")
    picker.click()
    page.locator(".lg-quick-search").fill("Test LoRA 4")
    model = page.locator(".lg-quick-model").filter(has_text="Test LoRA 4")
    selected = page.locator(".lg-sel-item").filter(has_text="Test LoRA 4")
    model.click()
    selected.wait_for()
    picker.click()
    collapse = page.locator(".lg-collapse-btn")
    collapse.click()
    page.locator(".lg-selected-full .lg-sel-name").filter(has_text="Test LoRA 4").wait_for()
    collapse.click()
    picker.click()
    model.dblclick()
    selected.wait_for(state="detached")
    picker.click()


def resize_sidebar(page):
    set_gallery_geometry(page, 1100, 0.65)
    wait_for_thumbnails(page)
    before = measure_gallery(page)
    handle = page.locator(".lg-resizer").bounding_box()
    assert handle, "Folder pane splitter missing"
    x = handle["x"] + handle["width"] / 2
    y = handle["y"] + 48
    page.mouse.move(x, y)
    page.mouse.down()
    try:
        page.mouse.move(x + before["width"] - 225, y, steps=14)
    finally:
        page.mouse.up()
    return before, measure_gallery(page)


def run_case(browser, base_url, frontend, modern):
    mode = "nodes2" if modern else "classic"
    context = browser.new_context(viewport={"width": 1800, "height": 1100})
    page = context.new_page()
    page.set_default_timeout(10000)
    page_errors = []
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.add_init_script("localStorage.setItem('eagle_lora_auto_preview', '0')")
    install_fixture(page, base_url, modern, False, "legacy", frontend)
    page.route(re.compile(r"/lora_gallery/thumbnail\?"), serve_thumbnail)
    page.route("**/lora_gallery/quick_list", lambda route: route.fulfill(json={
        "success": True,
        "items": [{"id": "4", "name": "Test LoRA 4", "fileName": "test4.safetensors"}],
    }))
    try:
        page.goto(base_url, wait_until="domcontentloaded", timeout=45000)
        page.wait_for_function("""() => Boolean(window.comfyAPI?.app?.app?.graph &&
            window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode)""", timeout=45000)
        page.evaluate("""() => {
            const {graph} = window.comfyAPI.app.app;
            graph.clear();
            const node = window.LiteGraph.createNode('EagleLoraGalleryNode');
            node.pos = [10, 80];
            graph.add(node);
            node.widgets.find(widget => widget.name === 'selection_data').value = JSON.stringify({
                selections: [{id: '0', name: 'Test LoRA 0', weight: 1, enabled: true}]
            });
            node._eagleRestoreUiState?.();
        }""")
        set_gallery_geometry(page, 960, 0.8)
        page.locator(".lg-card").first.wait_for()
        page.locator(".lg-sel-item").first.wait_for()
        wait_for_thumbnails(page)

        sizes = []
        for scale in (1, 0.65):
            for width in (1100, 650, 420):
                set_gallery_geometry(page, width, scale)
                sizes.append({"nodeWidth": width, "zoom": scale, **measure_gallery(page)})
        check_narrow_navigation(page)
        split = resize_sidebar(page)
        print(json.dumps({"mode": mode, "geometry": sizes, "sidebarDrag": split}), flush=True)
        assert not page_errors, page_errors
        return sizes, split
    finally:
        context.close()


def assert_gallery_geometry(sizes, split):
    for wide, medium, narrow in (sizes[:3], sizes[3:]):
        assert wide["width"] > medium["width"] > narrow["width"], sizes
        assert wide["columns"] > medium["columns"] > narrow["columns"] == 1, sizes
    before, after = split
    assert before["width"] > after["width"] and 1 <= after["columns"] < before["columns"], split
    for size in [*sizes, *split]:
        assert size["scrollWidth"] <= size["width"] + 1, size
        expected = (1, 0.75, 1.5, 2 / 3, 1.5)
        assert len(size["previews"]) == len(expected), size
        for preview, aspect in zip(size["previews"], expected):
            assert abs(preview["aspect"] - aspect) < 0.02, (aspect, preview, size)
        assert all(preview["fit"] == "contain" for preview in size["previews"][-2:]), size
    assert [size["columns"] for size in sizes[:3]] == [size["columns"] for size in sizes[3:]], sizes


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8189")
    parser.add_argument("--frontend-dir", type=Path, required=True, help="Path to the installed frontend's static directory")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            geometries = [run_case(browser, args.base_url, args.frontend_dir, modern) for modern in (True, False)]
    for sizes, split in geometries:
        assert_gallery_geometry(sizes, split)

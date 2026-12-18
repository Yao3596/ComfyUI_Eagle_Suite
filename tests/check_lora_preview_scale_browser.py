"""Exercise per-node LoRA preview size controls in native ComfyUI Chrome."""

import argparse
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import install_fixture
from check_lora_responsive_browser import serve_thumbnail


BASE_URL = "http://127.0.0.1:8189"
PROPERTY = "eagle_lora_preview_scale"


def create_nodes(page):
    page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_function("""() => Boolean(window.comfyAPI?.app?.app?.graph &&
        window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode)""", timeout=60000)
    return page.evaluate("""() => {
        const {canvas, graph} = window.comfyAPI.app.app;
        graph.clear();
        const ids = [10, 1140].map(x => {
            const node = window.LiteGraph.createNode('EagleLoraGalleryNode');
            node.pos = [x, 80];
            graph.add(node);
            node.setSize([1100, 720]);
            return node.id;
        });
        canvas.ds.scale = 0.72;
        canvas.ds.offset = [20, 30];
        canvas.setDirty(true, true);
        return ids;
    }""")


def measure_grid(gallery):
    return gallery.locator(".lg-grid").evaluate("""grid => {
        const cards = [...grid.querySelectorAll('.lg-card')];
        const first = cards[0];
        const top = first.getBoundingClientRect().top;
        return {
            width: first.offsetWidth,
            columns: cards.filter(card => Math.abs(card.getBoundingClientRect().top - top) < 1).length,
            previews: cards.slice(0, 3).map(card => {
                const preview = card.querySelector('.lg-img-box').getBoundingClientRect();
                return Number((preview.width / preview.height).toFixed(2));
            }),
        };
    }""")


def wait_for_images(page):
    page.wait_for_function("""() => {
        const grids = [...document.querySelectorAll('.lg-grid')];
        return grids.length === 2 && grids.every(grid => {
            const images = grid.querySelectorAll('.lg-img');
            return [96, 72, 144].every((width, i) => images[i]?.naturalWidth === width);
        });
    }""")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def drag_larger(page, slider, gallery, initial):
    box = slider.bounding_box()
    assert box, "Preview-size slider is missing"
    y = box["y"] + box["height"] / 2
    page.mouse.move(box["x"] + box["width"] * 0.28, y)
    page.mouse.down()
    try:
        page.mouse.move(box["x"] + box["width"] * 0.97, y, steps=12)
        value = int(slider.input_value())
        assert value >= 165, value
        larger = measure_grid(gallery)
        assert larger["width"] > initial["width"] and larger["columns"] < initial["columns"], (initial, larger)
        assert larger["previews"] == initial["previews"] == [1, 0.75, 1.5], (initial, larger)
        return value, larger
    finally:
        page.mouse.up()


def serialized_scales(page, ids):
    return page.evaluate("""([ids, key]) => {
        const nodes = window.comfyAPI.app.app.graph.serialize().nodes;
        return ids.map(id => nodes.find(node => String(node.id) === String(id)).properties?.[key] ?? 100);
    }""", [ids, PROPERTY])


def canvas_state(page, ids):
    return page.evaluate("""ids => {
        const {canvas, graph} = window.comfyAPI.app.app;
        return {
            camera: [canvas.ds.scale, ...canvas.ds.offset],
            positions: ids.map(id => [...graph.getNodeById(id).pos]),
        };
    }""", ids)


def run_case(browser, frontend, modern):
    mode = "nodes2" if modern else "classic"
    context = browser.new_context(viewport={"width": 1800, "height": 1100})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("localStorage.setItem('eagle_lora_auto_preview', '0')")
    install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
    page.route(re.compile(r"/lora_gallery/thumbnail\?"), serve_thumbnail)
    try:
        ids = create_nodes(page)
        galleries = page.locator(".lg-root")
        first, second = galleries.nth(0), galleries.nth(1)
        slider = first.locator(".lg-preview-scale-range")
        second_slider = second.locator(".lg-preview-scale-range")
        expect(slider).to_be_visible(timeout=10000)
        expect(second_slider).to_be_visible(timeout=10000)
        for attribute, value in (("type", "range"), ("min", "70"), ("max", "180"), ("step", "5")):
            expect(slider).to_have_attribute(attribute, value)
        expect(slider).to_have_value("100")
        expect(second_slider).to_have_value("100")
        expect(first.locator(".lg-preview-scale-value")).to_have_text("100%")
        wait_for_images(page)

        original = measure_grid(first)
        original_second = measure_grid(second)
        camera_and_positions = canvas_state(page, ids)
        value, larger = drag_larger(page, slider, first, original)
        assert canvas_state(page, ids) == camera_and_positions
        expect(first.locator(".lg-preview-scale-value")).to_have_text(f"{value}%")
        expect(second_slider).to_have_value("100")
        assert measure_grid(second) == original_second

        second_slider.press("Home")
        expect(second_slider).to_have_value("70")
        expect(second.locator(".lg-preview-scale-value")).to_have_text("70%")
        smaller = measure_grid(second)
        assert smaller["width"] < original_second["width"] and smaller["columns"] > original_second["columns"], (original_second, smaller)
        assert smaller["previews"] == original_second["previews"]
        expect(slider).to_have_value(str(value))
        stored = serialized_scales(page, ids)
        assert stored == [value, 70], stored

        collapse = first.locator(".lg-collapse-btn")
        collapse.click()
        expect(slider).to_have_count(0)
        collapse.click()
        expect(slider).to_have_value(str(value))
        wait_for_images(page)
        assert measure_grid(first) == larger

        page.evaluate("""async () => {
            const app = window.comfyAPI.app.app;
            await app.loadGraphData(app.graph.serialize());
            app.canvas.ds.scale = 0.72;
            app.canvas.ds.offset = [20, 30];
            app.canvas.setDirty(true, true);
        }""")
        expect(slider).to_have_value(str(value), timeout=10000)
        expect(second_slider).to_have_value("70", timeout=10000)
        wait_for_images(page)
        assert measure_grid(first) == larger
        assert measure_grid(second) == smaller

        first.locator(".lg-preview-scale-reset").click()
        expect(slider).to_have_value("100")
        expect(first.locator(".lg-preview-scale-value")).to_have_text("100%")
        expect(second_slider).to_have_value("70")
        assert measure_grid(first) == original
        assert measure_grid(second) == smaller
        assert serialized_scales(page, ids) == [100, 70]
        assert not errors, errors
        print(f"{mode} preview scale 70% / 100% / {value}% passed with save and reload", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True, help="Path to the installed frontend's static directory")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (True, False):
                run_case(browser, args.frontend_dir, modern)

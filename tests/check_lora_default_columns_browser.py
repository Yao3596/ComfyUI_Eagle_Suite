"""Check the LoRA gallery's default four columns and retained size preference."""
import argparse
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from check_gallery_browser_layout import install_fixture
from check_lora_responsive_browser import serve_thumbnail
from check_lora_preview_scale_browser import BASE_URL, PROPERTY, measure_grid


def run_case(browser, frontend, modern):
    context = browser.new_context(viewport={"width": 1650, "height": 1100})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("localStorage.setItem('eagle_lora_auto_preview', '0')")
    install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
    page.route(re.compile(r"/lora_gallery/thumbnail\?"), serve_thumbnail)
    try:
        page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("!!window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode", timeout=60000)
        node_id = page.evaluate("""() => {
            const app=window.comfyAPI.app.app;app.graph.clear();
            const node=window.LiteGraph.createNode('EagleLoraGalleryNode');node.pos=[30,80];app.graph.add(node);
            app.canvas.ds.scale=.85;app.canvas.ds.offset=[20,25];app.canvas.setDirty(true,true);return node.id;
        }""")
        gallery = page.locator(".lg-root")
        slider = gallery.locator(".lg-preview-scale-range")
        expect(slider).to_have_value("100")
        expect(gallery.locator(".lg-card")).to_have_count(40)
        page.wait_for_function("[...document.querySelectorAll('.lg-grid .lg-img')].slice(0,3).every(image=>image.complete&&image.naturalWidth>0)")
        page.wait_for_timeout(100)
        normal = measure_grid(gallery)
        assert normal["columns"] == 4, ("new node must start with four columns at 100%", normal)

        page.evaluate("""id=>{
            const app=window.comfyAPI.app.app,node=app.graph.getNodeById(id);node.setSize([1100,720]);node.onResize?.([1100,720]);app.canvas.setDirty(true,true);
        }""", node_id)
        page.wait_for_timeout(80)
        wider = measure_grid(gallery)
        assert wider["columns"] == 4, ("normal-width node should retain four default columns", wider)
        slider.press("End")
        expect(slider).to_have_value("180")
        large = measure_grid(gallery)
        assert large["columns"] < wider["columns"] and large["width"] > wider["width"], (wider, large)
        slider.press("Home")
        expect(slider).to_have_value("70")
        small = measure_grid(gallery)
        assert small["columns"] > wider["columns"] and small["width"] < wider["width"], (wider, small)

        slider.evaluate("element=>{element.value='140';element.dispatchEvent(new Event('input',{bubbles:true}));element.dispatchEvent(new Event('change',{bubbles:true}));}")
        expect(slider).to_have_value("140")
        selected_size = measure_grid(gallery)
        serialized = page.evaluate("""() => window.comfyAPI.app.app.graph.serialize()""")
        saved = next(node for node in serialized["nodes"] if str(node["id"]) == str(node_id))
        assert saved["properties"][PROPERTY] == 140
        await_reload = page.evaluate("""async workflow=>{
            const app=window.comfyAPI.app.app;await app.loadGraphData(workflow);app.canvas.ds.scale=.85;app.canvas.ds.offset=[20,25];app.canvas.setDirty(true,true);return true;
        }""", serialized)
        assert await_reload
        expect(slider).to_have_value("140")
        expect(gallery.locator(".lg-card")).to_have_count(40)
        page.wait_for_function("[...document.querySelectorAll('.lg-grid .lg-img')].slice(0,3).every(image=>image.complete&&image.naturalWidth>0)")
        page.wait_for_timeout(80)
        assert measure_grid(gallery) == selected_size, "opening an existing workflow must preserve the user's size setting"
        gallery.locator(".lg-preview-scale-reset").click()
        expect(slider).to_have_value("100")
        assert measure_grid(gallery)["columns"] == 4
        assert not errors, errors
        print(("Nodes 2.0" if modern else "Classic") + ": default four columns at 100%, adjustable density and saved 140% restored", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    args = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        for modern in (False, True):
            run_case(browser, args.frontend_dir, modern)

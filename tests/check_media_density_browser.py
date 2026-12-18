"""Native media density, per-node persistence and small inline list posters."""
import argparse
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright
from check_gallery_media_rows_browser import ORIGIN, fixture, preview


ITEMS = [{"id": str(index), "name": f"Media {index}", "path": f"C:/fixture-mixed/{index}.{'mp4' if index == 1 else 'png'}",
          "rel": f"{index}.{'mp4' if index == 1 else 'png'}", "size": 12345,
          "type": "video" if index == 1 else "image"} for index in range(120)]


def column_count(grid):
    return grid.evaluate("""grid => {
        const cards = [...grid.querySelectorAll('.umb-card')];
        const top = cards[0]?.getBoundingClientRect().top;
        return cards.filter(card => Math.abs(card.getBoundingClientRect().top - top) < 1).length;
    }""")


def set_scale(slider, value):
    slider.evaluate("(slider,value)=>{slider.value=value;slider.dispatchEvent(new Event('input',{bubbles:true}));slider.dispatchEvent(new Event('change',{bubbles:true}));}", str(value))


def run_case(browser, frontend, modern):
    context = browser.new_context(viewport={"width": 1600, "height": 1150})
    page = context.new_page()
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    fixture(page, modern, frontend)
    png = preview(96, 128, "#4d7cb0")
    page.route(re.compile(r"/unified_media_browser/list$"), lambda route: route.fulfill(json={
        "success": True, "items": ITEMS, "total": len(ITEMS), "offset": 0, "has_more": False}))
    def thumbnail(route):
        query = parse_qs(urlsplit(route.request.url).query)
        requests.append((query["path"][0], int(query["size"][0])))
        route.fulfill(content_type="image/png", body=png)
    page.route(re.compile(r"/unified_media_browser/thumbnail\?"), thumbnail)
    try:
        page.goto(ORIGIN, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("!!window.LiteGraph?.registered_node_types?.UnifiedMediaBrowser", timeout=60000)
        node_id = page.evaluate("""() => {
            const app=window.comfyAPI.app.app; app.graph.clear();
            const node=window.LiteGraph.createNode('UnifiedMediaBrowser');node.pos=[50,60];app.graph.add(node);
            node.setSize([1100,920]);node.onResize?.([1100,920]);
            node.widgets.find(widget=>widget.name==='directory').value='C:/fixture-mixed';
            node._umbApp.reloadStateFromNode();
            app.canvas.ds.scale=.8;app.canvas.ds.offset=[0,0];app.canvas.setDirty(true,true);
            window.mediaDensityNodeId=node.id;return node.id;
        }""")
        root, grid = page.locator(".umb-root"), page.locator(".umb-grid")
        expect(grid.locator(".umb-card")).to_have_count(len(ITEMS), timeout=30000)
        slider = root.locator('input[type="range"]')
        expect(slider).to_have_count(1, timeout=2500)
        expect(slider).to_have_attribute("min", "70")
        expect(slider).to_have_attribute("max", "180")
        expect(slider).to_have_attribute("step", "5")
        expect(slider).to_have_value("100")
        assert column_count(grid) == 4, ("default density", column_count(grid))
        set_scale(slider, 70)
        page.wait_for_timeout(100)
        assert column_count(grid) > 4, ("smaller posters should add columns", column_count(grid))
        set_scale(slider, 180)
        page.wait_for_timeout(100)
        assert 1 < column_count(grid) < 4, ("larger posters should reduce columns", column_count(grid))
        assert page.evaluate("id=>window.comfyAPI.app.app.graph.getNodeById(id).properties.eagle_media_preview_scale", node_id) == 180
        assert page.evaluate("""async()=>{const other=window.LiteGraph.createNode('UnifiedMediaBrowser');
            await new Promise(resolve=>setTimeout(resolve,0));
            const value=other._umbApp.container.querySelector('input[type=range]')?.value;
            other.onRemoved?.();return value;}""") == "100", "density must remain per-node"
        saved = page.evaluate("()=>window.comfyAPI.app.app.graph.serialize()")
        assert saved["nodes"][0]["properties"]["eagle_media_preview_scale"] == 180
        page.evaluate("async saved=>await window.comfyAPI.app.app.loadGraphData(saved)", saved)
        expect(slider).to_have_value("180", timeout=10000)
        expect(grid.locator(".umb-card")).to_have_count(len(ITEMS), timeout=10000)
        root.locator('[data-action="reset-preview-scale"]').click()
        expect(slider).to_have_value("100")
        assert column_count(grid) == 4, ("reset density", column_count(grid), grid.evaluate("grid=>({width:grid.clientWidth,style:getComputedStyle(grid).gridTemplateColumns,scale:getComputedStyle(grid).getPropertyValue('--umb-card-scale')})"), page.evaluate("id=>Array.from(window.comfyAPI.app.app.graph.getNodeById(id).size)", node_id))
        for width, expected in ((650, 3), (540, 2)):
            page.evaluate("""({id,width})=>{const app=window.comfyAPI.app.app,node=app.graph.getNodeById(id);
                node.setSize([width,920]);node.onResize?.([width,920]);app.canvas.setDirty(true,true);}
            """, {"id": node_id, "width": width})
            page.wait_for_timeout(120)
            assert column_count(grid) == expected, ("responsive width", width, expected, column_count(grid), grid.evaluate("grid=>({width:grid.clientWidth,columns:getComputedStyle(grid).gridTemplateColumns})"))
        page.evaluate("""id=>{const app=window.comfyAPI.app.app,node=app.graph.getNodeById(id);
            node.setSize([1100,920]);node.onResize?.([1100,920]);app.canvas.setDirty(true,true);}
        """, node_id)
        root.locator('[data-action="view-mode"]').click()
        rows = grid.locator(".umb-list-row")
        expect(rows).to_have_count(len(ITEMS))
        posters = rows.locator("img")
        expect(posters).to_have_count(len(ITEMS))
        poster_data = posters.evaluate_all("""images=>images.map(image=>({loading:image.loading,decoding:image.decoding,
            width:image.getBoundingClientRect().width/(window.comfyAPI.app.app.canvas.ds.scale||1),
            height:image.getBoundingClientRect().height/(window.comfyAPI.app.app.canvas.ds.scale||1),src:image.getAttribute('src')}))""")
        assert all(item["loading"] == "lazy" and item["decoding"] == "async" and abs(item["width"]-40) < 1 and abs(item["height"]-40) < 1 for item in poster_data), poster_data[:3]
        assert all(int(parse_qs(urlsplit(item["src"]).query)["size"][0]) <= 128 for item in poster_data)
        assert posters.nth(1).get_attribute("src").find("1.mp4") >= 0, "videos need inline poster thumbnails too"
        rows.nth(1).locator(".umb-list-check").click()
        expect(root.locator(".umb-sel-item")).to_have_count(1)
        rows.first.hover()
        hovered = root.locator(".umb-hover-preview")
        expect(hovered).to_be_visible(timeout=3500)
        expect(hovered.locator("img")).to_have_js_property("naturalWidth", 96)
        expect(root.locator(".umb-sel-item")).to_have_count(1)
        expect(root.locator("video,audio")).to_have_count(0)
        assert requests and all(size <= 256 for _, size in requests), requests
        root.locator(".umb-main").evaluate("main=>{main.style.width='210px';main.style.flex='0 0 210px';}")
        page.wait_for_timeout(80)
        first = rows.first.evaluate("""row=>({width:row.clientWidth,scroll:row.scrollWidth,
            nameWidth:row.querySelector('.umb-list-name').getBoundingClientRect().width})""")
        assert first["scroll"] <= first["width"] + 2 and first["nameWidth"] > 28, first
        assert not errors, errors
        print(("Nodes 2.0" if modern else "Classic") + ": media density/persistence/responsive columns and lazy inline image/video posters passed", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    args = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        for modern in (False, True):
            run_case(browser, args.frontend_dir, modern)

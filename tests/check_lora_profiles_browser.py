"""Verify favorite browsing and profile editing with isolated ComfyUI fixtures."""

import argparse
from pathlib import Path
import re

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import install_fixture
from check_lora_preview_scale_browser import BASE_URL


def run_case(browser, frontend, modern):
    with browser.new_context(viewport={"width": 1660, "height": 1060}) as context:
        page = context.new_page()
        page.set_default_timeout(10000)
        page.add_init_script("localStorage.setItem('eagle_lora_auto_preview', '0')")
        install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
        models = {
            "portrait": {"id": "portrait", "name": "portrait_v1", "fileName": "portrait_v1.safetensors",
                         "folderId": "people", "folderPath": "People", "hasPreview": True,
                         "favorite": False, "alias": "", "note": ""},
            "land": {"id": "land", "name": "mountains", "fileName": "mountains.safetensors",
                     "folderId": "scenery", "folderPath": "Scenery", "hasPreview": True,
                     "favorite": True, "alias": "", "note": ""},
        }
        writes, requests = [], []

        def serve_list(route):
            request = route.request.post_data_json
            requests.append(request)
            keyword = request["keyword"].lower()
            filtered = [
                item for item in models.values()
                if request["folderId"] in ("_all", item["folderId"])
                and (not request.get("favoritesOnly") or item["favorite"])
                and keyword in " ".join([item["name"], item["alias"], item["note"]]).lower()
            ]
            route.fulfill(json={"success": True, "items": filtered, "total": len(filtered), "page": 1})

        def save_profile(route):
            request = route.request.post_data_json
            writes.append(request)
            item = models[request["id"]]
            item.update(request)
            route.fulfill(json={"success": True, **item})

        page.route("**/lora_gallery/list", serve_list)
        page.route("**/lora_gallery/profile", save_profile)
        page.route("**/lora_gallery/quick_list", lambda route: route.fulfill(json={"success": True, "items": list(models.values())}))
        page.route("**/lora_gallery/cache_selection*", lambda route: route.fulfill(json={"success": True, "selections": []}))
        page.route("**/lora_gallery/folders", lambda route: route.fulfill(json={"success": True, "folders": [
            {"id": "people", "name": "People", "children": []},
            {"id": "scenery", "name": "Scenery", "children": []},
        ]}))
        page.route(re.compile(r"/lora_gallery/thumbnail\?"), lambda route: route.fulfill(
            content_type="image/svg+xml", body='<svg xmlns="http://www.w3.org/2000/svg" width="72" height="112"/>'))

        def open_gallery():
            page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
            page.wait_for_function("Boolean(window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode)", timeout=60000)
            page.evaluate("""() => {
                const app = window.comfyAPI.app.app;
                app.graph.clear();
                const node = LiteGraph.createNode('EagleLoraGalleryNode');
                node.pos = [45, 55]; app.graph.add(node); node.setSize([1150, 780]);
                app.canvas.ds.scale = .85; app.canvas.ds.offset = [20, 30]; app.canvas.setDirty(true, true);
            }""")
            return page.locator(".lg-root")

        gallery = open_gallery()
        names = gallery.locator(".lg-card .lg-name")
        expect(names).to_have_text(["portrait_v1", "mountains"])
        card = gallery.locator(".lg-card").filter(has_text="portrait_v1")
        card.get_by_role("button", name="收藏 LoRA", exact=True).click()
        expect(card.get_by_role("button", name="取消收藏", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(gallery.locator(".lg-card.sel")).to_have_count(0)

        card.get_by_role("button", name="编辑模型备注", exact=True).click()
        dialog = gallery.get_by_role("dialog", name="编辑模型备注")
        expect(dialog.get_by_text("portrait_v1.safetensors", exact=True)).to_be_visible()
        expect(dialog.get_by_label("备注名称")).to_be_focused()
        dialog.get_by_label("备注名称").fill("Portrait companion")
        dialog.get_by_label("用途说明").fill("Subtle face lighting")
        dialog.get_by_role("button", name="保存", exact=True).click()
        expect(dialog).to_have_count(0)
        expect(names).to_have_text(["Portrait companion", "mountains"])
        expect(gallery.locator(".lg-card-note")).to_have_text("Subtle face lighting")

        named_card = gallery.locator(".lg-card").filter(has_text="Portrait companion")
        named_card.locator(".lg-name").click()
        expect(gallery.locator(".lg-sel-name")).to_have_text("Portrait companion")
        expect(gallery.locator(".lg-sel-note")).to_have_text("Subtle face lighting")
        selection = page.evaluate("""JSON.parse(window.comfyAPI.app.app.graph._nodes[0].widgets.find(w => w.name === 'selection_data').value)""")
        assert selection["selections"][0]["name"] == "portrait_v1"
        assert selection["selections"][0]["id"] == "portrait"
        assert writes == [{"id": "portrait", "favorite": True},
                          {"id": "portrait", "alias": "Portrait companion", "note": "Subtle face lighting"}]
        gallery.get_by_role("button", name="折叠画廊").click()
        page.evaluate("window.comfyAPI.app.app.graph._nodes[0]._eagleRestoreUiState()")
        expect(gallery.locator(".lg-sel-name")).to_have_text("Portrait companion")
        expect(gallery.locator(".lg-sel-item").get_by_role("button", name="取消收藏")).to_have_attribute("aria-pressed", "true")
        gallery.get_by_role("button", name="展开画廊").click()

        gallery.locator(".ft-nm").get_by_text("People", exact=True).click()
        favorite_filter = gallery.locator(".lg-grid-controls").get_by_role("button", name="仅看收藏")
        favorite_filter.click()
        expect(favorite_filter).to_have_attribute("aria-pressed", "true")
        expect(names).to_have_text(["Portrait companion"])
        search = gallery.get_by_role("textbox", name="搜索 LoRA")
        search.fill("face lighting")
        search.press("Enter")
        expect(names).to_have_text(["Portrait companion"])
        assert requests[-1]["folderId"] == "people"
        assert requests[-1]["favoritesOnly"] is True
        assert requests[-1]["keyword"] == "face lighting"
        expect(gallery.locator(".lg-card-folder")).to_have_text("People")

        gallery = open_gallery()
        expect(gallery.locator(".lg-card .lg-name")).to_have_text(["Portrait companion", "mountains"])
        gallery.get_by_role("button", name="LoRA 模型树").click()
        quick = gallery.locator(".lg-quick-popup")
        quick.get_by_role("button", name="仅看收藏").click()
        quick.locator(".lg-quick-search").fill("face lighting")
        expect(quick.locator(".lg-quick-model-name")).to_have_text(["Portrait companion"])
        quick.locator(".lg-quick-model").hover()
        expect(quick.locator(".lg-quick-preview-words").first).to_have_text("Subtle face lighting")
        gallery.get_by_role("button", name="LoRA 模型树").click()
        gallery.locator(".lg-card").filter(has_text="Portrait companion").get_by_role("button", name="取消收藏").click()
        expect(gallery.locator(".lg-card .lg-name")).to_have_text(["mountains"])
        assert writes[-1] == {"id": "portrait", "favorite": False}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--frontend-dir", type=Path, required=True)
    args = parser.parse_args()
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (False, True):
                run_case(browser, args.frontend_dir, modern)
    print("LoRA favorite and note UI passed in classic and Nodes 2.0")


if __name__ == "__main__":
    main()

"""Exercise selected-only thumbnails with offline native ComfyUI fixtures."""

import argparse
import json
from pathlib import Path
import re

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import install_fixture
from check_lora_preview_scale_browser import BASE_URL, measure_grid


def run_case(browser, frontend, artifacts, modern):
    mode = "nodes2" if modern else "classic"
    with browser.new_context(viewport={"width": 1700, "height": 1100}) as context:
        page = context.new_page()
        page.set_default_timeout(10000)
        errors, list_requests, writes, held_lists = [], [], [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script("localStorage.setItem('eagle_lora_auto_preview', '0')")
        install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
        catalog = [
            {"id": "outside", "name": "Outside disabled", "folderPath": "Elsewhere", "triggerWords": ["outside_word"], "hasPreview": True},
            {"id": "inside", "name": "Inside selected", "folderPath": "Keep", "triggerWords": ["inside_word"], "hasPreview": True},
            {"id": "new", "name": "Quick addition", "folderPath": "Elsewhere", "triggerWords": ["new_word"], "hasPreview": True},
        ]
        normal_items = [
            {"id": f"normal-{i}", "name": f"Browse {i}", "folderPath": "Keep", "triggerWords": ["browse_word"], "hasPreview": True}
            for i in range(32)
        ]

        def serve_list(route):
            payload = route.request.post_data_json
            list_requests.append(payload)
            if payload["keyword"] == "pending":
                held_lists.append(route)
                return
            visible = normal_items if payload["page"] == 1 and payload["keyword"] != "no-match" else []
            route.fulfill(json={"success": True, "items": visible, "total": len(visible), "page": payload["page"]})

        def record_selection(route):
            if route.request.method == "POST":
                writes.append(route.request.post_data_json)
            route.fulfill(json={"success": True, "selections": []})

        page.route("**/lora_gallery/list", serve_list)
        page.route("**/lora_gallery/quick_list", lambda route: route.fulfill(json={"success": True, "items": catalog}))
        page.route("**/lora_gallery/cache_selection*", record_selection)
        page.route("**/lora_gallery/save_trigger_words", lambda route: route.fulfill(json={"success": True, "triggerWords": route.request.post_data_json["words"]}))
        page.route("**/lora_gallery/folders", lambda route: route.fulfill(json={"success": True, "folders": [{"id": "keep", "name": "Keep", "children": []}]}))
        page.route(re.compile(r"/lora_gallery/thumbnail\?"), lambda route: route.fulfill(content_type="image/svg+xml", body='<svg xmlns="http://www.w3.org/2000/svg" width="96" height="144"><rect width="96" height="144" fill="steelblue"/></svg>'))
        page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode)", timeout=60000)
        page.evaluate("""() => {
            const app = window.comfyAPI.app.app;
            app.graph.clear();
            const node = LiteGraph.createNode('EagleLoraGalleryNode');
            node.pos = [40, 65]; app.graph.add(node); node.setSize([1150, 780]);
            node.widgets.find(w => w.name === 'selection_data').value = JSON.stringify({
                selections: [
                    {id: 'outside', name: 'Outside disabled', weight: 0.65, enabled: false},
                    {id: 'inside', name: 'Inside selected', weight: 1.2, enabled: true}
                ], weights: {outside: 0.65, inside: 1.2}, enabled: {outside: false, inside: true}
            });
            node.widgets.find(w => w.name === 'manual_triggers').value = 'manual_keep';
            node._eagleRestoreUiState?.();
            app.canvas.ds.scale = .85; app.canvas.ds.offset = [20, 30]; app.canvas.setDirty(true, true);
        }""")
        gallery = page.locator(".lg-root")
        cards = gallery.locator(".lg-card .lg-name")
        expect(cards).to_have_count(32)
        expect(gallery.locator(".lg-sel-item.disabled .lg-sel-name")).to_have_text("Outside disabled")
        gallery.locator(".ft-nm").get_by_text("Keep", exact=True).click()
        gallery.locator(".lg-folder-srch").fill("Keep")
        search = gallery.locator(".lg-srch")
        search.fill("Browse")
        search.press("Enter")
        gallery.locator("select.lg-sel").select_option("size")
        gallery.get_by_role("button", name="升序", exact=True).click()
        expect(cards).to_have_count(32)
        assert list_requests[-1] == {"folderId": "keep", "keyword": "Browse", "page": 1, "pageSize": 32, "sortBy": "size", "sortDir": "desc"}
        # Simulate returning from a browse through tall covers. Their measured
        # aspect must survive removing/recreating cards at the bottom of a page.
        gallery.locator(".lg-grid .lg-img").evaluate_all("images => images.forEach(image => {image.loading = 'eager'})")
        page.wait_for_function("[...document.querySelectorAll('.lg-grid .lg-img')].every(image => image.complete && image.naturalHeight === 144)")
        baseline_grid = measure_grid(gallery)
        assert baseline_grid["columns"] == 4, baseline_grid
        grid = gallery.locator(".lg-grid")
        grid.evaluate("el => {el.scrollTop = el.scrollHeight}")
        expect(gallery.locator(".lg-loading")).to_have_count(0)
        page.wait_for_timeout(100)
        browse_scroll = grid.evaluate("el => el.scrollTop")
        assert browse_scroll > 0
        persisted = page.evaluate("JSON.parse(window.comfyAPI.app.app.graph._nodes[0].widgets.find(w => w.name === 'selection_data').value)")
        requests_before = len(list_requests)
        writes_before = len(writes)

        toggle = gallery.get_by_role("button", name="仅看已选", exact=True)
        expect(toggle).to_be_visible()
        toggle.click()
        expect(toggle).to_have_attribute("aria-pressed", "true")
        expect(cards).to_have_text(["Outside disabled", "Inside selected"])
        assert len(writes) == writes_before, "view toggle must not rewrite model application state"
        # Workflow restoration can run after the cross-folder catalog request.
        page.wait_for_function("document.querySelector('.lg-card-trigger')?.textContent === 'outside_word'")
        page.evaluate("window.comfyAPI.app.app.graph._nodes[0]._eagleRestoreUiState()")
        expect(gallery.locator(".lg-card-trigger")).to_have_text(["outside_word", "inside_word"])
        expect(search).to_be_disabled()
        expect(gallery.locator("select.lg-sel")).to_be_disabled()
        expect(gallery.locator(".lg-card.sel")).to_have_count(2)
        assert len(list_requests) == requests_before
        assert page.evaluate("JSON.parse(window.comfyAPI.app.app.graph._nodes[0].widgets.find(w => w.name === 'selection_data').value)") == persisted
        assert page.evaluate("window.comfyAPI.app.app.graph._nodes[0].widgets.find(w => w.name === 'manual_triggers').value") == "manual_keep"
        grid.evaluate("el => {el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll'))}")
        page.wait_for_timeout(100)
        assert len(list_requests) == requests_before, "selected view must never request another browse page"
        page.screenshot(path=str(artifacts / f"{mode}-selected.png"))

        toggle.click()
        expect(toggle).to_have_attribute("aria-pressed", "false")
        expect(cards).to_have_text([f"Browse {i}" for i in range(32)])
        expect(search).to_have_value("Browse")
        expect(gallery.locator(".lg-folder-srch")).to_have_value("Keep")
        expect(gallery.locator(".ft-r.sel .ft-nm")).to_have_text("Keep")
        expect(gallery.locator("select.lg-sel")).to_have_value("size")
        expect(gallery.get_by_role("button", name="降序", exact=True)).to_be_visible()
        page.wait_for_function("y => document.querySelector('.lg-grid').scrollTop === y", arg=browse_scroll)
        assert len(list_requests) == requests_before, "leaving selected view must reuse the original browse page"
        assert measure_grid(gallery) == baseline_grid

        toggle.click()
        gallery.locator(".lg-card").filter(has_text="Inside selected").locator(".lg-edit-btn").click()
        gallery.locator(".lg-modal textarea").fill("edited_word")
        gallery.locator(".lg-modal").get_by_role("button", name="保存", exact=True).click()
        expect(gallery.locator(".lg-card-trigger")).to_have_text(["outside_word", "edited_word"])
        gallery.locator(".lg-sel-handle").nth(1).press("ArrowUp")
        expect(cards).to_have_text(["Inside selected", "Outside disabled"])
        gallery.locator(".lg-sel-item").filter(has_text="Inside selected").locator(".lg-sel-weight").fill("0.8")
        gallery.locator(".lg-quick-toggle").click()
        gallery.locator(".lg-quick-search").fill("Quick addition")
        gallery.locator(".lg-quick-model").filter(has_text="Quick addition").click()
        gallery.locator(".lg-quick-toggle").click()
        expect(cards).to_have_text(["Inside selected", "Outside disabled", "Quick addition"])
        gallery.locator(".lg-card").filter(has_text="Outside disabled").click()
        expect(cards).to_have_text(["Inside selected", "Quick addition"])
        state = page.evaluate("JSON.parse(window.comfyAPI.app.app.graph._nodes[0].widgets.find(w => w.name === 'selection_data').value)")
        assert state["weights"]["inside"] == 0.8 and "outside" not in state["weights"], state
        gallery.get_by_role("button", name="清除选择", exact=True).click()
        expect(cards).to_have_count(0)
        expect(gallery.locator(".lg-empty")).to_have_text("暂无已选 LoRA")
        expect(toggle).to_have_attribute("aria-pressed", "true")
        toggle.click()
        expect(cards).to_have_count(32)
        page.screenshot(path=str(artifacts / f"{mode}-browse-restored.png"))
        # An unavailable catalog or removed model must not hide saved selections.
        page.route("**/lora_gallery/quick_list", lambda route: route.fulfill(json={"success": False, "error": "offline catalog"}))
        with page.expect_response("**/lora_gallery/list"):
            gallery.get_by_role("button", name="刷新缓存", exact=True).click()
        search.fill("no-match")
        search.press("Enter")
        expect(cards).to_have_count(0)
        page.evaluate("""() => {
            const node = window.comfyAPI.app.app.graph._nodes[0];
            node.widgets.find(w => w.name === 'selection_data').value = JSON.stringify({
                selections: [{id: 'missing', name: 'Missing saved model', weight: .4, enabled: false}, {id: 'unnamed', weight: 1}],
                weights: {missing: .4, unnamed: 1}, enabled: {missing: false, unnamed: true}
            });
            node._eagleRestoreUiState();
        }""")
        toggle.click()
        expect(cards).to_have_text(["Missing saved model", "unnamed"])
        expect(gallery.locator(".lg-loading")).to_have_count(0)
        toggle.click()
        expect(gallery.locator(".lg-empty")).to_have_text("未找到 LoRA")
        expect(search).to_have_value("no-match")
        # A normal request may finish while selected-only is active; its results
        # remain available when leaving the selected projection.
        search.fill("pending")
        search.press("Enter")
        expect(gallery.locator(".lg-loading")).to_be_visible()
        toggle.click()
        expect(cards).to_have_text(["Missing saved model", "unnamed"])
        expect(gallery.locator(".lg-loading")).to_have_count(0)
        assert len(held_lists) == 1
        held_lists[0].fulfill(json={"success": True, "items": [], "total": 0, "page": 1})
        expect(cards).to_have_text(["Missing saved model", "unnamed"])
        toggle.click()
        expect(gallery.locator(".lg-empty")).to_have_text("未找到 LoRA")
        expect(search).to_have_value("pending")
        assert not errors, errors
        result = {"mode": mode, "passed": True, "normal_columns": baseline_grid["columns"], "browse_scroll_restored": browse_scroll, "list_requests": len(list_requests)}
        print(json.dumps(result), flush=True)
        return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path, required=True)
    args = parser.parse_args()
    args.artifacts.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        results = [run_case(browser, args.frontend_dir, args.artifacts, modern) for modern in (False, True)]
    (args.artifacts / "results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")

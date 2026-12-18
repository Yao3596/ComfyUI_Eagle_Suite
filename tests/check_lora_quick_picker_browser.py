"""Check native clicks on the LoRA model tree with the installed frontend."""

import argparse
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import install_fixture


def check_model_tree(browser, frontend, modern):
    with browser.new_context(viewport={"width": 1600, "height": 1000}) as context:
        page = context.new_page()
        origin = "http://127.0.0.1:8189"
        install_fixture(page, origin, modern, False, "legacy", frontend)
        quick_models = [
            {"id": "0", "name": "Test LoRA 0", "fileName": "kept.safetensors", "folderPath": "", "triggerWords": ["keep"]},
            {"id": "new", "name": "Quick Pick", "fileName": "pick.safetensors", "folderPath": "", "triggerWords": ["pick"]},
        ]
        page.route("**/lora_gallery/quick_list", lambda route: route.fulfill(json={"success": True, "items": quick_models}))
        page.goto(origin)
        page.wait_for_function("Boolean(window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode)")
        page.evaluate("""() => {
            const app = window.comfyAPI.app.app;
            app.graph.clear();
            const node = LiteGraph.createNode('EagleLoraGalleryNode');
            node.pos = [70, 65];
            app.graph.add(node);
            node.widgets.find(widget => widget.name === 'selection_data').value = JSON.stringify({
                selections: [{ id: '0', name: 'Test LoRA 0', weight: 1, enabled: true }],
                weights: { '0': 1 },
                enabled: { '0': true },
            });
            node._eagleRestoreUiState?.();
            node.setSize([1000, 720]);
            app.canvas.ds.scale = 0.85;
            app.canvas.ds.offset = [20, 30];
            app.canvas.setDirty(true, true);
        }""")

        root = page.locator(".lg-root")
        selected_name = root.locator(".lg-sel-name").filter(has_text=re.compile(r"^Quick Pick$"))
        kept_name = root.locator(".lg-sel-name").filter(has_text=re.compile(r"^Test LoRA 0$"))
        expect(kept_name).to_have_count(1)
        root.get_by_role("button", name="LoRA 模型树").click()
        row = root.locator(".lg-quick-model").filter(has_text="Quick Pick")

        def expect_deselected():
            expect(row).not_to_have_class(re.compile(r"\bselected\b"))
            expect(selected_name).to_have_count(0)
            expect(kept_name).to_have_count(1)
            state = page.evaluate("""() => JSON.parse(window.comfyAPI.app.app.graph._nodes[0].widgets
                .find(widget => widget.name === 'selection_data').value)""")
            assert all(selection["id"] != "new" for selection in state["selections"]), state
            assert "new" not in state["weights"] and "new" not in state["enabled"], state

        row.click()
        expect(row).to_have_class(re.compile(r"\bselected\b"))
        expect(selected_name).to_have_count(1)
        row.dblclick()
        expect_deselected()

        row.dblclick()
        expect_deselected()

        row.press("Enter")
        expect(row).to_have_class(re.compile(r"\bselected\b"))
        expect(selected_name).to_have_count(1)
        root.locator(".lg-quick-search").fill("pick")
        row.dblclick()
        expect_deselected()
        print(f"{'Nodes 2' if modern else 'Classic'} model tree clicks and persisted selection PASS")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    options = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        for modern in (False, True):
            check_model_tree(browser, options.frontend_dir, modern)

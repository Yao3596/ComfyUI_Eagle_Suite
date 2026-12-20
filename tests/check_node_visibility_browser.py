"""Check public node retirement using the offline installed native frontend.

No backend jobs, user workflows, models, settings, or other disk state are used.
The registered types remain available to internal prompts and old workflows.
"""

import argparse
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, ROOT, install_fixture


ORIGIN = "http://127.0.0.1:8189"
POSE_HELPERS = ("EaglePosePreviewMedia", "EaglePosePreviewMesh")
RETIRED = ("EagleMossPromptAssist", "EagleHunyuan3DGenerate", *POSE_HELPERS)
PRESERVED = ("EagleMossLayoutDirector", "EaglePoseStudio", "EagleImageCollage", "EagleSaver")
NAMES = RETIRED + PRESERVED
CATEGORY = "VisibilityAudit"


def definitions():
    # Developer mode and the deprecated filter must not bring helpers back.
    return {name: {
        "name": name, "display_name": name, "description": "Visibility fixture",
        "category": CATEGORY, "python_module": "custom_nodes.ComfyUI_Eagle_Suite",
        "input": {"required": {}}, "input_order": {"required": []},
        "output": [], "output_name": [], "output_is_list": [], "output_node": False,
        "deprecated": name in RETIRED and name not in POSE_HELPERS,
        "dev_only": name in POSE_HELPERS,
    } for name in NAMES}


def run_case(browser, frontend, output, modern):
    mode = "nodes2" if modern else "classic"
    with browser.new_context(viewport={"width": 1600, "height": 1000}) as context:
        page = context.new_page()
        page.set_default_timeout(10000)
        errors, mutations = [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda req: mutations.append(req.url)
                if req.method not in ("GET", "HEAD", "OPTIONS")
                and urlsplit(req.url).path.removeprefix("/api").startswith(
                    ("/prompt", "/upload", "/userdata")) else None)
        install_fixture(page, ORIGIN, modern, False, "legacy", frontend)
        page.route(re.compile(r"/(?:api/)?extensions$"), lambda route: route.fulfill(
            json=[EAGLE_PREFIX + "js/node_visibility.js"]))
        page.route(re.compile(r"/(?:api/)?object_info$"), lambda route: route.fulfill(json=definitions()))
        page.route(re.compile(r"/(?:api/)?settings$"), lambda route: route.fulfill(json={
            "Comfy.VueNodes.Enabled": modern, "Comfy.TutorialCompleted": True,
            "Comfy.Canvas.NavigationMode": "legacy", "Comfy.Node.ShowDeprecated": True,
            "Comfy.DevMode": True,
        }))
        # A missing extension is the pre-change behavior, allowing this check to
        # fail on public visibility rather than on a missing-module exception.
        extension = ROOT / "web/js/node_visibility.js"
        if not extension.is_file():
            page.route("**/node_visibility.js", lambda route: route.fulfill(
                content_type="application/javascript", body="// Feature absent.\n"))
        page.goto(ORIGIN, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.comfyAPI?.app?.app?.graph && "
                               "window.LiteGraph?.registered_node_types?.EagleSaver)", timeout=60000)
        page.evaluate("window.comfyAPI.app.app.graph.clear()")
        store_path = next((frontend / "assets").glob("nodeDefStore-*.js"))
        page.evaluate("""async url => {
            const module = await import(url);
            window.visibilityNodeDefs = Object.values(module).find(value =>
                typeof value === 'function' && value.$id === 'nodeDef')();
        }""", "/assets/" + store_path.name)
        page.wait_for_function("visibilityNodeDefs.nodeDefs.some(n => n.name === 'EagleSaver')")

        def inspect():
            return page.evaluate("""names => {
                const store = window.visibilityNodeDefs;
                const app = window.comfyAPI.app.app;
                return {
                    modern: app.extensionManager.setting.get('Comfy.VueNodes.Enabled'),
                    showDeprecated: store.showDeprecated,
                    devMode: store.showDevOnly,
                    public: store.visibleNodeDefs.map(node => node.name),
                    searches: Object.fromEntries(names.map(name => [name,
                        store.nodeSearchService.searchNode(name).map(node => node.name)])),
                    skip: Object.fromEntries(names.map(name => [name,
                        !!LiteGraph.registered_node_types[name]?.skip_list])),
                    creatable: Object.fromEntries(names.map(name => [name,
                        LiteGraph.createNode(name)?.type === name])),
                };
            }""", list(NAMES))

        page.wait_for_function("visibilityNodeDefs.showDeprecated === true")
        # Core normally clears skip_list for all dev-only types when enabling
        # developer mode. Toggle the setting in the isolated fixture as well.
        page.route("**/settings/Comfy.DevMode", lambda route: route.fulfill(json={}))
        for enabled in (False, True):
            page.evaluate("""value => window.comfyAPI.app.app.extensionManager.setting
                .set('Comfy.DevMode', value)""", enabled)
            page.wait_for_function("value => visibilityNodeDefs.showDevOnly === value", arg=enabled)
            current = inspect()
            for name in POSE_HELPERS:
                assert current["skip"][name] and name not in current["public"], (mode, name, enabled)
        snapshots = []
        for refreshed in (False, True):
            if refreshed:
                page.evaluate("window.comfyAPI.app.app.reloadNodeDefs()")
            state = inspect()
            assert state["modern"] is modern and state["showDeprecated"] and state["devMode"], state
            for name in RETIRED:
                assert name not in state["public"], (mode, "public entry still visible", state)
                assert name not in state["searches"][name], (mode, "search still exposes node", state)
                assert state["skip"][name], (mode, "legacy menu still exposes node", state)
            for name in PRESERVED:
                assert name in state["public"] and name in state["searches"][name], state
                assert not state["skip"][name], state
            assert all(state["creatable"].values()), (mode, "internal type was unregistered", state)
            snapshots.append(state)

        compatibility = page.evaluate("""async names => {
            const app = window.comfyAPI.app.app;
            for (const name of names) app.graph.add(LiteGraph.createNode(name));
            const workflow = app.graph.serialize();
            await app.loadGraphData(workflow);
            const {output} = await app.graphToPrompt();
            const result = {
                restored: app.graph._nodes.map(node => node.type),
                promptTypes: Object.values(output).map(node => node.class_type),
            };
            app.graph.clear();
            return result;
        }""", list(NAMES))
        assert set(compatibility["restored"]) == set(NAMES), compatibility
        assert set(compatibility["promptTypes"]) == set(NAMES), compatibility

        # Exercise the real LiteGraph Add Node submenu, not a copied filter.
        page.evaluate("""() => {
            const canvas = window.comfyAPI.app.app.canvas;
            canvas.constructor.active_canvas = canvas;
            canvas.constructor.onMenuAdd(null, null,
                new MouseEvent('contextmenu', {clientX: 800, clientY: 300}));
        }""")
        page.locator(".litemenu-entry").get_by_text(CATEGORY, exact=True).click()
        menu = page.locator(".litecontextmenu").last
        for name in RETIRED:
            expect(menu.get_by_text(name, exact=True)).to_have_count(0)
        for name in PRESERVED:
            expect(menu.get_by_text(name, exact=True)).to_be_visible()
        page.screenshot(path=str(output / f"{mode}-public-menu.png"))
        assert not errors and not mutations, (errors, mutations)
        report = {"mode": mode, "passed": True, "snapshots": snapshots, "compatibility": compatibility,
                  "errors": errors, "mutations": mutations}
        print(f"{mode}: hidden public entries, preserved types, refresh, native menu PASS", flush=True)
        return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        reports = [run_case(browser, args.frontend_dir, args.output_dir, modern) for modern in (False, True)]
    (args.output_dir / "results.json").write_text(json.dumps(reports, ensure_ascii=False, indent=2), encoding="utf8")

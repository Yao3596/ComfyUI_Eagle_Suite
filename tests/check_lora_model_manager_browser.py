"""Check LoRA duplicate scanning and recycle confirmation against offline native UI."""

import argparse
import json
from pathlib import Path
import re
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import install_fixture


BASE_URL = "http://127.0.0.1:8189"


class ManagerFixture:
    """Intercept the filesystem/API boundary while exercising the real gallery."""

    def __init__(self, page):
        self.catalog = [
            {"id": "model-keep", "name": "Keep original", "fileName": "original.safetensors", "folderPath": "Originals", "size": 4096, "hasPreview": True, "triggerWords": ["keep_word"]},
            {"id": "model-delete", "name": "Copy duplicate", "fileName": "copy.safetensors", "folderPath": "Characters", "size": 4096, "hasPreview": True, "triggerWords": ["copy_word"]},
            {"id": "model-unique", "name": "Unique style", "fileName": "unique.safetensors", "folderPath": "Styles", "size": 2048, "hasPreview": True, "triggerWords": ["unique_word"]},
        ]
        self.scan_starts, self.scan_gets, self.scan_cancels = [], [], []
        self.previews, self.deletes, self.selections, self.forbidden = [], [], [], []
        self.blocked_native_remote = []
        self.scanned, self.status, self.job_id = 0, "running", None
        self.cancel_pending, self.unavailable = False, False
        self.delete_reply = "partial"
        self.plans = {}
        self.hold_preview, self.held_previews = False, []
        page.on("request", self.record_network)
        page.route(re.compile(r"^https?://(?!127\.0\.0\.1:8189(?:/|$))"), self.abort_remote)
        page.route("**/lora_gallery/manage/**", self.manage)
        # Deliberately keep these catalogs stale after deletion: the component
        # must reject deleted ids even if an older read completes afterwards.
        page.route("**/lora_gallery/list", lambda route: route.fulfill(json={"success": True, "items": self.catalog, "total": 3, "page": 1}))
        page.route("**/lora_gallery/quick_list", lambda route: route.fulfill(json={"success": True, "items": self.catalog}))
        page.route("**/lora_gallery/cache_selection*", self.cache_selection)
        page.route(re.compile(r"/lora_gallery/thumbnail\?"), lambda route: route.fulfill(content_type="image/svg+xml", body='<svg xmlns="http://www.w3.org/2000/svg" width="96" height="144"><rect width="96" height="144" fill="steelblue"/></svg>'))

    def record_network(self, request):
        url = urlsplit(request.url)
        if url.path in ("/lora_gallery/download_preview", "/lora_gallery/model_details", "/lora_gallery/civitai_info", "/prompt", "/api/prompt"):
            self.forbidden.append(request.url)

    def abort_remote(self, route):
        # The installed frontend independently requests release/feature flags
        # and telemetry. Block those too; any other external attempt is a failure.
        url = urlsplit(route.request.url)
        known_native = ((url.netloc == "cloud.comfy.org" and url.path == "/api/features") or
                        (url.netloc == "api.comfy.org" and url.path == "/releases") or
                        (url.netloc.endswith(".ingest.us.sentry.io") and url.path.endswith("/envelope/")))
        (self.blocked_native_remote if known_native else self.forbidden).append(route.request.url)
        route.abort()

    def cache_selection(self, route):
        if route.request.method == "POST":
            self.selections.append(route.request.post_data_json)
        route.fulfill(json={"success": True, "selections": []})

    def job(self):
        return {"id": self.job_id, "status": self.status, "scanned": self.scanned, "total": 3, "candidates": 2,
                "bytes_hashed": self.scanned * 2048, "total_bytes": 8192,
                "current": "Characters/copy.safetensors" if self.status == "running" else "",
                "groups": [{"hash": "a" * 64, "size": 4096, "items": self.catalog[:2]}] if self.status == "complete" else []}

    def plan(self, ids):
        models = []
        for model_id in ids:
            item = next(item for item in self.catalog if item["id"] == model_id)
            path = f"D:/Fixture/LoRA/{item['folderPath']}/{item['fileName']}"
            stem = path.removesuffix(".safetensors")
            files = [{"path": path, "relative": item["fileName"], "size": item["size"], "kind": "model"}]
            files += [{"path": stem + suffix, "relative": Path(stem).name + suffix, "size": size, "kind": "sidecar"}
                      for suffix, size in [(".json", 96), (".txt", 32), (".civitai.info", 128), (".preview.png", 96),
                                           (".preview.jpg", 96), (".preview.webp", 96)] + [(f".preview.{i}.png", 64) for i in range(1, 8)]]
            models.append({"id": model_id, "name": item["name"], "path": path, "files": files})
        token = f"delete-plan-{len(self.previews)}"
        self.plans[token] = ids
        return {"success": True, "token": token, "models": models, "file_count": 14 * len(models),
                "total_bytes": sum(file["size"] for model in models for file in model["files"]),
                "skipped": [{"path": "D:/Fixture/LoRA/Characters/shared.preview.png", "reason": "另一个模型也在使用"}],
                "expires_at": 4102444800, "mode": "recycle"}

    def manage(self, route):
        request = route.request
        parsed = urlsplit(request.url)
        if self.unavailable:
            return route.fulfill(status=404, body="404: Not Found")
        if parsed.path.endswith("/scan/cancel"):
            payload = request.post_data_json
            self.scan_cancels.append(payload)
            self.cancel_pending = True
            # The worker has not yet observed cancellation; frontend must keep
            # polling until its terminal status instead of assuming completion.
            return route.fulfill(json={"success": True, "job": self.job()})
        if parsed.path.endswith("/scan"):
            if request.method == "POST":
                self.scan_starts.append(request.post_data_json)
                self.job_id = f"scan-{len(self.scan_starts)}"
                self.status, self.scanned = "running", 0
            else:
                self.scan_gets.append(parse_qs(parsed.query).get("job_id", [None])[0])
                if self.cancel_pending:
                    self.cancel_pending, self.status = False, "cancelled"
            return route.fulfill(json={"success": True, "job": self.job()})
        if parsed.path.endswith("/delete/preview"):
            self.previews.append(request.post_data_json)
            planned = self.plan(self.previews[-1]["ids"])
            if self.hold_preview:
                self.held_previews.append((route, planned))
                return
            return route.fulfill(json=planned)
        if parsed.path.endswith("/delete"):
            payload = request.post_data_json
            self.deletes.append(payload)
            ids = self.plans[payload["token"]]
            if self.delete_reply == "partial":
                return route.fulfill(json={"success": False, "deleted_ids": ids, "recycled_file_count": 13,
                                           "error": "部分文件未移入回收站", "failed": [{"path": "copy.preview.7.png", "error": "文件被占用"}],
                                           "skipped": [{"path": "D:/Fixture/LoRA/Characters/copy.preview.6.png", "reason": "模型已移入回收站，后续旁车未尝试删除"}]})
            if self.delete_reply == "failed":
                return route.fulfill(json={"success": False, "deleted_ids": [], "recycled_file_count": 0, "error": "文件被占用"})
            return route.fulfill(json={"success": True, "deleted_ids": ids, "recycled_file_count": 14})
        raise AssertionError(f"Unexpected model-management endpoint: {request.method} {parsed.path}")


def selection_states(page):
    return page.evaluate("""() => window.comfyAPI.app.app.graph._nodes.map(node =>
        JSON.parse(node.widgets.find(widget => widget.name === 'selection_data').value))""")


def create_galleries(page):
    return page.evaluate("""() => {
        const app = window.comfyAPI.app.app;
        app.graph.clear();
        const ids = [40, 1140].map(x => {
            const node = LiteGraph.createNode('EagleLoraGalleryNode');
            node.pos = [x, 65]; app.graph.add(node); node.setSize([1050, 800]);
            node.widgets.find(w => w.name === 'selection_data').value = JSON.stringify({
                selections: [
                    {id: 'model-delete', name: 'Copy duplicate', weight: .65, enabled: false},
                    {id: 'model-keep', name: 'Keep original', weight: 1.2, enabled: true},
                    {id: 'model-unique', name: 'Unique style', weight: .8, enabled: true}
                ], weights: {'model-delete': .65, 'model-keep': 1.2, 'model-unique': .8},
                enabled: {'model-delete': false, 'model-keep': true, 'model-unique': true}
            });
            node.widgets.find(w => w.name === 'manual_triggers').value = 'manual_keep';
            node._eagleRestoreUiState();
            return node.id;
        });
        app.canvas.ds.scale = .85; app.canvas.ds.offset = [20, 30]; app.canvas.setDirty(true, true);
        return ids;
    }""")


def run_case(browser, frontend, artifacts, modern):
    mode = "nodes2" if modern else "classic"
    with browser.new_context(viewport={"width": 2200, "height": 1100}) as context:
        page = context.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script("localStorage.setItem('eagle_lora_auto_preview', '0')")
        install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
        fixture = ManagerFixture(page)
        page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode)", timeout=60000)
        node_ids = create_galleries(page)
        galleries = page.locator(".lg-root")
        first, second = galleries.nth(0), galleries.nth(1)
        for gallery in (first, second):
            expect(gallery.locator(".lg-card")).to_have_count(3)
            expect(gallery.locator(".lg-sel-item.disabled .lg-sel-name")).to_have_text("Copy duplicate")
        page.wait_for_timeout(600)
        assert not fixture.scan_starts and not fixture.previews and not fixture.deletes

        # Sidebar removal remains selection-only, including for an enabled model.
        first.locator(".lg-sel-item").filter(has_text="Unique style").locator(".lg-sel-remove").click()
        expect(first.locator(".lg-sel-name")).to_have_count(2)
        assert not fixture.previews and not fixture.deletes
        first.locator(".lg-card").filter(has_text="Unique style").click()
        expect(first.locator(".lg-sel-name")).to_have_count(3)
        initial = selection_states(page)
        # A late preview response must not reopen a cancelled dialog or mutate
        # selection. This request is read-only and never grants delete approval.
        fixture.hold_preview = True
        first.get_by_role("button", name="删除模型 Copy duplicate", exact=True).click()
        deletion = first.locator(".lg-delete-modal")
        expect(deletion).to_be_visible()
        expect(deletion.locator(".lg-delete-file")).to_have_count(0)
        assert len(fixture.held_previews) == 1
        deletion.get_by_role("button", name="取消", exact=True).click()
        fixture.held_previews[0][0].fulfill(json=fixture.held_previews[0][1])
        fixture.hold_preview = False
        page.wait_for_timeout(150)
        expect(deletion).to_have_count(0)
        assert not fixture.deletes and selection_states(page) == initial

        # Opening the manager must never start hashing without an explicit click.
        first.get_by_role("button", name="模型查重", exact=True).click()
        manager = first.locator(".lg-manager-modal")
        expect(manager).to_be_visible()
        expect(manager).to_have_attribute("role", "dialog")
        assert not fixture.scan_starts and not fixture.deletes
        manager.get_by_role("button", name="开始查重", exact=True).click()
        expect(manager.locator(".lg-manager-progress")).to_contain_text("copy.safetensors")
        fixture.scanned = 2
        expect(manager.locator(".lg-manager-progress")).to_contain_text(re.compile(r"2\s*/\s*3"))
        assert fixture.scan_starts == [{}]
        assert fixture.scan_gets and set(fixture.scan_gets) == {"scan-1"}
        page.screenshot(path=str(artifacts / f"{mode}-scan-progress.png"))
        manager.get_by_role("button", name="关闭", exact=True).click()
        gets_on_close = len(fixture.scan_gets)
        page.wait_for_timeout(1600)
        assert len(fixture.scan_gets) == gets_on_close, "closed scan UI must stop polling"
        assert not fixture.scan_cancels, "closing must not cancel the backend job"
        first.get_by_role("button", name="模型查重", exact=True).click()
        expect(manager.locator(".lg-manager-progress")).to_contain_text(re.compile(r"2\s*/\s*3"))
        manager.get_by_role("button", name="取消扫描", exact=True).click()
        expect(manager).to_contain_text("已取消")
        assert fixture.scan_starts == [{}]
        assert fixture.scan_cancels == [{"job_id": "scan-1"}]

        manager.get_by_role("button", name=re.compile("开始查重|重新扫描")).click()
        expect(manager.locator(".lg-manager-progress")).to_contain_text("copy.safetensors")
        fixture.status, fixture.scanned = "complete", 3
        expect(manager.locator(".lg-duplicate-group")).to_have_count(1)
        expect(manager.locator(".lg-duplicate-item")).to_have_count(2)
        expect(manager.locator(".lg-manager-thumb")).to_have_count(2)
        expect(manager.locator(".lg-manager-path")).to_contain_text(["Originals", "Characters"])
        expect(manager.get_by_role("button", name=re.compile("保留第|一键|删除全部"))).to_have_count(0)
        duplicate = manager.locator(".lg-duplicate-item").filter(has_text="Copy duplicate")
        duplicate.get_by_role("button", name="删除此模型", exact=True).click()
        expect(deletion.locator(".lg-delete-file")).to_have_count(14)
        deletion.get_by_role("button", name="取消", exact=True).click()
        expect(deletion).to_have_count(0)
        assert not fixture.deletes
        manager.get_by_role("button", name="关闭", exact=True).click()

        # Per-card deletion requires no Civitai lookup and must not select or
        # deselect the card. Preview cancellation leaves all model state intact.
        first.get_by_role("button", name="删除模型 Copy duplicate", exact=True).click()
        expect(deletion.locator(".lg-delete-model-name")).to_contain_text("Copy duplicate")
        expect(deletion.locator(".lg-delete-file")).to_have_count(14)
        manifest = fixture.plan(["model-delete"])
        for index, file in enumerate(manifest["models"][0]["files"]):
            row = deletion.locator(".lg-delete-file").nth(index)
            assert file["path"] in row.inner_text() or file["path"] in (row.get_attribute("title") or ""), file
        expect(deletion.locator(".lg-delete-file").first).to_contain_text(re.compile(r"model|模型"))
        expect(deletion.locator(".lg-delete-skipped")).to_contain_text("shared.preview.png")
        expect(deletion.locator(".lg-delete-skipped")).to_contain_text("另一个模型也在使用")
        assert not fixture.deletes and selection_states(page) == initial
        page.evaluate("""id => {
            const app = window.comfyAPI.app.app; const node = app.graph.getNodeById(id);
            node.setSize([650, 720]); node.onResize?.([650, 720]); app.canvas.setDirty(true, true);
        }""", node_ids[0])
        bounds = deletion.evaluate("""dialog => {
            const root = dialog.closest('.lg-root').getBoundingClientRect();
            const box = (dialog.querySelector('.lg-modal-box') || dialog).getBoundingClientRect();
            return {inside: box.left >= root.left - 1 && box.right <= root.right + 1,
                scroll: [...dialog.querySelectorAll('*')].some(el => el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))};
        }""")
        assert bounds["inside"] and bounds["scroll"], bounds
        page.screenshot(path=str(artifacts / f"{mode}-delete-manifest.png"))
        deletion.get_by_role("button", name="取消", exact=True).click()
        assert not fixture.deletes and selection_states(page) == initial

        first.get_by_role("button", name="删除模型 Copy duplicate", exact=True).click()
        expect(deletion.get_by_role("button", name="移入回收站", exact=True)).to_be_enabled()
        token = f"delete-plan-{len(fixture.previews)}"
        deletion.get_by_role("button", name="移入回收站", exact=True).click()
        expect(first.locator(".lg-card .lg-name")).to_have_text(["Keep original", "Unique style"])
        expect(second.locator(".lg-card .lg-name")).to_have_text(["Keep original", "Unique style"])
        assert fixture.deletes == [{"token": token}]
        expect(deletion.locator(".lg-manager-error[role=alert]")).to_contain_text("模型已移入回收站")
        expect(deletion.locator(".lg-delete-failed")).to_contain_text("copy.preview.7.png")
        expect(deletion.locator(".lg-delete-failed")).to_contain_text("文件被占用")
        expect(deletion.locator(".lg-delete-skipped")).to_contain_text("copy.preview.6.png")
        expect(deletion.get_by_role("button", name="重新预览", exact=True)).to_have_count(0)
        for state in selection_states(page):
            assert [item["id"] for item in state["selections"]] == ["model-keep", "model-unique"], state
            assert "model-delete" not in state["weights"] and "model-delete" not in state["enabled"], state
        remaining_states = selection_states(page)
        # A delayed workflow/cache restore may still carry the deleted id. It
        # must rewrite the widget without changing surviving weights or flags.
        page.evaluate("""states => {
            window.comfyAPI.app.app.graph._nodes.forEach((node, index) => {
                node.widgets.find(w => w.name === 'selection_data').value = JSON.stringify(states[index]);
                node._eagleRestoreUiState();
            });
        }""", initial)
        assert selection_states(page) == remaining_states
        assert page.evaluate("window.comfyAPI.app.app.graph._nodes.map(node => node.widgets.find(w => w.name === 'manual_triggers').value)") == ["manual_keep", "manual_keep"]
        # Partial failure consumes the token; confirm cannot be submitted again.
        expect(deletion.get_by_role("button", name="移入回收站", exact=True)).to_be_disabled()
        deletion.get_by_role("button", name="取消", exact=True).click()
        first.get_by_role("button", name="模型查重", exact=True).click()
        expect(manager.locator(".lg-duplicate-item")).to_have_count(0)
        manager.get_by_role("button", name="关闭", exact=True).click()
        for gallery in (first, second):
            gallery.get_by_role("button", name="仅看已选", exact=True).click()
            expect(gallery.locator(".lg-card .lg-name")).to_have_text(["Keep original", "Unique style"])
            gallery.locator(".lg-quick-toggle").click()
            gallery.locator(".lg-quick-search").fill("Copy duplicate")
            expect(gallery.locator(".lg-quick-model")).to_have_count(0)
            gallery.locator(".lg-quick-toggle").click()
            gallery.get_by_role("button", name="仅看已选", exact=True).click()
            gallery.get_by_role("button", name="刷新缓存", exact=True).click()
            expect(gallery.locator(".lg-card .lg-name")).to_have_text(["Keep original", "Unique style"])

        fixture.delete_reply = "failed"
        first.get_by_role("button", name="删除模型 Unique style", exact=True).click()
        expect(deletion.get_by_role("button", name="移入回收站", exact=True)).to_be_enabled()
        deletion.get_by_role("button", name="移入回收站", exact=True).click()
        expect(deletion.locator(".lg-manager-error[role=alert]")).to_contain_text("文件被占用")
        for state in selection_states(page):
            assert any(item["id"] == "model-unique" for item in state["selections"])
        expect(deletion.get_by_role("button", name="移入回收站", exact=True)).to_be_disabled()
        fixture.delete_reply = "success"
        deletion.get_by_role("button", name="重新预览", exact=True).click()
        expect(deletion.get_by_role("button", name="移入回收站", exact=True)).to_be_enabled()
        deletion.get_by_role("button", name="移入回收站", exact=True).click()
        expect(deletion).to_have_count(0)
        expect(first.locator(".lg-card .lg-name")).to_have_text(["Keep original"])
        expect(second.locator(".lg-card .lg-name")).to_have_text(["Keep original"])

        fixture.unavailable = True
        first.get_by_role("button", name="模型查重", exact=True).click()
        manager.get_by_role("button", name=re.compile("开始查重|重新扫描")).click()
        expect(manager.locator(".lg-manager-error")).to_contain_text("重启 ComfyUI")
        manager.get_by_role("button", name="关闭", exact=True).click()
        fixture.unavailable = False
        first.get_by_role("button", name="模型查重", exact=True).click()
        manager.get_by_role("button", name=re.compile("开始查重|重新扫描")).click()
        expect(manager.get_by_role("button", name="取消扫描", exact=True)).to_be_visible()
        page.evaluate("id => {const app = window.comfyAPI.app.app; app.graph.remove(app.graph.getNodeById(id))}", node_ids[0])
        expect(galleries).to_have_count(1)
        gets_on_remove = len(fixture.scan_gets)
        page.wait_for_timeout(1600)
        assert len(fixture.scan_gets) == gets_on_remove, "unmount must clean scan polling"
        assert not fixture.forbidden, fixture.forbidden
        assert not errors, errors
        result = {"mode": mode, "passed": True, "scan_jobs_started": len(fixture.scan_starts),
                  "explicit_scan_cancels": len(fixture.scan_cancels), "delete_previews": len(fixture.previews),
                  "explicit_delete_requests": len(fixture.deletes), "network_or_model_calls": fixture.forbidden,
                  "blocked_native_remote_requests": len(fixture.blocked_native_remote)}
        print(json.dumps(result), flush=True)
        return result


def run_partial_retained_case(browser, frontend, artifacts, modern):
    """Show unattempted leftovers without offering to retry a removed model."""
    mode = "nodes2" if modern else "classic"
    with browser.new_context(viewport={"width": 2200, "height": 1100}) as context:
        page = context.new_page()
        page.set_default_timeout(10000)
        page.add_init_script("localStorage.setItem('eagle_lora_auto_preview', '0')")
        install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
        fixture = ManagerFixture(page)
        page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode)", timeout=60000)
        create_galleries(page)
        first = page.locator(".lg-root").first
        deletion = first.locator(".lg-delete-modal")
        first.get_by_role("button", name="删除模型 Copy duplicate", exact=True).click()
        expect(deletion.get_by_role("button", name="移入回收站", exact=True)).to_be_enabled()
        deletion.get_by_role("button", name="移入回收站", exact=True).click()
        alert = deletion.locator(".lg-manager-error[role=alert]")
        expect(alert).to_contain_text("模型已移入回收站")
        expect(alert).to_contain_text("手动清理")
        expect(alert).not_to_contain_text("请重新预览")
        expect(deletion.locator(".lg-delete-failed")).to_contain_text("copy.preview.7.png")
        expect(deletion.locator(".lg-delete-failed")).to_contain_text("文件被占用")
        retained = deletion.locator(".lg-delete-skipped")
        expect(retained).to_contain_text("已保留")
        expect(retained).to_contain_text("D:/Fixture/LoRA/Characters/copy.preview.6.png")
        expect(retained).to_contain_text("后续旁车未尝试删除")
        expect(deletion.get_by_role("button", name="重新预览", exact=True)).to_have_count(0)
        expect(deletion.get_by_role("button", name="移入回收站", exact=True)).to_be_disabled()
        assert len(fixture.deletes) == 1
        for state in selection_states(page):
            assert all(item["id"] != "model-delete" for item in state["selections"]), state
        page.screenshot(path=str(artifacts / f"{mode}-partial-retained.png"))
        deletion.get_by_role("button", name="取消", exact=True).click()
        fixture.delete_reply = "failed"
        first.get_by_role("button", name="删除模型 Unique style", exact=True).click()
        expect(deletion.get_by_role("button", name="移入回收站", exact=True)).to_be_enabled()
        deletion.get_by_role("button", name="移入回收站", exact=True).click()
        expect(deletion.locator(".lg-manager-error[role=alert]")).to_contain_text("请重新预览")
        expect(deletion.get_by_role("button", name="重新预览", exact=True)).to_be_enabled()
        for state in selection_states(page):
            assert any(item["id"] == "model-unique" for item in state["selections"]), state
        assert not fixture.forbidden


def run_cancel_race_case(browser, frontend, modern):
    """Do not let a late cancel response overwrite a new scan after reopening."""
    with browser.new_context(viewport={"width": 2200, "height": 1100}) as context:
        page = context.new_page()
        page.set_default_timeout(10000)
        page.add_init_script("localStorage.setItem('eagle_lora_auto_preview', '0')")
        install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
        fixture = ManagerFixture(page)
        held = []

        def hold_cancel(route):
            fixture.scan_cancels.append(route.request.post_data_json)
            fixture.status = "cancelled"
            held.append(route)

        page.route("**/lora_gallery/manage/scan/cancel", hold_cancel)
        page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode)", timeout=60000)
        create_galleries(page)
        first = page.locator(".lg-root").first
        manager = first.locator(".lg-manager-modal")
        first.get_by_role("button", name="模型查重", exact=True).click()
        start = manager.get_by_role("button", name="开始查重", exact=True)
        start.click()
        manager.get_by_role("button", name="取消扫描", exact=True).click()
        manager.get_by_role("button", name="关闭", exact=True).click()
        first.get_by_role("button", name="模型查重", exact=True).click()
        expect(manager.locator(".lg-manager-progress")).to_contain_text("扫描已取消")
        assert len(held) == 1
        try:
            expect(start).to_be_disabled()
            assert len(fixture.scan_starts) == 1
        finally:
            held[0].fulfill(json={"success": True, "job": fixture.job()})
        expect(start).to_be_enabled()
        start.click()
        expect(manager.locator(".lg-manager-progress")).to_contain_text("扫描中")
        expect(manager.get_by_role("button", name="取消扫描", exact=True)).to_be_enabled()
        assert len(fixture.scan_starts) == 2 and fixture.job_id == "scan-2"
        assert not fixture.deletes and not fixture.forbidden


def run_pause_case(browser, frontend, modern):
    """Check the gallery's scheduler boundary without permitting metadata jobs."""
    with browser.new_context(viewport={"width": 2200, "height": 1100}) as context:
        page = context.new_page()
        page.set_default_timeout(10000)
        page.add_init_script("localStorage.setItem('eagle_lora_auto_preview', '1')")
        install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
        fixture = ManagerFixture(page)
        # Registration owns automatic work. Keep that boundary observable while
        # preventing the real scheduler from hashing/downloading any model.
        page.route("**/extensions/ComfyUI_Eagle_Suite/js/lora_auto_enrich.js", lambda route: route.fulfill(content_type="text/javascript", body="""
            export function createLoraAutoEnrichScheduler() {
                window.__managerAuto = {active: 0, started: 0};
                return {
                    register() {
                        window.__managerAuto.active++; window.__managerAuto.started++;
                        let removed = false;
                        return () => { if (!removed) { removed = true; window.__managerAuto.active--; } };
                    }, setEnabled() {}, refresh() {}
                };
            }
        """))
        page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.LiteGraph?.registered_node_types?.EagleLoraGalleryNode)", timeout=60000)
        create_galleries(page)
        first = page.locator(".lg-root").first
        page.wait_for_function("window.__managerAuto.active === 2")
        first.get_by_role("button", name="模型查重", exact=True).click()
        page.wait_for_function("window.__managerAuto.active === 1")
        first.locator(".lg-manager-modal").get_by_role("button", name="关闭", exact=True).click()
        page.wait_for_function("window.__managerAuto.active === 2")
        first.get_by_role("button", name="删除模型 Copy duplicate", exact=True).click()
        expect(first.locator(".lg-delete-file")).to_have_count(14)
        page.wait_for_function("window.__managerAuto.active === 1")
        first.locator(".lg-delete-modal").get_by_role("button", name="取消", exact=True).click()
        page.wait_for_function("window.__managerAuto.active === 2")
        assert not fixture.scan_starts and not fixture.deletes and not fixture.forbidden


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path, required=True)
    args = parser.parse_args()
    args.artifacts.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        results = []
        for modern in (False, True):
            result = run_case(browser, args.frontend_dir, args.artifacts, modern)
            run_partial_retained_case(browser, args.frontend_dir, args.artifacts, modern)
            result["partial_retained_files"] = "passed"
            run_cancel_race_case(browser, args.frontend_dir, modern)
            result["late_scan_cancel_guard"] = "passed"
            run_pause_case(browser, args.frontend_dir, modern)
            result["own_auto_enrichment_pause"] = "passed"
            results.append(result)
    (args.artifacts / "results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")

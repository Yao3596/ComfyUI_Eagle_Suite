"""Reopen real serialized review nodes in both Comfy canvases using isolated job history."""

import argparse
from copy import deepcopy
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from uuid import UUID

from playwright.sync_api import sync_playwright

from check_review_image_preview import DEFINITIONS, EAGLE_PREFIX, ORIGIN, ROOT, draw_image, install_fixture


WORKFLOW = "fa194c0a-c7c6-4329-b0fa-3c479d3d26ed"
OTHER = "0196b2a1-9627-4797-a87f-76cd2db5cc27"
GATE = "window.comfyAPI.app.app.graph._nodes.find(n => n.type === 'EagleReviewGate')"


def preview(name):
    return {"filename": name + ".png", "type": "temp", "subfolder": "eagle_review"}


def run(browser, frontend, web, modern):
    with browser.new_context(viewport={"width": 1380, "height": 920}) as context:
        page = context.new_page()
        png = draw_image("#9b6243", (28, 18))
        jobs, records, probes, details = [], {}, [], []
        paused = {}
        mode = {"hold": False}
        install_fixture(page, ORIGIN, modern, False, "legacy", frontend)

        def fixture(route):
            url = urlparse(route.request.url)
            path = url.path.removeprefix("/api")
            if url.path.startswith(EAGLE_PREFIX):
                return route.fulfill(path=web / url.path.removeprefix(EAGLE_PREFIX))
            if path == "/extensions":
                return route.fulfill(json=[EAGLE_PREFIX + "js/review_gate.js"])
            if path == "/object_info":
                return route.fulfill(json=DEFINITIONS)
            if path == "/jobs":
                matches = parse_qs(url.query).get("workflow_id") == [WORKFLOW]
                return route.fulfill(json={"jobs": jobs if matches else [], "pagination": {"has_more": False}})
            if path.startswith("/history/"):
                key = path.rsplit("/", 1)[1]
                details.append(key)
                if key in records and mode["hold"]:
                    paused["route"] = route
                    paused["key"] = key
                    return
                return route.fulfill(json={key: records[key]} if key in records else {})
            if path == "/view":
                image = parse_qs(url.query).get("filename", [""])[0]
                if route.request.method == "HEAD":
                    probes.append(image)
                return route.fulfill(status=404 if image == "expired.png" else 200,
                                     content_type="image/png", body=png)
            return route.fallback()

        page.route("**/*", fixture)
        page.goto(ORIGIN, wait_until="domcontentloaded")
        page.wait_for_function("!!window.LiteGraph?.registered_node_types?.EagleReviewGate")
        graph = page.evaluate("""id => {
            const graph = window.comfyAPI.app.app.graph;
            graph.clear();
            const make = (name, x, y) => {
                const n=window.LiteGraph.createNode(name); n.pos=[x,y]; graph.add(n); return n;
            };
            const source=make('FixtureImage', 30,100), spare=make('FixtureImage',30,460);
            const gate=make('EagleReviewGate', 320,100);
            source.connect(0,gate,0);
            spare.connect(0,gate,gate.findInputSlot('对比图像'));
            const data=graph.serialize(); data.id=id;
            return {data,source:source.id,spare:spare.id,gate:gate.id};
        }""", WORKFLOW)

        def add_job(saved, names):
            key = str(UUID(int=len(jobs) + 1))
            jobs.append({"id": key, "workflow_id": WORKFLOW, "status": "completed", "outputs_count": 1})
            payload = {"state": "pending", "token": "obsolete-secret", "summary": "历史批次",
                       "images": [preview(name) for name in names], "workflow": saved}
            records[key] = {"outputs": {str(graph["gate"]): {"eagle_review": [payload]}},
                            "prompt": [0, key, {}, {"extra_pnginfo": {"workflow": saved}}, []]}
            return key

        def reopen():
            # Importing a second copy creates a different workflow ID in recent frontends.
            # Reconfigure the open graph to keep history scoped to the same workflow.
            page.evaluate("""workflow => {
                const app = window.comfyAPI.app.app;
                return app.graph.id === workflow.id ? app.graph.configure(workflow) : app.loadGraphData(workflow);
            }""", graph["data"])
            page.locator(".eg-review").wait_for(state="visible")

        foreign = dict(graph["data"], id=OTHER)
        add_job(foreign, ["foreign"])
        unrelated = deepcopy(graph["data"])
        unrelated["links"][0][1] = graph["spare"]
        add_job(unrelated, ["unrelated"])
        add_job(graph["data"], ["expired"])
        valid = add_job(graph["data"], ["expired", "first", "second"])
        records[valid]["outputs"][str(graph["gate"])]["eagle_review"][0]["reference_images"] = [
            preview(name) for name in ("discarded-ref", "first-ref", "second-ref")]
        reopen()
        image = page.locator('.eg-review img[alt="最终图像"]')
        image.wait_for(state="visible", timeout=4500)
        assert image.evaluate("el => el.decode().then(() => el.naturalWidth)") == 28
        assert "first.png" in image.get_attribute("src")
        assert probes.count("expired.png") == 2 and {"first.png", "second.png"} <= set(probes), probes
        assert not {"foreign.png", "unrelated.png"}.intersection(probes)
        assert valid in details
        assert page.get_by_role("button", name="继续下游").is_disabled()
        node_state = """node => ({
            live: !!node._eagleReviewView.candidate, old: !!node._eagleReviewView.previousCandidate,
            token: node._eagleReviewToken || '', widget: node.widgets.find(w => w.name === '确认令牌').value,
        })"""
        def state():
            return page.evaluate(f"({node_state})({GATE})")

        assert state() == {"live": False, "old": True, "token": "", "widget": ""}
        assert page.evaluate(f"{GATE}._eagleReviewView.previousCandidate.images.map(i => i.filename)") == [
            "first.png", "second.png"]
        assert page.evaluate(f"{GATE}._eagleReviewView.previousCandidate.referenceImages.map(i => i.filename)") == [
            "first-ref.png", "second-ref.png"]
        page.locator(".eg-review").get_by_role("button", name="下一张").click()
        assert "second.png" in image.get_attribute("src")

        # Hold the history response until a fresh run starts or the actual source is rewired.
        jobs[:] = [next(job for job in jobs if job["id"] == valid)]
        for action in ("execute", "rewire"):
            paused.clear()
            mode["hold"] = True
            with page.expect_request(lambda req: urlparse(req.url).path.endswith("/history/" + valid), timeout=4500):
                reopen()
            page.wait_for_timeout(0)
            if action == "execute":
                page.evaluate(f"""images => {GATE}.onExecuted({{
                    eagle_review: [{{state:'pending',token:'new-run',images}}]
                }})""", [preview("new")])
            else:
                page.evaluate(f"id => window.comfyAPI.app.app.graph.getNodeById(id).connect(0,{GATE},0)", graph["spare"])
            route = paused.pop("route")
            mode["hold"] = False
            route.fulfill(json={valid: records[valid]})
            page.wait_for_load_state("networkidle")
            if action == "execute":
                assert "new.png" in image.get_attribute("src")
                assert state()["live"] and state()["token"] == "new-run" and not state()["old"], state()
                assert page.get_by_role("button", name="继续下游").is_enabled()
            else:
                assert not image.is_visible()
                assert state() == {"live": False, "old": False, "token": "", "widget": ""}, state()
        print(f"{'Nodes 2' if modern else 'Classic'}: reopen, batch preview, workflow/source scope, "
              "missing files, read-only token and in-flight execution/rewire PASS", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--web-dir", type=Path, default=ROOT / "web")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (False, True):
                run(browser, args.frontend_dir, args.web_dir, modern)

"""Check live color adjustment through the native ComfyUI review node in Chrome."""

import argparse
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, install_fixture
from check_review_color_reference_browser import (
    ORIGIN,
    STRENGTH,
    assert_control_state,
    create_gate,
    node_definitions,
    set_reference,
    strength_label,
)
from check_review_image_preview import draw_image


METHOD = "颜色校准方式"
METHODS = ["Lab 颜色匹配", "RGB 颜色匹配", "直方图匹配", "保亮度纠偏", "参考色彩匹配"]
COLOR_PATH = "/eagle_review/color_preview"


def preview(filename):
    return {"filename": filename, "type": "temp", "subfolder": "eagle_review"}


def definitions():
    result = node_definitions()
    gate = result["EagleReviewGate"]
    gate["input"]["optional"][METHOD] = [METHODS, {"default": METHODS[0]}]
    gate["input_order"]["optional"].append(METHOD)
    return result


def emit_review(page, ids, state, **payload):
    page.evaluate("""({gateId, payload}) => {
        const gate = window.comfyAPI.app.app.graph.getNodeById(gateId);
        gate.onExecuted({eagle_review: [payload]});
    }""", {**ids, "payload": {"state": state, **payload}})


def bind_live_fixture(page, ids):
    return page.evaluate("""({gateId, path}) => {
        const app = window.comfyAPI.app.app;
        const gate = app.graph.getNodeById(gateId);
        const saver = window.LiteGraph.createNode('EagleSaver');
        saver.pos = [1030, 100];
        app.graph.add(saver);
        if (!gate.connect(0, saver, saver.findInputSlot('images'))) throw Error('Fixture save wire failed');

        // Deliberately ignore the signal so an older response can still reach the client.
        window.colorRequests = [];
        const realFetch = window.fetch;
        window.fetch = (input, options) => {
            const url = new URL(input instanceof Request ? input.url : input, location.href);
            if (url.pathname.replace(/^\\/api(?=\\/)/, '') !== path) return realFetch(input, options);
            const request = JSON.parse(options.body);
            return new Promise(resolve => window.colorRequests.push({request, resolve}));
        };

        window.reviewApprovals = [];
        app.queuePrompt = async (_number, _batch, targets) => {
            const {output} = await app.graphToPrompt();
            window.reviewApprovals.push({targets, inputs: output[String(gateId)]?.inputs});
            return true;
        };
        return String(saver.id);
    }""", {**ids, "path": COLOR_PATH})


def adjust(page, ids, name, value):
    page.evaluate("""({gateId, name, value}) => {
        const gate = window.comfyAPI.app.app.graph.getNodeById(gateId);
        const widget = gate.widgets.find(entry => entry.name === name);
        widget.value = value;
        widget.callback?.(value, window.comfyAPI.app.app.canvas, gate);
    }""", {**ids, "name": name, "value": value})


def color_widget_state(page, ids):
    return page.evaluate("""({gateId, names}) => {
        const gate = window.comfyAPI.app.app.graph.getNodeById(gateId);
        return Object.fromEntries(Object.entries(names).map(([setting, name]) => {
            const widget = gate.widgets.find(entry => entry.name === name);
            return [setting, {value: widget.value, disabled: Boolean(widget.disabled || widget.options?.disabled)}];
        }));
    }""", {**ids, "names": {"strength": STRENGTH, "method": METHOD}})


def move_slider(page, ids, modern, key, value):
    if modern:
        strength_label(page).locator("..").get_by_role("slider").press(key)
    else:
        adjust(page, ids, STRENGTH, value)


def request_at(page, index):
    page.wait_for_function("index => window.colorRequests.length > index", arg=index)
    return page.evaluate("index => window.colorRequests[index].request", index)


def respond(page, index, request, token, images, workflow=None, **extra):
    payload = {key: request[key] for key in ("candidate_id", "revision", "strength", "method")}
    payload.update(token=token, images=[preview(name) for name in images], summary="Fixture applied")
    payload.update(extra)
    if workflow is not None:
        payload["workflow"] = workflow
    page.evaluate("""([index, payload]) => window.colorRequests[index].resolve(new Response(
        JSON.stringify(payload), {headers: {'Content-Type': 'application/json'}}
    ))""", [index, payload])


def respond_with_error(page, index):
    page.evaluate("""index => window.colorRequests[index].resolve(new Response(
        JSON.stringify({error: 'Fixture apply failed'}),
        {status: 500, headers: {'Content-Type': 'application/json'}}
    ))""", index)


def assert_image(image, filename):
    expect(image).to_have_attribute("src", re.compile(re.escape(filename)), timeout=10000)


def assert_request_count_after_debounce(page, count):
    page.wait_for_timeout(250)
    assert page.evaluate("window.colorRequests.length") == count


def workflow_strength(page, ids):
    return page.evaluate("""({gateId, name}) => {
        const gate = window.comfyAPI.app.app.graph.getNodeById(gateId);
        const node = gate._eagleReviewView.candidate?.workflow?.nodes.find(n => String(n.id) === String(gateId));
        return node?.widgets_values_named?.[name];
    }""", {**ids, "name": STRENGTH})


def run_case(browser, frontend, modern):
    canvas_mode = "nodes2" if modern else "classic"
    context = browser.new_context(viewport={"width": 1700, "height": 1050})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors, prompts = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: prompts.append(req.url) if urlsplit(req.url).path in ("/prompt", "/api/prompt") and req.method == "POST" else None)
    install_fixture(page, ORIGIN, modern, False, "legacy", frontend)
    page.route(re.compile(r"/(?:api/)?extensions$"), lambda route: route.fulfill(json=[EAGLE_PREFIX + "js/review_gate.js"]))
    page.route(re.compile(r"/(?:api/)?object_info$"), lambda route: route.fulfill(json=definitions()))
    png = draw_image("#7843be", (80, 56))
    held_images = {}
    blocked_names = {"applied-a.png", "applied-b.png"}

    def serve_image(route):
        name = parse_qs(urlsplit(route.request.url).query).get("filename", [""])[0]
        if name in blocked_names:
            held_images.setdefault(name, []).append(route)
        else:
            route.fulfill(content_type="image/png", body=png)

    def finish_image(name):
        assert held_images.get(name), f"{name} should still be decoding"
        blocked_names.remove(name)
        for route in held_images.pop(name):
            route.fulfill(content_type="image/png", body=png)

    page.route(re.compile(r"/(?:api/)?view\?"), serve_image)
    try:
        page.goto(ORIGIN, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("!!window.LiteGraph?.registered_node_types?.EagleReviewGate", timeout=60000)
        ids = create_gate(page)
        saver_id = bind_live_fixture(page, ids)
        assert_control_state(page, ids, modern, False)
        set_reference(page, ids, True)

        old_refs = [preview("settled-ref.png")]
        emit_review(page, ids, "pending", candidate_id="settled", revision=0, strength=0,
                    method=METHODS[0], color_adjustable=True, token="old-token",
                    images=[preview("settled.png")], reference_images=old_refs)
        emit_review(page, ids, "approved")
        original = ["original-a.png", "original-b.png"]
        emit_review(page, ids, "pending", candidate_id="current", revision=0, strength=0,
                    method=METHODS[0], color_adjustable=True, token="first-token",
                    images=[preview(name) for name in original],
                    reference_images=[preview("reference.png")])
        panel = page.locator(".eg-review")
        image = panel.locator('img[alt="最终图像"]')
        approve = panel.get_by_role("button", name="继续下游")
        expect(approve).to_be_enabled()
        panel.get_by_role("button", name="下一张").click()
        assert_image(image, original[1])
        assert_control_state(page, ids, modern, True)

        move_slider(page, ids, modern, "End", 1)
        expect(approve).to_be_disabled()
        first = request_at(page, 0)
        move_slider(page, ids, modern, "ArrowLeft", 0.95)
        second = request_at(page, 1)
        assert first["strength"] == 1 and abs(second["strength"] - 0.95) < 1e-9, (first, second)
        assert str(first["node_id"]) == str(ids["gateId"])
        assert first["candidate_id"] == second["candidate_id"] == "current" and first["revision"] < second["revision"]
        assert first["method"] == second["method"] == METHODS[0], (first, second)
        assert page.evaluate("window.reviewApprovals") == []

        workflow = {"nodes": [{"id": ids["gateId"], "widgets_values_named": {STRENGTH: 0.95}}]}
        with page.expect_request(lambda req: "applied-b.png" in req.url, timeout=10000):
            respond(page, 1, second, "newer-token", ["applied-a.png", "applied-b.png"], workflow)
        expect(approve).to_be_disabled()
        panel.get_by_role("button", name="上一张").click()
        assert_image(image, original[0])
        if held_images.get("applied-a.png"):
            finish_image("applied-b.png")
        else:
            with page.expect_request(lambda req: "applied-a.png" in req.url, timeout=10000):
                finish_image("applied-b.png")
        expect(approve).to_be_disabled()
        finish_image("applied-a.png")
        expect(approve).to_be_enabled()
        assert_image(image, "applied-a.png")
        panel.get_by_role("button", name="下一张").click()
        assert_image(image, "applied-b.png")
        assert workflow_strength(page, ids) == 0.95

        respond(page, 0, first, "stale-token", ["stale-a.png", "stale-b.png"])
        panel.get_by_role("button", name="上一轮").click()
        assert_image(image, "settled.png")
        expect(approve).to_be_disabled()
        assert "settled-ref.png" in panel.locator('img[alt="对比图像"]').get_attribute("src")
        historical = color_widget_state(page, ids)
        assert all(widget["disabled"] for widget in historical.values()), historical
        adjust(page, ids, STRENGTH, 0.5)
        adjust(page, ids, METHOD, METHODS[1])
        assert_request_count_after_debounce(page, 2)
        assert color_widget_state(page, ids) == historical
        assert_image(image, "settled.png")
        panel.get_by_role("button", name="本轮").click()
        assert_image(image, "applied-b.png")
        assert all(not widget["disabled"] for widget in color_widget_state(page, ids).values())

        move_slider(page, ids, modern, "Home", 0)
        reset = request_at(page, 2)
        assert reset["strength"] == 0 and reset["candidate_id"] == "current", reset
        respond(page, 2, reset, "reset-token", original)
        assert_image(image, original[1])
        expect(approve).to_be_enabled()

        page.evaluate("""({gateId, changes}) => {
            const app = window.comfyAPI.app.app;
            const gate = app.graph.getNodeById(gateId);
            for (const [name, value] of Object.entries(changes)) {
                const widget = gate.widgets.find(entry => entry.name === name);
                widget.value = value;
                widget.callback?.(value, app.canvas, gate);
            }
        }""", {**ids, "changes": {METHOD: METHODS[1], STRENGTH: 1}})
        changed = request_at(page, 3)
        assert changed["method"] == METHODS[1] and changed["strength"] == 1, changed
        respond_with_error(page, 3)
        expect(panel.get_by_text(re.compile("Fixture apply failed"))).to_be_visible(timeout=10000)
        expect(approve).to_be_disabled()
        assert_image(image, original[1])

        move_slider(page, ids, modern, "ArrowLeft", 0.95)
        retry = request_at(page, 4)
        assert retry["candidate_id"] == "current" and retry["revision"] > changed["revision"], retry
        respond(page, 4, retry, "approval-token", ["final-a.png", "final-b.png"])
        assert_image(image, "final-b.png")
        expect(approve).to_be_enabled()
        approve.click()
        page.wait_for_function("window.reviewApprovals.length === 1")
        queued = page.evaluate("window.reviewApprovals[0]")
        assert queued["targets"] == [saver_id], queued
        assert queued["inputs"]["确认令牌"] == "approval-token", queued

        emit_review(page, ids, "approved")
        adjust(page, ids, METHOD, METHODS[2])
        reopened = request_at(page, 5)
        assert reopened["candidate_id"] == "current" and reopened["method"] == METHODS[2]
        respond(page, 5, reopened, "reopened-token", ["final-a.png", "final-b.png"])
        expect(approve).to_be_enabled()
        assert_request_count_after_debounce(page, 6)
        set_reference(page, ids, False)
        assert_control_state(page, ids, modern, False)
        panel.get_by_role("button", name="上一轮").click()
        assert_image(image, "settled.png")
        assert "settled-ref.png" in panel.locator('img[alt="对比图像"]').get_attribute("src")

        panel.get_by_role("button", name="本轮").click()
        set_reference(page, ids, True)
        preferences = {key: value["value"] for key, value in color_widget_state(page, ids).items()}
        emit_review(page, ids, "pending", candidate_id="abandoned", revision=0,
                    **preferences, color_adjustable=True, token="abandoned-token",
                    images=[preview("abandoned.png")], reference_images=[preview("abandoned-ref.png")])
        adjust(page, ids, STRENGTH, 0.5)
        abandoned = request_at(page, 6)
        emit_review(page, ids, "upstream")
        expect(approve).to_be_disabled()
        preferences = {key: value["value"] for key, value in color_widget_state(page, ids).items()}
        adjust(page, ids, STRENGTH, 0.35)
        assert_request_count_after_debounce(page, 7)
        emit_review(page, ids, "pending", candidate_id="fresh", revision=0,
                    **preferences, color_adjustable=True, token="fresh-token",
                    images=[preview("fresh.png")], reference_images=[preview("fresh-ref.png")])
        respond(page, 6, abandoned, "abandoned-result-token", ["abandoned-result.png"])
        reconciled = request_at(page, 7)
        assert reconciled["candidate_id"] == "fresh" and reconciled["strength"] == 0.35, reconciled
        expect(approve).to_be_disabled()
        assert_image(image, "fresh.png")
        respond(page, 7, reconciled, "reconciled-token", ["reconciled.png"])
        assert_image(image, "reconciled.png")
        expect(approve).to_be_enabled()

        adjust(page, ids, STRENGTH, 0.75)
        disconnected = request_at(page, 8)
        assert disconnected["candidate_id"] == "fresh", disconnected
        set_reference(page, ids, False)
        respond(page, 8, disconnected, "disconnected-result-token", ["disconnected-result.png"])
        assert_control_state(page, ids, modern, False)
        adjust(page, ids, STRENGTH, 1)
        assert_request_count_after_debounce(page, 9)
        assert_image(image, "reconciled.png")
        expect(approve).to_be_disabled()
        panel.get_by_role("button", name="上一轮").click()
        assert_image(image, "abandoned.png")
        assert "abandoned-ref.png" in panel.locator('img[alt="对比图像"]').get_attribute("src")

        panel.get_by_role("button", name="本轮").click()
        set_reference(page, ids, True)
        preferences = {key: value["value"] for key, value in color_widget_state(page, ids).items()}
        emit_review(page, ids, "pending", candidate_id="all-methods", revision=0,
                    **preferences, color_adjustable=True, token="methods-token",
                    images=[preview("methods-original.png")], reference_images=[preview("methods-ref.png")])
        for index, method in enumerate(METHODS, 9):
            adjust(page, ids, METHOD, method)
            selected = request_at(page, index)
            assert selected["method"] == method, selected
            respond(page, index, selected, f"method-token-{index}", [f"method-{index}.png"])
            assert_image(image, f"method-{index}.png")
            expect(approve).to_be_enabled()
            serialized = page.evaluate("""async ({gateId, name}) => {
                const {output} = await window.comfyAPI.app.app.graphToPrompt();
                return output[String(gateId)].inputs[name];
            }""", {**ids, "name": METHOD})
            assert serialized == method, (serialized, method)

        assert not prompts and not errors, (prompts, errors)
        print(f"{canvas_mode} live review color ordering, original reset, approval and history passed", flush=True)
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

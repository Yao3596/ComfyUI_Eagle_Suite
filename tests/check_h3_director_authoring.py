"""Verify Director authoring and serial card renders with a mock ComfyUI queue."""

import argparse
import json
from pathlib import Path
from urllib.parse import urlparse
from uuid import UUID

from playwright.sync_api import sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, ROOT, install_fixture
from check_h3_reference_drop import definitions


ORIGIN = "http://127.0.0.1:8189"
LOOP_START = "EagleH3NativeLoopStartNode"
LOOP_END = "EagleH3NativeLoopEndNode"
CARD_MARKER = "eagle_h3_card_render"


def node_definitions():
    nodes = definitions()
    for name, inputs, outputs, output_node in (
        (LOOP_START, {"plan": ["H3_CHAIN_PLAN"], "run_name_override": ["STRING", {"default": "fixture"}]},
         ["EAGLE_H3_FLOW", "EAGLE_H3_STATE"], False),
        (LOOP_END, {"flow": ["EAGLE_H3_FLOW"], "state": ["EAGLE_H3_STATE"]}, [], True),
    ):
        nodes[name] = {
            "name": name, "display_name": name, "description": "",
            "python_module": "custom_nodes.ComfyUI_Eagle_Suite", "category": "Eagle Suite/H3",
            "input": {"required": inputs}, "input_order": {"required": list(inputs)},
            "output": outputs, "output_name": outputs, "output_is_list": [False] * len(outputs),
            "output_node": output_node,
        }
    return nodes


def run(browser, frontend, web, modern):
    with browser.new_context(viewport={"width": 2000, "height": 1300}) as context:
        page = context.new_page()
        jobs = []
        page_errors = []
        page.on("pageerror", lambda error: page_errors.append(str(error)))
        install_fixture(page, ORIGIN, modern, False, "legacy", frontend)

        def fixture(route):
            path = urlparse(route.request.url).path
            endpoint = path.removeprefix("/api")
            if endpoint == "/extensions":
                return route.fulfill(json=[EAGLE_PREFIX + "js/h3_director.js"])
            if endpoint == "/object_info":
                return route.fulfill(json=node_definitions())
            if endpoint == "/eaglePromptPresets/director_skills/list":
                return route.fulfill(json={"success": True, "data": []})
            if endpoint == "/prompt" and route.request.method == "POST":
                job = route.request.post_data_json
                jobs.append(job)
                director = next(entry for entry in job["prompt"].values()
                                if entry["class_type"] == "EagleH3DirectorNode")
                marker = director.get("_meta", {}).get(CARD_MARKER)
                request = json.loads(director["inputs"].get("skill_request") or "{}")
                prompt_id = (marker or {}).get("id") or request.get("executionId") or f"fixture-{len(jobs)}"
                return route.fulfill(json={"prompt_id": prompt_id, "number": len(jobs), "node_errors": {}})
            if path.startswith(EAGLE_PREFIX):
                return route.fulfill(path=web / path.removeprefix(EAGLE_PREFIX))
            return route.fallback()

        page.route("**/*", fixture)
        page.goto(ORIGIN, wait_until="domcontentloaded")
        page.wait_for_function("!!window.LiteGraph?.registered_node_types?.EagleH3DirectorNode")

        def wait_for_submission(expected):
            for _ in range(60):
                if len(jobs) >= expected:
                    break
                page.wait_for_timeout(50)
            assert len(jobs) == expected, (
                modern, "missing or duplicate queue submission", expected, len(jobs),
                page.locator(".h3d-root [role=status]").all_inner_texts(), page_errors,
            )
            page.wait_for_function("!window.comfyAPI.app.app.processingQueue")
            return jobs[-1]

        def wait_for_job(expected):
            job = wait_for_submission(expected)
            [director_id] = job["partial_execution_targets"]
            director = job["prompt"][director_id]
            assert CARD_MARKER not in director.get("_meta", {})
            request = json.loads(director["inputs"]["skill_request"])
            return job, director_id, request

        def emit(name, detail):
            page.evaluate("""async ([name, detail]) => {
                const { api } = await import('/scripts/api.js');
                api.dispatchEvent(new CustomEvent(name, { detail }));
            }""", [name, detail])

        def return_result(director_id, request, **fields):
            emit("h3_director_skill_result", {**request, **fields, "node_id": director_id})

        def saved_state():
            return page.evaluate("""() => {
                const node = window.comfyAPI.app.app.graph._nodes.find(n => n.type === "EagleH3DirectorNode");
                return JSON.parse(node._h3FlushState());
            }""")

        page.evaluate(r"""() => {
            const app = window.comfyAPI.app.app;
            const nativeQueue = app.queuePrompt;
            app.queuePrompt = async function(...args) { await nativeQueue.apply(this, args); };
            app.graph.clear();
            const node = window.LiteGraph.createNode("EagleH3DirectorNode");
            const start = window.LiteGraph.createNode("EagleH3NativeLoopStartNode");
            const end = window.LiteGraph.createNode("EagleH3NativeLoopEndNode");
            node.pos = [50, 60];
            start.pos = [2400, 60];
            end.pos = [2700, 60];
            app.graph.add(node);
            app.graph.add(start);
            app.graph.add(end);
            node.connect(0, start, 0);
            start.connect(0, end, 0);
            start.connect(1, end, 1);
            node.setSize([1520, 1030]);
            app.canvas.ds.scale = 0.85;
            app.canvas.ds.offset = [0, 0];
            node._h3FlushState();
            const widget = node.widgets.find(w => w.name === "h3_state");
            const state = JSON.parse(widget.value);
            state.scenes[0].title = "Before title";
            state.scenes[0].preamble = "Scene with a chair\n<d>[Host] Before</d>";
            state.scenes[0].dialogues = [{ id: 1, role: "Host", text: "Before", time: "00:01.000" }];
            state.scenes.push({ ...state.scenes[0], id: 2, title: "Second scene" });
            state.project.workflowType = "ai_drama";
            state.project.skill.tasks = ["script"];
            state.project.skill.scheduleMode = "manual";
            state.project.skill.scheduleMinSeconds = 4;
            state.project.mediaRefs = [{
                id: "old-motion", type: "video", filename: "h3_director/old.mp4", name: "Old motion",
                role: "motion_reference", duration: 3, trimEnd: 3
            }];
            widget.value = JSON.stringify(state);
            node._h3ReloadState();
            app.canvas.setDirty(true, true);
        }""")
        title = page.locator(".h3d-root input[placeholder='如：山道夜雨独行']")
        title.fill("After title")
        page.locator(".h3d-atomic-editor").fill("Scene with a chair\n<d>[Host] After</d>")
        saved, submitted = page.evaluate("""async () => {
            const app = window.comfyAPI.app.app;
            const node = app.graph._nodes.find(n => n.type === "EagleH3DirectorNode");
            const workflow = app.graph.serialize().nodes.find(n => String(n.id) === String(node.id));
            const index = node.widgets.findIndex(w => w.name === "h3_state");
            const { output } = await app.graphToPrompt();
            return [JSON.parse(workflow.widgets_values[index]), JSON.parse(output[node.id].inputs.h3_state)];
        }""")
        for state in (saved, submitted):
            assert state["scenes"][0]["title"] == "After title"
            assert state["scenes"][0]["dialogues"] == [
                {"id": 1, "role": "Host", "text": "After", "time": "00:01.000"}
            ]

        page.locator(".h3d-tabs .h3d-tab").filter(has_text="台词").click()
        page.locator(".h3d-dlg button.danger").first.click()
        scene = page.evaluate("""() => {
            const app = window.comfyAPI.app.app;
            const node = app.graph._nodes.find(n => n.type === "EagleH3DirectorNode");
            const serialized = app.graph.serialize().nodes.find(n => String(n.id) === String(node.id));
            const i = node.widgets.findIndex(w => w.name === "h3_state");
            return JSON.parse(serialized.widgets_values[i]).scenes[0];
        }""")
        assert scene["dialogues"] == []
        assert "<d>" not in scene["preamble"]
        page.locator(".h3d-tabs .h3d-tab").filter(has_text="生成").click()
        page.get_by_role("button", name="生成已有 2 场", exact=True).click()
        for scene_id in (1, 2):
            job, director_id, request = wait_for_job(scene_id)
            assert request["sceneId"] == scene_id
            assert request["generationMode"] == "standard"
            assert "continuation" not in request and "timing" not in request
            serialized = next(n for n in job["extra_data"]["extra_pnginfo"]["workflow"]["nodes"]
                              if str(n["id"]) == director_id)
            assert not any("requestId" in value for value in serialized["widgets_values"]
                           if isinstance(value, str) and value.startswith('{"run":true'))
            return_result(director_id, request, preamble=f"Generated scene {scene_id}", scheduledSeconds=14)
        page.locator(".h3d-mini").get_by_text("场景内容已更新 2/2", exact=True).first.wait_for()
        assert len(jobs) == 2, (modern, "scene generation submitted a final downstream job")
        assert [scene["defaultSeconds"] for scene in saved_state()["scenes"]] == [7, 7]

        page.get_by_label("场景时长调度", exact=True).select_option("model")
        page.get_by_label("生成方式", exact=True).select_option("variation")
        page.get_by_role("button", name="生成当前").click()
        _, director_id, request = wait_for_job(3)
        assert request["generationMode"] == "variation" and request["timing"] == {"original": 7, "min": 4, "max": 15}
        return_result(director_id, request, preamble="A variation of the first scene", scheduledSeconds=6.5)
        page.get_by_role("button", name="生成当前").wait_for()
        assert saved_state()["scenes"][0]["defaultSeconds"] == 6.5

        page.get_by_label("生成方式", exact=True).select_option("card")
        page.get_by_role("button", name="生成当前").click()
        _, director_id, request = wait_for_job(4)
        assert request["generationMode"] == "card" and request["operation"] == "card_round"
        assert "continuation" not in request
        assert request["timing"] == {"original": 6.5, "min": 4, "max": 15}
        first_card = {"preamble": "Card-guided first scene", "tags": ["quiet portrait", "slow dolly"]}
        return_result(director_id, request, preamble=first_card["preamble"], creativeTags=first_card["tags"],
                      scheduledSeconds=50)
        state_before = saved_state()
        assert state_before["scenes"][0]["defaultSeconds"] == 6.5
        assert state_before["scenes"][0]["creativeTags"] == first_card["tags"]
        assert state_before["project"]["skill"]["cardRoundHistory"] == [first_card]
        assert state_before["project"]["storyMemory"] == []

        page.locator(".h3d-topbar select").filter(has=page.locator('option[value="r2v"]')).select_option("r2v")
        page.get_by_label("锁定本场时长").nth(1).check()
        page.get_by_role("button", name="项目设定", exact=True).click()
        page.get_by_text("剧情走向与前情", exact=False).first.click()
        page.get_by_label("续写时带上上一段视频", exact=True).check()
        page.get_by_label("剧情大纲", exact=True).fill("The next scene should reach the pier.")
        video = {"filename": "media_continuation_" + "fade" * 8 + ".mp4", "type": "input",
                 "subfolder": "h3_director", "duration": 2.5}
        result = {"status": "ok", "run_id": "fixture-story", "run_key": "dead" * 8, "index": 1, "revision": 2, "scene_id": "2",
                  "frame": {"filename": "bead" * 8 + ".png", "type": "temp", "subfolder": "eagle_h3_continuations"},
                  "video": video}
        page.evaluate("""data => window.comfyAPI.app.app.graph._nodes
            .find(n => n.type === "EagleH3DirectorNode")._h3ReceiveContinuationFrame(data)""", result)
        page.get_by_alt_text("上一段已批准尾帧").wait_for()
        assert len(jobs) == 4, "Receiving a review take must never start a queue"
        before = saved_state()
        page.get_by_role("button", name="续写下一段").click()
        job, director_id, request = wait_for_job(5)
        assert request["operation"] == "continue_scene" and request["sceneId"] == 2
        assert request["continuation"]["frame"] == result["frame"]
        binding = {**video, "slot": 2}
        assert request["continuation"]["video"] == binding, request["continuation"]["video"]
        # A lock protects the existing scene. The new scene has its own duration.
        assert request["includeRecap"] is True
        assert request["timing"] == {"original": 7, "min": 4, "max": 15}
        authoring_input = json.loads(job["prompt"][director_id]["inputs"]["h3_state"])
        assert authoring_input["project"]["storyOutline"] == "The next scene should reach the pier."
        return_result(director_id, request, sceneTitle="The pier", preamble="Next story beat", scheduledSeconds=9,
                      storyRecap="The light is still on.", continuationVideo=binding, memoryRecord={"sceneId": 2})
        after = saved_state()
        assert after["scenes"][:2] == before["scenes"]
        assert after["project"]["mediaRefs"] == before["project"]["mediaRefs"]
        assert after["scenes"][2]["preamble"] == "Next story beat"
        assert after["scenes"][2]["title"] == "The pier" and after["scenes"][2]["defaultSeconds"] == 9
        assert after["scenes"][2]["narrativeContinuation"] is True
        assert after["scenes"][2]["continuationVideo"] == binding
        assert after["project"]["storyMemory"][0]["summary"] == "The light is still on."
        assert after["project"]["generationHistory"][-1]["sceneId"] == 3
        assert result["frame"]["filename"] not in json.dumps(after)
        page.wait_for_timeout(150)
        assert len(jobs) == 5, "Writing the next scene must not launch the video graph"

        page.get_by_label("生成方式", exact=True).select_option("standard")
        page.get_by_role("button", name="生成当前").click()
        _, _, request = wait_for_job(6)
        assert request["executionId"]
        emit("execution_interrupted", {"prompt_id": request["executionId"]})
        page.get_by_text("执行已中断", exact=False).first.wait_for()
        assert len(jobs) == 6 and page.get_by_role("button", name="生成当前").is_enabled()

        page.evaluate("""async () => {
            const app = window.comfyAPI.app.app;
            await app.loadGraphData(app.graph.serialize());
        }""")
        page.wait_for_function("""!!window.comfyAPI.app.app.graph._nodes
            .find(n => n.type === "EagleH3DirectorNode")?._h3FlushState""")
        restored = saved_state()
        assert restored["scenes"] == after["scenes"]
        assert restored["project"]["mediaRefs"] == before["project"]["mediaRefs"]
        assert restored["project"]["returnContinuationVideo"] is True
        print(f"Nodes {2 if modern else 1}.0 Director authoring, approved-tail video and workflow reload PASS")

        page.locator(".h3d-tabs .h3d-tab").filter(has_text="生成").click()
        page.get_by_label("生成方式", exact=True).select_option("card")
        page.get_by_label("场景时长调度", exact=True).select_option("manual")
        page.get_by_label("抽卡轮数", exact=True).fill("2")
        expected_jobs = len(jobs)
        page.get_by_role("button", name="运行抽卡循环", exact=True).click()

        history = [first_card]
        prompt_ids = {"unrelated-prompt"}
        last_render_id = "unrelated-prompt"
        for round_number in (1, 2):
            round_cards = []
            for scene_id in (1, 2, 3):
                expected_jobs += 1
                _, director_id, request = wait_for_job(expected_jobs)
                assert request["operation"] == "card_round" and request["generationMode"] == "card"
                assert request["sceneId"] == scene_id and "timing" not in request
                assert request["recentPrompts"] == [card["preamble"] for card in history]
                assert request["recentTags"] == [card["tags"] for card in history]
                assert request["executionId"] and request["executionId"] not in prompt_ids
                prompt_ids.add(request["executionId"])
                card = {"preamble": f"Round {round_number} scene {scene_id} script",
                        "tags": [f"round {round_number} scene {scene_id} angle", "side lighting"]}
                return_result(director_id, request, preamble=card["preamble"], creativeTags=card["tags"])
                history.append(card)
                round_cards.append(card)

            expected_jobs += 1
            render = wait_for_submission(expected_jobs)
            assert not render.get("partial_execution_targets")
            entries = render["prompt"]
            director = entries[director_id]
            marked = [node_id for node_id, entry in entries.items() if CARD_MARKER in entry.get("_meta", {})]
            assert marked == [director_id]
            marker = director["_meta"][CARD_MARKER]
            assert set(marker) == {"id", "round"} and marker["round"] == round_number
            render_id = marker["id"]
            assert str(UUID(render_id)) == render_id and render_id not in prompt_ids
            prompt_ids.add(render_id)
            assert not director["inputs"].get("skill_request")
            state = json.loads(director["inputs"]["h3_state"])
            assert [scene["preamble"] for scene in state["scenes"]] == [card["preamble"] for card in round_cards]
            assert [scene["creativeTags"] for scene in state["scenes"]] == [card["tags"] for card in round_cards]
            assert state["scenes"][2]["continuationVideo"] == binding
            start_id, = [node_id for node_id, entry in entries.items() if entry["class_type"] == LOOP_START]
            end_id, = [node_id for node_id, entry in entries.items() if entry["class_type"] == LOOP_END]
            assert entries[start_id]["inputs"]["plan"] == [director_id, 0]
            assert entries[end_id]["inputs"] == {"flow": [start_id, 0], "state": [start_id, 1]}
            workflow = render["extra_data"]["extra_pnginfo"]["workflow"]
            assert CARD_MARKER not in json.dumps(workflow)

            emit("executed", {"prompt_id": render_id, "node": end_id, "display_node": end_id,
                              "output": {"h3_review": [{"run_name": f"fixture-card-{render_id}",
                                                        "mode": "auto", "decision": "approve",
                                                        "awaiting_review": False}]}})
            emit("execution_success", {"prompt_id": last_render_id})
            page.wait_for_timeout(150)
            assert len(jobs) == expected_jobs, "A stale success or an intermediate review advanced the card loop"
            emit("execution_success", {"prompt_id": render_id})
            last_render_id = render_id

        page.get_by_role("status").get_by_text("已完成 2 轮抽卡", exact=True).wait_for()
        emit("execution_success", {"prompt_id": last_render_id})
        page.wait_for_timeout(150)
        assert len(jobs) == expected_jobs == 14
        card_skill = saved_state()["project"]["skill"]
        assert card_skill["cardRounds"] == 2 and card_skill["generationMode"] == "card"
        assert card_skill["cardRoundHistory"] == history
        print(f"Nodes {2 if modern else 1}.0 two serial Director card rounds with private render receipts PASS")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--web-dir", type=Path, default=ROOT / "web")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        with playwright.chromium.launch(channel="chrome", headless=True) as browser:
            for modern in (False, True):
                run(browser, args.frontend_dir, args.web_dir, modern)


if __name__ == "__main__":
    main()

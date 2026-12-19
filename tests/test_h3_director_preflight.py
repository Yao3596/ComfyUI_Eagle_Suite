"""Director preflight contracts for multi-scene authoring and workload notices."""

import importlib.util
import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

import requests


REPO = pathlib.Path(__file__).resolve().parents[1]
COMFY_ROOT = os.environ.get("COMFYUI_ROOT")
if COMFY_ROOT:
    sys.path.insert(0, str(pathlib.Path(COMFY_ROOT).expanduser()))
SPEC = importlib.util.spec_from_file_location(
    "eagle_suite_test_package",
    REPO / "__init__.py",
    submodule_search_locations=[str(REPO)],
)
PACKAGE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = PACKAGE
SPEC.loader.exec_module(PACKAGE)

from eagle_suite_test_package.eagle_suite.h3_director_node import (
    EagleH3DirectorNode,
    _attach_connected_stage_preflight,
    _build_plan_preflight,
    _connected_stage_workload,
    _run_api,
    run_director_skill,
)


def valid_shot(index):
    return {
        "id": f"scene_{index:02d}",
        "prompt": (
            "integrated_multimodal_description:\n镜头内容\n"
            "overall_soundscape:\n环境声\n"
            "non_diegetic_music:\n无"
        ),
        "raw_frames": 192,
        "delivered_frames": 168,
        "generation_start_frame": (index - 1) * 168,
        "duration_seconds": 7,
    }


class IpTwoStageTests(unittest.TestCase):
    module = "eagle_suite_test_package.eagle_suite.h3_director_node"
    project = {
        "mode": "r2v", "fps": 24,
        "skill": {"readReferenceImages": True},
        "mediaRefs": [
            {"type": "image", "filename": "turnaround.png", "role": "subject_person"},
            {"type": "image", "filename": "opening.png", "role": "first_frame"},
        ],
    }
    scene = {"id": 1, "defaultSeconds": 7, "lockTiming": True}
    request = {"sceneId": 1, "generationMode": "ip_two_stage", "tasks": ["script"]}
    brief = {"visibleFacts": "Daylight in a workshop.", "performance": "Robot blinks.", "beats": ["Blink and settle."]}
    draft = {
        "sceneTitle": "Workshop",
        "preamble": "[Shot 1]\nStart at <Picture 2>. The robot blinks.",
        "shots": [{"time": "00:00.000", "estSeconds": 7, "content": "Begin at <Picture 2>. The robot blinks."}],
        "music": "",
    }

    def test_passes_brief_and_reference_sheet_to_the_second_stage(self):
        sheet = object()
        bad = {**self.draft, "shots": [{**self.draft["shots"][0], "time": "00:01.000"}]}
        with (
            patch(self.module + "._select_transport", return_value=("api", {})),
            patch(self.module + "._skill_reference_sheet", return_value=(sheet, "Two labeled images.")),
            patch(self.module + "._call_llm", side_effect=list(map(json.dumps, (self.brief, bad, self.draft)))) as llm,
        ):
            result = run_director_skill(self.project, [self.scene], self.request)

        self.assertIsNone(result["error"])
        self.assertEqual(result["shots"], self.draft["shots"])
        self.assertEqual(result["motionBrief"]["beats"], self.brief["beats"])
        self.assertEqual(llm.call_count, 3)
        self.assertIn("Blink and settle.", llm.call_args_list[1].args[3])
        self.assertIn("第一镜从它的环境", llm.call_args_list[1].args[3])
        self.assertIn("上次输出校验失败", llm.call_args_list[2].args[3])
        self.assertTrue(all(call.kwargs["image"] is sheet for call in llm.call_args_list))

    def test_disabling_the_opening_image_stops_before_calling_the_model(self):
        scene = {**self.scene, "disabledTokens": ["<Picture 2>"]}
        with patch(self.module + "._call_llm") as llm:
            result = run_director_skill(self.project, [scene], self.request)

        self.assertIn("首帧锚点", result["error"])
        self.assertEqual("ip_reference_setup", result["errorCode"])
        llm.assert_not_called()

    def test_character_sheets_without_opening_image_keep_two_stages_and_original_tags(self):
        project = {**self.project, "mediaRefs": [
            {"type": "image", "filename": f"cast-{i}.png", "role": "subject_person"}
            for i in range(1, 7)
        ]}
        scene = {**self.scene, "castTags": ["<Picture 2>", "<Picture 5>"], "disabledTokens": ["<Picture 5>"]}
        sheet = object()
        wrong_cast = {**self.draft, "preamble": "Wrong character <Picture 5>."}
        with (
            patch(self.module + "._select_transport", return_value=("api", {})),
            patch(self.module + "._skill_reference_sheet", return_value=(sheet, "Cast sheet.")) as compose,
            patch(self.module + "._call_llm", side_effect=list(map(json.dumps, (self.brief, wrong_cast, self.draft)))) as llm,
        ):
            result = run_director_skill(project, [scene], self.request)

        self.assertIsNone(result["error"], result)
        self.assertEqual(result["shots"], self.draft["shots"])
        self.assertEqual(result["motionBrief"]["beats"], self.brief["beats"])
        self.assertEqual(["<Picture 2>"], [tag for tag, _ in compose.call_args.args[0]])
        self.assertEqual(llm.call_count, 3)
        for call in llm.call_args_list:
            self.assertIs(sheet, call.kwargs["image"])
            self.assertIn("本场没有指定首帧", call.args[3])
            self.assertNotIn("明确首帧锚点", call.args[3])
        self.assertIn("上次输出校验失败", llm.call_args.args[3])

    def test_ip_reference_setup_reports_the_actual_problem_before_calling_the_model(self):
        opening = self.project["mediaRefs"][1]
        for settings, message in (
            ({"mode": "t2v"}, "Ref2VA · 全能参考"),
            ({"skill": {"readReferenceImages": False}}, "AI 读取参考图"),
            ({"mediaRefs": []}, "至少启用一张参考图"),
            ({"mediaRefs": [opening, {**opening, "filename": "other.png"}]}, "多张"),
        ):
            with self.subTest(message=message), patch(self.module + "._call_llm") as llm:
                result = run_director_skill({**self.project, **settings}, [self.scene], self.request)
                self.assertEqual("ip_reference_setup", result["errorCode"])
                self.assertIn(message, result["error"])
                llm.assert_not_called()


class DirectorPreflightTests(unittest.TestCase):
    def setUp(self):
        self.plan = {
            "shots": [valid_shot(1), valid_shot(2)],
            "compatibility": {"width": 960, "height": 544},
            "reference_media": [],
        }
        self.project = {
            "mode": "t2v",
            "referencePolicy": "off",
            "workflowType": "character_interaction",
            "interaction": {"outputMode": "single_loop"},
        }

    def test_api_read_timeout_reports_waiting_for_the_remote_model(self):
        from PIL import Image

        transport = {"key": "test", "base": "https://example.invalid/v1", "model": "test-model"}
        with patch("requests.post", side_effect=requests.ReadTimeout):
            for image in (None, Image.new("RGB", (2, 2))):
                with self.subTest(vision=image is not None), self.assertRaisesRegex(RuntimeError, "等待模型响应超时"):
                    _run_api(transport, "system", "prompt", 0.1, image=image)

    def test_node_prioritizes_connected_skills_and_keeps_internal_fallbacks(self):
        self.project["director_skill"] = (
            "## Saved camera\n\n> id: camera | tasks: script, shots\n\nINTERNAL_STATIC\n\n---\n\n"
            "## Lighting\n\n> id: lighting | tasks: script\n\nINTERNAL_LIGHTING"
        )
        external = "## Connected camera\n\n> id: camera | tasks: script, shots\n\nEXTERNAL_TRACKING"
        state = json.dumps({"project": self.project, "scenes": [{"id": 1}]})
        req = {"run": True, "sceneId": 1, "tasks": ["script"]}
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", return_value='{"preamble":"tracking shot"}'
        ) as llm:
            EagleH3DirectorNode().execute(h3_state=state, skill_request=json.dumps(req), director_skill=external)
            prompt = llm.call_args.args[3]
            self.assertLess(prompt.index("EXTERNAL_TRACKING"), prompt.index("INTERNAL_LIGHTING"))
            self.assertNotIn("INTERNAL_STATIC", prompt)
            self.assertIn("以外接技能为准", prompt)

            req["skillPolicy"] = "external_only"
            EagleH3DirectorNode().execute(h3_state=state, skill_request=json.dumps(req), director_skill=external)
            prompt = llm.call_args.args[3]
            self.assertIn("EXTERNAL_TRACKING", prompt)
            self.assertNotIn("INTERNAL_LIGHTING", prompt)
            self.assertNotIn("Internal directing profile", prompt)

            req["skillPolicy"] = "internal_only"
            EagleH3DirectorNode().execute(h3_state=state, skill_request=json.dumps(req), director_skill=external)
            prompt = llm.call_args.args[3]
            self.assertIn("Internal directing profile", prompt)
            self.assertNotIn("EXTERNAL_TRACKING", prompt)

            req["skillPolicy"] = "merge"
            EagleH3DirectorNode().execute(h3_state=state, skill_request=json.dumps(req), director_skill="")
            self.assertIn("INTERNAL_STATIC", llm.call_args.args[3])

    def test_story_plan_uses_saved_skill_policy_when_request_omits_it(self):
        self.project["skill"] = {"skillPolicy": "external_only"}
        self.project["director_skill"] = "## Embedded\n\n> id: old | tasks: script\n\nLOCAL_EMBEDDED"
        external = "## Connected\n\n> id: camera | tasks: shots\n\nEXTERNAL_SHOT_RULE"
        response = '{"foundation":"archive","storyOutline":"key","scenes":[{"title":"door","storyBeat":"open door"}]}'
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", return_value=response
        ) as llm:
            result = run_director_skill(self.project, [], {"operation": "plan_story"}, director_skill=external)
        self.assertIsNone(result["error"], result)
        self.assertEqual("external_only", result["skill_policy"])
        self.assertIn("EXTERNAL_SHOT_RULE", llm.call_args.args[2])
        self.assertNotIn("LOCAL_EMBEDDED", llm.call_args.args[2])

    def test_project_plan_generates_opening_and_scenes_without_existing_targets(self):
        self.project.update({
            "foundation": "用户设定：深夜档案馆",
            "skill": {"scheduleMode": "model", "scheduleMinSeconds": 4, "scheduleMaxSeconds": 10},
        })
        request = {"operation": "plan_story", "sceneLimit": 3, "hint": "需要有钥匙线索"}
        output = (
            '{"foundation":"陌生人调查旧城","storyOutline":"找回档案",'
            '"scenes":[{"title":"发现钥匙","storyBeat":"她从柜中取出钥匙",'
            '"endState":"钥匙抬到胸前","scheduledSeconds":"5 秒"},'
            '{"title":"试开铁门","storyBeat":"她尝试用钥匙开门","scheduledSeconds":13}]}'
        )
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", return_value=output
        ) as llm:
            result = run_director_skill(self.project, [], request)
        self.assertIsNone(result["error"], result)
        self.assertIn("深夜档案馆", llm.call_args.args[3])
        plan = result["storyPlan"]
        self.assertEqual("用户设定：深夜档案馆", plan["foundation"])
        self.assertEqual(["发现钥匙", "试开铁门"], [scene["title"] for scene in plan["scenes"]])
        self.assertEqual([5.0, 10.0], [scene["defaultSeconds"] for scene in plan["scenes"]])

    def test_fresh_plan_uses_the_new_world_and_direction_instead_of_last_story(self):
        self.project.update({
            "foundation": "旧剧情的冷库", "storyOutline": "旧剧情的芯片",
            "storyWorld": "海边小镇", "storyDirection": "两人修好熄灭的灯塔",
            "skill": {"scheduleMode": "model", "scheduleMinSeconds": 3, "scheduleMaxSeconds": 9},
        })
        response = {
            "foundation": "海边小镇", "storyOutline": "找到故障并让灯亮起",
            "scenes": [
                {"title": "熄灭", "storyBeat": "检查灯塔电路", "scheduledSeconds": 4},
                {"title": "点亮", "storyBeat": "换上备用灯泡", "scheduledSeconds": 8},
            ],
        }
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", return_value=json.dumps(response)
        ) as llm:
            result = run_director_skill(self.project, [], {"operation": "plan_story", "sceneLimit": 3, "freshStory": True})
        self.assertIsNone(result["error"], result)
        prompt = llm.call_args.args[3]
        self.assertIn("海边小镇", prompt)
        self.assertIn("两人修好熄灭的灯塔", prompt)
        self.assertNotIn("旧剧情", prompt)
        self.assertEqual(result["storyPlan"]["storyOutline"], response["storyOutline"])
        self.assertEqual([4.0, 8.0], [scene["defaultSeconds"] for scene in result["storyPlan"]["scenes"]])

    def test_planned_scene_authors_at_its_planned_duration_from_new_context(self):
        project = {**self.project, "foundation": "旧场景", "generationHistory": [{"actions": ["旧动作"]}],
                   "storyDirection": "修好灯塔", "skill": {"scheduleMode": "model"}}
        request = {"sceneId": 22, "tasks": ["script", "shots", "dialogue"], "plannedStory": {
            "foundation": "海边小镇", "storyOutline": "修灯",
            "scenes": [{"id": 22, "title": "点亮", "defaultSeconds": 8, "lockTiming": True, "storyBeat": "替换灯泡"}],
        }}
        responses = [{"preamble": "Replace the lamp.", "scheduledSeconds": 15},
                     {"shots": [{"content": "The lamp lights up.", "estSeconds": 8}]},
                     {"dialogues": [{"role": "Nana", "text": "亮了。", "time": "00:06.000"}]}]
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", side_effect=list(map(json.dumps, responses))
        ) as llm:
            result = run_director_skill(project, [{"id": 1, "title": "旧场景"}], request)
        self.assertIsNone(result["error"], result)
        for call in llm.call_args_list:
            self.assertIn("海边小镇", call.args[3])
            self.assertIn("修好灯塔", call.args[3])
            self.assertNotIn("旧场景", call.args[3])
            self.assertNotIn("旧动作", call.args[3])
        self.assertNotIn("scheduledSeconds", result)
        self.assertEqual(result["shots"], responses[1]["shots"])
        self.assertEqual(result["dialogues"], responses[2]["dialogues"])

    def test_named_reference_identity_reaches_planning_and_video_prompt(self):
        from eagle_suite_test_package.eagle_suite.h3_director_node import compile_scene_prompt

        self.project.update({
            "mode": "r2v",
            "workflowType": "ai_drama",
            "mediaRefs": [
                {"type": "image", "filename": "lead.png", "name": "陈越", "characterGender": "female"},
                {"type": "image", "filename": "door.png", "role": "scene_reference", "characterGender": "male"},
            ],
        })
        scene = {"id": 1, "title": "进门", "preamble": "Chen Yue <Picture 1> enters."}
        compiled = compile_scene_prompt(self.project, scene)
        self.assertIn("陈越, defined by <Picture 1>", compiled)
        self.assertIn("Declared identity: female character.", compiled)
        self.assertNotIn("Declared identity: male character.", compiled)
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm",
            return_value='{"foundation":"档案馆","storyOutline":"交钥匙","scenes":[{"title":"交接","storyBeat":"陈越进门"}]}',
        ) as llm:
            result = run_director_skill(self.project, [], {"operation": "plan_story"})
        self.assertIsNone(result["error"], result)
        self.assertIn("角色身份=female", llm.call_args.args[3])
        self.assertIn("未指定性别时", llm.call_args.args[3])

    def test_story_plan_limits_authoring_and_sampling_to_the_scene_cast(self):
        from eagle_suite_test_package.eagle_suite.h3_director_node import compile_h3_params

        self.project.update({
            "mode": "r2v",
            "workflowType": "ai_drama",
            "mediaRefs": [
                {"type": "image", "filename": "lead.png", "name": "林澈"},
                {"type": "image", "filename": "guest.png", "name": "陈越"},
                {"type": "image", "filename": "key.png", "role": "subject_prop"},
            ],
        })
        plan_response = json.dumps({
            "foundation": "两人在旧城寻找钥匙",
            "storyOutline": "林澈找到线索，陈越闻讯赶来",
            "scenes": [
                {"title": "发现", "storyBeat": "林澈找到钥匙", "castTags": ["<Picture 1>", "<Picture 1>", "<Picture 3>", "<Picture 99>"]},
                {"title": "追来", "storyBeat": "陈越推门进入", "castTags": ["<Picture 2>"]},
            ],
        }, ensure_ascii=False)
        module = EagleH3DirectorNode.__module__
        request = {"sceneId": 1, "tasks": ["script"]}
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", side_effect=[plan_response, '{"preamble":"Lin Che turns the key."}']
        ) as llm:
            result = run_director_skill(self.project, [], {"operation": "plan_story"})
            self.assertIsNone(result["error"], result)
            self.assertIn("主角与触发事件", llm.call_args.args[3])
            first, second = result["storyPlan"]["scenes"]
            self.assertEqual(["<Picture 1>"], first["castTags"])
            self.assertEqual(["<Picture 2>"], second["castTags"])
            first.update(id=1, preamble="Lin Che turns the key.")
            authored = run_director_skill(self.project, [first], request)
            self.assertIsNone(authored["error"], authored)
            self.assertIn("- <Picture 1>:", llm.call_args.args[3])
            self.assertIn("- <Picture 3>:", llm.call_args.args[3])
            self.assertNotIn("- <Picture 2>:", llm.call_args.args[3])

        shot = compile_h3_params(self.project, [first])["shots"][0]
        self.assertEqual(["<Picture 2>"], shot["disabled_reference_tags"])

    def test_story_plan_rejects_missing_beats(self):
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm",
            return_value='{"foundation":"雨夜","storyOutline":"逃出旧城","scenes":[{"title":"追踪"}]}',
        ):
            result = run_director_skill(self.project, [], {"operation": "plan_story", "sceneLimit": 3})
        self.assertTrue(result["error"], result)
        self.assertNotIn("storyPlan", result)

    def test_story_plan_uses_type_pacing_when_model_omits_seconds_and_honors_manual_mode(self):
        self.project.update(globalDuration=7, skill={
            "scheduleMode": "model", "scheduleMinSeconds": 2, "scheduleMaxSeconds": 15,
        })
        response = json.dumps({"foundation": "档案馆", "storyOutline": "寻找钥匙", "scenes": [
            {"title": "反应", "storyBeat": "抬眼", "sceneType": "reaction"},
            {"title": "对话", "storyBeat": "低声交谈", "sceneType": "dialogue"},
        ]})
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", return_value=response
        ):
            adapted = run_director_skill(self.project, [], {"operation": "plan_story"})
            self.project["skill"]["scheduleMode"] = "manual"
            manual = run_director_skill(self.project, [], {"operation": "plan_story"})
        self.assertIsNone(adapted["error"], adapted)
        self.assertEqual([3.5, 9], [row["defaultSeconds"] for row in adapted["storyPlan"]["scenes"]])
        self.assertEqual([7, 7], [row["defaultSeconds"] for row in manual["storyPlan"]["scenes"]])

    def test_reference_image_option_passes_only_enabled_current_scene_images_to_vision(self):
        from PIL import Image

        self.project.update(mode="r2v", workflowType="ai_drama", skill={"readReferenceImages": True})
        self.project["mediaRefs"] = [
            {"type": "image", "filename": "lead.png", "name": "林澈", "characterGender": "female"},
            {"type": "image", "filename": "guest.png", "name": "陈越"},
        ]
        module = EagleH3DirectorNode.__module__
        scene = {"id": 1, "defaultSeconds": 7, "castTags": ["<Picture 1>"]}
        plan = '{"foundation":"档案馆","storyOutline":"找钥匙","scenes":[{"title":"开门","storyBeat":"林澈开门"}]}'
        with tempfile.TemporaryDirectory() as directory:
            for name, color in (("lead", "red"), ("guest", "blue")):
                Image.new("RGB", (40, 40), color).save(pathlib.Path(directory) / (name + ".png"))
            with patch(module + "._comfy_input_root", return_value=pathlib.Path(directory)), patch(
                module + "._select_transport", return_value=("api", {})
            ) as select, patch(module + "._call_llm", side_effect=[plan, '{"preamble":"Lin Che opens the door."}']) as llm:
                planned = run_director_skill(self.project, [], {"operation": "plan_story"})
                authored = run_director_skill(self.project, [scene], {"sceneId": 1, "tasks": ["script"]})
        self.assertIsNone(planned["error"], planned)
        self.assertIsNone(authored["error"], authored)
        self.assertTrue(select.call_args.kwargs["require_vision"])
        wide, single = [call.kwargs["image"] for call in llm.call_args_list]
        self.assertGreater(wide.width, single.width)
        colors = {color for _, color in single.getcolors(100_000)}
        self.assertIn((255, 0, 0), colors)
        self.assertNotIn((0, 0, 255), colors)
        self.assertIn("角色身份=female", llm.call_args.args[3])

    def test_generation_uses_returned_timecodes_when_model_omits_seconds(self):
        self.project["skill"] = {"scheduleMode": "model", "scheduleMinSeconds": 2, "scheduleMaxSeconds": 15}
        scene = {"id": 1, "defaultSeconds": 7}
        response = json.dumps({"sceneTitle": "The Archive Door",
                               "preamble": "[Shot 1]\nTime range: 00:00.000 --> 00:09.500\nShe opens the door."})
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", side_effect=[response, '{"shots":[]}']
        ) as llm:
            result = run_director_skill(self.project, [scene], {"sceneId": 1, "tasks": ["script", "shots"]})
        self.assertIsNone(result["error"], result)
        self.assertEqual(9.5, result["scheduledSeconds"])
        self.assertEqual("The Archive Door", result["sceneTitle"])
        self.assertIn("English 场景标题", llm.call_args_list[0].args[3])
        self.assertIn("[Chinese]", llm.call_args_list[0].args[3])
        self.assertIn("9.5 秒", llm.call_args.args[3])

    def test_opening_plan_and_next_scene_include_narrative_handoff(self):
        from eagle_suite_test_package.eagle_suite.h3_director_node import _adjacent_scene_context

        first = {"title": "A Light Goes Out", "storyBeat": "她走到门前", "endState": "钥匙停在锁口"}
        second = {"title": "The Seventh Locker", "storyBeat": "门内传来敲击"}
        response = json.dumps({"foundation": "档案馆", "storyOutline": "找回录音", "scenes": [first, second]})
        module = EagleH3DirectorNode.__module__
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", return_value=response
        ) as llm:
            result = run_director_skill(self.project, [], {"operation": "plan_story", "sceneLimit": 4, "startContinuously": True})
        self.assertIsNone(result["error"], result)
        self.assertIn("在 2 到 4 场内", llm.call_args.args[3])
        scenes = result["storyPlan"]["scenes"]
        self.assertIn("门内传来敲击", _adjacent_scene_context(scenes, 0))
        scenes[0]["shots"] = [{"content": "She approaches the door."}]
        self.assertIn("钥匙停在锁口", _adjacent_scene_context(scenes, 1))

    def test_api_scene_duration_accepts_seconds_string_and_preserves_locked_duration(self):
        self.project["skill"] = {"scheduleMode": "model", "scheduleMinSeconds": 4, "scheduleMaxSeconds": 10}
        scene = {"id": 1, "defaultSeconds": 7, "storyBeat": "雨中接过钥匙"}
        request = {"sceneId": 1, "tasks": ["script", "shots"]}
        module = EagleH3DirectorNode.__module__
        responses = ['{"preamble":"opens the door","scheduledSeconds":"6.5s"}', '{"shots":[]}']
        with patch(module + "._select_transport", return_value=("api", {})), patch(
            module + "._call_llm", side_effect=responses * 2
        ) as llm:
            result = run_director_skill(self.project, [scene], request)
            self.assertIn("雨中接过钥匙", llm.call_args_list[0].args[3])
            self.assertIn("6.5 秒", llm.call_args_list[1].args[3])
            locked = run_director_skill(self.project, [{**scene, "lockTiming": True}], request)
        self.assertEqual(6.5, result["scheduledSeconds"])
        self.assertNotIn("scheduledSeconds", locked)

    def test_multi_scene_single_loop_warns_about_continuity(self):
        report = _build_plan_preflight(self.project, self.plan)
        self.assertTrue(report["ok"], report)
        self.assertTrue(any("H3-W202" in warning for warning in report["warnings"]))

    def test_continuous_chain_has_no_mode_conflict_warning(self):
        self.project["interaction"]["outputMode"] = "continuous_chain"
        report = _build_plan_preflight(self.project, self.plan)
        self.assertFalse(any("H3-W202" in warning for warning in report["warnings"]))

    def test_workload_notice_does_not_mislabel_base_as_peak(self):
        report = _build_plan_preflight(self.project, self.plan)
        warning = next(item for item in report["warnings"] if "H3-W201" in item)
        self.assertIn("首次采样工作量", warning)
        self.assertIn("未计入", warning)
        self.assertIn("RTX", warning)

    def test_connected_workflow_reports_dual_sampler_and_upscales(self):
        self.plan["preflight"] = _build_plan_preflight(self.project, self.plan)
        prompt = {
            "34": {"class_type": "EagleH3DirectorNode", "inputs": {}},
            "36": {"class_type": "EagleH3NativeLoopStartNode",
                   "inputs": {"plan": ["34", 0]}},
            "45": {"class_type": "SamplerCustomAdvanced",
                   "inputs": {"latent_image": ["36", 0]}},
            "84": {"class_type": "MinimaxH3LatentUpscaler3D",
                   "inputs": {"samples": ["45", 0], "mode.scale": 2}},
            "47": {"class_type": "SamplerCustomAdvanced",
                   "inputs": {"latent_image": ["84", 0]}},
            "77": {"class_type": "RTXVideoSuperResolution",
                   "inputs": {"images": ["47", 0], "resize_type.scale": 1.5}},
            "51": {"class_type": "RTXVideoSuperResolution",
                   "inputs": {"resize_type.scale": 8}},
        }
        estimate = _connected_stage_workload(prompt, "34", self.plan)
        self.assertEqual(estimate["sampler_count"], 2)
        self.assertEqual([(stage["width"], stage["height"])
                          for stage in estimate["stages"]],
                         [(960, 544), (1920, 1088), (2880, 1632)])
        _attach_connected_stage_preflight(self.plan, prompt, "34")
        report = self.plan["preflight"]
        self.assertTrue(any("H3-W203" in item for item in report["warnings"]))
        self.assertEqual(report["connected_stage_workload"]["sampler_count"], 2)

    def test_hidden_prompt_is_read_only_optional_input(self):
        hidden = EagleH3DirectorNode.INPUT_TYPES()["hidden"]
        self.assertEqual(hidden["prompt"], "PROMPT")
        self.assertIsNone(_connected_stage_workload(None, "34", self.plan))


if __name__ == "__main__":
    unittest.main()

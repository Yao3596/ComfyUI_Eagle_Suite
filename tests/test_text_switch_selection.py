"""Exercise the text switch's scalar/list contracts and Comfy's actual list mapping."""

import asyncio
import importlib.util
import os
from pathlib import Path
import random
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch


source = Path(__file__).resolve().parents[1] / "eagle_suite" / "text_switch_node.py"
spec = importlib.util.spec_from_file_location("text_switch_node", source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
Switch = module.EagleTextSwitchMulti


class TextSelectionTests(unittest.TestCase):
    def setUp(self):
        self.inputs = {"字符串_1": "red, green", "字符串_2": "", "字符串_3": "third，group"}
        self.node = Switch()

    def test_explicit_order_overrides_random_and_preserves_each_group(self):
        response = self.node.run(3, "随机输出一个", " / ", 5, 选择编号="3，1,3", **self.inputs)
        self.assertEqual(("third，group / red, green", ["third，group", "red, green"]), response["result"])
        self.assertEqual(response["ui"], {"text": ["third，group / red, green"], "group_count": [2]})
        self.assertEqual(self.node.check_lazy_status(3, 选择编号="3,1",
                         **{key: None for key in self.inputs}), ["字符串_3", "字符串_1"])

    def test_blank_selection_preserves_all_and_seeded_single_choice(self):
        self.assertEqual(self.node.run(3, "输出全部", ", ", 19, **self.inputs)["result"],
                         ("red, green, third，group", ["red, green", "third，group"]))
        expected = random.Random(19).choice(["red, green", "third，group"])
        with patch.object(module.random.Random, "choice", autospec=True, return_value=expected) as choose:
            response = self.node.run(3, "随机输出一个", ", ", 19, 选择编号=" ", **self.inputs)
            choose.assert_called_once()
        self.assertEqual((expected, [expected]), response["result"])

    def test_invalid_or_disconnected_selection_fails_before_evaluating_upstream(self):
        connected = {"字符串_1": None, "字符串_3": None}
        for selection in ("1,2", "untagged", "0", "4", ",", "1,,3"):
            with self.subTest(selection=selection), self.assertRaises(ValueError):
                self.node.check_lazy_status(3, 选择编号=selection, **connected)

    @unittest.skipUnless(os.environ.get("COMFYUI_ROOT"), "set COMFYUI_ROOT to exercise PromptExecutor")
    def test_comfy_calls_only_selected_sources_and_maps_the_list_port(self):
        sys.path.insert(0, os.environ["COMFYUI_ROOT"])
        self.addCleanup(sys.path.pop, 0)
        import nodes
        from execution import PromptExecutor, validate_prompt

        calls = []
        results = []

        class StringSource:
            FUNCTION = "run"
            RETURN_TYPES = ("STRING",)

            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"name": ("STRING", {})}}

            def run(self, name):
                calls.append(name)
                return (name,)

        class Sink(StringSource):
            OUTPUT_NODE = True
            RETURN_TYPES = ()

            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"name": ("STRING", {}), "port": ("STRING", {})}}

            def run(self, name, port):
                results.append((port, name))
                return ()

        registry = {"FixtureTextSwitchSource": StringSource, "FixtureTextSwitchSink": Sink,
                    "EagleTextSwitchMulti": Switch}
        prompt = {str(i): {"class_type": "FixtureTextSwitchSource", "inputs": {"name": text}}
                  for i, text in enumerate(["one, whole", "skip", "three，whole"], 1)}
        switch_inputs = {"输入数量": 3, "模式": "随机输出一个", "分隔符": "/", "seed": 7, "选择编号": "3，1",
                         **{f"字符串_{i}": [str(i), 0] for i in range(1, 4)}}
        prompt["4"] = {"class_type": "EagleTextSwitchMulti", "inputs": switch_inputs}
        for i, port in enumerate(("scalar", "list")):
            prompt[str(i + 5)] = {"class_type": "FixtureTextSwitchSink", "inputs": {"name": ["4", i], "port": port}}
        server = SimpleNamespace(client_id=None, last_node_id=None, sockets_metadata={}, send_sync=lambda *_: None)
        with patch.dict(nodes.NODE_CLASS_MAPPINGS, registry):
            valid, error, outputs, node_errors = asyncio.run(validate_prompt("text-switch", prompt, None))
            self.assertTrue(valid, error)
            self.assertFalse(node_errors)
            executor = PromptExecutor(server, cache_type=False, cache_args={"ram": 0., "ram_inactive": 0.})
            run = executor.execute(prompt, "text-switch", {}, execute_outputs=outputs) or executor
            self.assertTrue(run.success, run.status_messages)
            self.assertCountEqual(["one, whole", "three，whole"], calls)
            self.assertEqual([value for port, value in results if port == "list"], ["three，whole", "one, whole"])
            self.assertEqual([value for port, value in results if port == "scalar"], ["three，whole/one, whole"])
            results.clear()
            calls.clear()
            prompt["4"]["inputs"] = {"输入数量": 3, "模式": "输出全部", "分隔符": "", "seed": 0}
            run = executor.execute(prompt, "empty", {}, execute_outputs=outputs) or executor
            self.assertTrue(run.success, run.status_messages)
            self.assertEqual([("scalar", "")], results)
            self.assertEqual([], calls)
            self.assertEqual([0], run.history_result["outputs"]["4"]["group_count"])


if __name__ == "__main__":
    unittest.main()

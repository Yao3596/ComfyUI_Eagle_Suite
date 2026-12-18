# -*- coding: utf-8 -*-
"""
Eagle Suite - 多重文本切换节点

参考 KJNodes「合并字符串（多重）」的交互模式：
  - 输入数量 widget + 更新输入按钮，动态增减 STRING 输入端口（前端 JS 负责）
  - 所有 字符串_N 输入都是可选的，未连接的自动跳过，不强制要求接满

两种输出模式：
  - 随机输出一个：从已连接的输入里，按 seed 随机选一个输出
  - 输出全部：把已连接的输入按端口顺序、用分隔符拼接后输出
填入选择编号时按指定顺序输出。第二个输出端口将每组文本单独传给下游。
"""

import random

# 前端最多支持动态增减到这个数量的输入端口（Python 侧要把 optional 全部声明出来，
# 前端才能在这个上限内自由增减；需要更多可以调大这个数字，两边要保持一致）。
MAX_INPUTS = 9
INPUT_PREFIX = "字符串_"


def _selected_ports(count, selection, inputs):
    count = min(MAX_INPUTS, max(1, int(count)))
    ports = {str(i): f"{INPUT_PREFIX}{i}" for i in range(1, count + 1)}
    if not isinstance(selection, str):
        raise ValueError("选择编号须为文本，例如 3,1。")
    if not selection.strip():
        return [port for port in ports.values() if port in inputs]
    selected = []
    for raw in selection.replace("，", ",").split(","):
        index = raw.strip()
        if index not in ports:
            raise ValueError(f"选择编号须为 1 至 {count} 的端口号，多个编号用逗号分开。")
        port = ports[index]
        if port not in inputs:
            raise ValueError(f"选择的端口「{port}」尚未连接。")
        if port not in selected:
            selected.append(port)
    return selected


class EagleTextSwitchMulti:
    @classmethod
    def INPUT_TYPES(cls):
        optional = {}
        for i in range(1, MAX_INPUTS + 1):
            optional[f"{INPUT_PREFIX}{i}"] = ("STRING", {"forceInput": True, "default": "", "lazy": True})
        optional["选择编号"] = ("STRING", {
            "default": "", "multiline": False,
            "tooltip": "例如 3,1 或 3，1。填写后按编号顺序输出，重复编号只取首次；留空使用上面的模式。",
        })

        return {
            "required": {
                "输入数量": ("INT", {"default": 4, "min": 1, "max": MAX_INPUTS, "step": 1}),
                "模式": (["输出全部", "随机输出一个"], {"default": "输出全部"}),
                "分隔符": ("STRING", {"default": ", ", "multiline": False}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 0xffffffffffffffff, "control_after_generate": True}),
            },
            "optional": optional,
        }

    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("字符串", "字符串列表")
    OUTPUT_IS_LIST = (False, True)
    FUNCTION = "run"
    CATEGORY = "🦅 Eagle/文本"

    def check_lazy_status(self, 输入数量, 选择编号="", **kwargs):
        ports = _selected_ports(输入数量, 选择编号, kwargs)
        return [port for port in ports if kwargs[port] is None]

    def run(self, 输入数量, 模式, 分隔符, seed, 选择编号="", **kwargs):
        ports = _selected_ports(输入数量, 选择编号, kwargs)
        groups = [kwargs[port] for port in ports if kwargs[port] not in (None, "")]
        if groups and not 选择编号.strip() and 模式 == "随机输出一个":
            groups = [random.Random(seed).choice(groups)]
        output = 分隔符.join(groups)
        if groups:
            list_output = groups
        else:
            # Empty mapped inputs can cause Comfy to call the next node without
            # its required input. Block only this branch; the scalar still emits "".
            from comfy_execution.graph_utils import ExecutionBlocker
            list_output = ExecutionBlocker(None)

        # UI data is sent only when this node executes. The frontend saves the
        # last result in node.properties, so reopening a workflow does not
        # require rerunning the (possibly expensive) upstream text nodes.
        return {"ui": {"text": [output], "group_count": [len(groups)]}, "result": (output, list_output)}


NODE_CLASS_MAPPINGS = {
    "EagleTextSwitchMulti": EagleTextSwitchMulti,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "EagleTextSwitchMulti": "🦅 多重文本切换",
}

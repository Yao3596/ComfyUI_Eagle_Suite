# -*- coding: utf-8 -*-
"""Eagle Suite - EagleDirectorSkillNode

skill工作台集中管理可复用的「导演技能」（Markdown 文档 + 素材胶片），
输出当前选中技能的内容（STRING），供 H3 导演台等节点通过连线使用。

技能存储复用提示词预设节点的同一套后端接口：
  GET/POST/DELETE /eaglePromptPresets/director_skills
  POST /eaglePromptPresets/upload_filmstrip
因此两个节点共享同一个技能库，无需数据迁移。
"""

import hashlib

from .prompt_format import portable_director_skill
from .utils import MultiInput


class EagleDirectorSkillNode:
    """skill工作台管理并输出当前选中的导演技能内容。"""

    SEARCH_ALIASES = ["导演技能库", "导演技能", "director skill"]

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                "director_skill": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "dynamicPrompts": False,
                    "tooltip": "当前选中的导演技能内容（Markdown）。由前端从技能库写入，"
                               "作为输出端口供其他节点（如 H3 导演台）连接使用。",
                }),
                "ui_state": ("STRING", {
                    "default": "{}",
                    "multiline": False,
                    "dynamicPrompts": False,
                }),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
                "extra_pnginfo": "EXTRA_PNGINFO",
            },
        }

    RETURN_TYPES = ("STRING", MultiInput("*"))
    RETURN_NAMES = ("director_skill", "any")
    OUTPUT_TOOLTIPS = (
        "Eagle 技能文本，连接导演台或反推节点的 director_skill。",
        "传递 Markdown 正文。直连 Qwen TE 图像推理或多轮对话的「skill加载器」时自动适配。",
    )
    FUNCTION = "process"
    CATEGORY = "🦅 Eagle Suite/工作台"
    OUTPUT_NODE = False

    def process(self, director_skill="", ui_state="", unique_id="", **kwargs):
        original = director_skill or ""
        return original, portable_director_skill(original)

    @staticmethod
    def inline_skill(original):
        text = portable_director_skill(original)
        if not text.strip():
            return None
        # Mirror Qwen TE's inline file contract without depending on that extension.
        name = "EagleSkill.md"
        inline = {
            "name": name, "content": text, "source": "local_file",
            "id": hashlib.sha256((name + "\0" + text).encode("utf-8")).hexdigest()[:16],
        }
        return {"selected": "", "skills": [], "inline_file": inline}

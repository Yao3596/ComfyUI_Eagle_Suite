# -*- coding: utf-8 -*-
"""Eagle Suite 节点注册与菜单层级的唯一入口。"""

from .video_nodes import EagleImagesToVideo, EagleVideoConverter
from .audio_nodes import EagleAudioExtractor, EagleAudioMixer
from .eagle_loader import EagleLoader
from .eagle_saver import EagleSaver
from .review_gate import EagleReviewGate, EagleReviewGateEager, EagleReviewGateResume, EagleReviewGateEdit
from .execution_isolation import EagleExecutionAnchor
from .batch_video_nodes import (
    EagleBatchVideoLoader, EagleVideoFrameExtractor, EagleVideoInfo,
)
from .api_key_node import EagleAPIKeyNode, EagleAPILoader
from .api_model_loader import EagleAPIUnifiedNode, EagleAPIImageNode
from .local_llm_node import EagleLocalLLMLoader, EagleLocalLLMNode, EagleLocalLLMServerNode
from .gif_compressor import GifCompressorNode
from .local_loader import LocalImageLoader
from .image_mask_editor import EagleImageMaskEditor
from .image_region_edit import EagleLocalInpaintCrop, EagleLocalInpaintStitch
from .collage_node import EagleImageCollage
from .wallhaven_gallery import WallhavenGalleryNode
from .text_nodes import NODE_CLASS_MAPPINGS_TEXT, NODE_DISPLAY_NAME_MAPPINGS_TEXT
from .eagle_gallery import EagleGalleryNode
from .lora_gallery import EagleLoraGalleryNode
from .advanced_video_saver import EagleAdvancedVideoSaver
from .danbooru_search import DanbooruVueSearchNode
from .danbooru_background import EagleDanbooruAnnotationBatch
from .text_switch_node import EagleTextSwitchMulti
from .latent_switch_node import EagleLatentSwitchMulti
from .unified_media_browser import UnifiedMediaBrowser
from .video_preview_node import EagleVideoGifPreviewNode
from .media_timeline_editor import EagleMediaTimelineEditor
from .h3_director_node import (
    EagleH3DirectorNode,
    EagleH3MediaBridgeNode,
    EagleH3PVCreativeCardsNode,
)
from .h3_pipeline import (
    NODE_CLASS_MAPPINGS_H3PIPELINE,
    NODE_DISPLAY_NAME_MAPPINGS_H3PIPELINE,
)
from .h3_review_workspace import (
    NODE_CLASS_MAPPINGS_H3_REVIEW_SVELTE,
    NODE_DISPLAY_NAME_MAPPINGS_H3_REVIEW_SVELTE,
)
from .svelte_character_interaction import EagleSvelteCharacterInteractionNode
from .svelte_character_pv import EagleSvelteCharacterPVNode
from .director_skill_node import EagleDirectorSkillNode
from .memory_node import EagleMemoryReleaseNode
from .moss_layout_node import EagleMossLayoutDirector
from .moss_prompt_assist import EagleMossPromptAssist
from .pose_studio_node import EaglePoseStudio
from .packaging_studio import EaglePackagingStudio
from .packaging_channels import EaglePackagingChannels, EaglePackagingWorkbench
from .pose_model_node import EagleHunyuan3DGenerate, EaglePosePreviewMesh
from .pose_media_node import EaglePosePreviewMedia
from . import moss_layout_routes  # noqa: F401

# ── 工具节点 ─────────────────────────────────────────────
from ..nodes.audio_browser import EagleAudioList
from ..nodes.prompt_presets import EaglePromptPresets
from ..nodes.string_tools import EagleStringRows
from .prompt_variables_node import EaglePromptVariablesNode

# ── 节点映射 ─────────────────────────────────────────────

# Keep the original eleven-output ID available to existing workflows and prompts.
EaglePackagingStudio.DEPRECATED = True

NODE_CLASS_MAPPINGS = {
    # 视频处理
    "EagleImagesToVideo":  EagleImagesToVideo,
    "EagleVideoConverter": EagleVideoConverter,
    "EagleAdvancedVideoSaver": EagleAdvancedVideoSaver,
    "EagleVideoGifPreviewNode": EagleVideoGifPreviewNode,

    # 音频处理
    "EagleAudioExtractor": EagleAudioExtractor,
    "EagleAudioMixer":     EagleAudioMixer,

    # Eagle 基础
    "EagleLoader":   EagleLoader,
    "EagleSaver":    EagleSaver,
    "EagleReviewGate": EagleReviewGate,
    "LocalImageLoader": LocalImageLoader,
    "EagleImageMaskEditor": EagleImageMaskEditor,
    "EagleLocalInpaintCrop": EagleLocalInpaintCrop,
    "EagleLocalInpaintStitch": EagleLocalInpaintStitch,
    "EagleImageCollage": EagleImageCollage,

    # 批量视频处理
    "EagleBatchVideoLoader":    EagleBatchVideoLoader,
    "EagleVideoFrameExtractor": EagleVideoFrameExtractor,
    "EagleVideoInfo":           EagleVideoInfo,
    "EagleMediaTimelineEditor": EagleMediaTimelineEditor,

    # API
    "EagleAPIUnifiedNode": EagleAPIUnifiedNode,
    "EagleAPIImageNode":   EagleAPIImageNode,
    "EagleAPIKeyNode":      EagleAPIKeyNode,
    "EagleAPILoader":       EagleAPILoader,
    "EagleLocalLLMLoader":      EagleLocalLLMLoader,
    "EagleLocalLLMNode":        EagleLocalLLMNode,
    "EagleLocalLLMServerNode":  EagleLocalLLMServerNode,

    # 动画
    "GifCompressorNode": GifCompressorNode,

    # 图库
    "WallhavenGalleryNode": WallhavenGalleryNode,
    "EagleGalleryNode": EagleGalleryNode,
    "EagleLoraGalleryNode": EagleLoraGalleryNode,
    "UnifiedMediaBrowser": UnifiedMediaBrowser,
    "EagleH3DirectorNode": EagleH3DirectorNode,
    "EagleH3MediaBridgeNode": EagleH3MediaBridgeNode,
    "EagleH3PVCreativeCardsNode": EagleH3PVCreativeCardsNode,
    "EagleSvelteCharacterInteractionNode": EagleSvelteCharacterInteractionNode,
    "EagleSvelteCharacterPVNode": EagleSvelteCharacterPVNode,
    "EagleDirectorSkillNode": EagleDirectorSkillNode,
    "EagleMemoryReleaseNode": EagleMemoryReleaseNode,
    "EagleMossLayoutDirector": EagleMossLayoutDirector,
    "EagleMossPromptAssist": EagleMossPromptAssist,
    "EaglePoseStudio": EaglePoseStudio,
    "EaglePackagingStudio": EaglePackagingStudio,
    "EaglePackagingWorkbench": EaglePackagingWorkbench,
    "EaglePackagingChannels": EaglePackagingChannels,
    "EagleHunyuan3DGenerate": EagleHunyuan3DGenerate,
    "EaglePosePreviewMesh": EaglePosePreviewMesh,
    "EaglePosePreviewMedia": EaglePosePreviewMedia,

    # Danbooru
    "DanbooruVueSearchNode": DanbooruVueSearchNode,

    # 文本
    "EagleTextSwitchMulti": EagleTextSwitchMulti,
    "EaglePromptVariablesNode": EaglePromptVariablesNode,

    # Latent
    "EagleLatentSwitchMulti": EagleLatentSwitchMulti,

    # 工具
    "EagleAudioList":       EagleAudioList,
    "EaglePromptPresets":   EaglePromptPresets,
    "EagleStringRows":      EagleStringRows,
}
NODE_CLASS_MAPPINGS.update(NODE_CLASS_MAPPINGS_TEXT)
NODE_CLASS_MAPPINGS.update(NODE_CLASS_MAPPINGS_H3PIPELINE)
NODE_CLASS_MAPPINGS.update(NODE_CLASS_MAPPINGS_H3_REVIEW_SVELTE)
NODE_CLASS_MAPPINGS["EagleExecutionAnchor"] = EagleExecutionAnchor
NODE_CLASS_MAPPINGS["EagleReviewGateEager"] = EagleReviewGateEager
NODE_CLASS_MAPPINGS["EagleReviewGateResume"] = EagleReviewGateResume
NODE_CLASS_MAPPINGS["EagleReviewGateEdit"] = EagleReviewGateEdit
NODE_CLASS_MAPPINGS["EagleDanbooruAnnotationBatch"] = EagleDanbooruAnnotationBatch


NODE_DISPLAY_NAME_MAPPINGS = {
    # 视频处理
    "EagleImagesToVideo":  "🦅 图像序列 → 视频",
    "EagleVideoConverter": "🦅 视频格式转换",
    "EagleAdvancedVideoSaver": "🦅 高级视频保存",
    "EagleVideoGifPreviewNode": "🦅 视频GIF预览",
    # 音频处理
    "EagleAudioExtractor": "🦅 音频提取",
    "EagleAudioMixer":     "🦅 音频混音",

    # Eagle 基础
    "EagleLoader":   "🦅 Eagle 图片加载",
    "EagleSaver":    "🦅 Eagle 图片保存",
    "EagleReviewGate": "🦅 预览确认",
    "LocalImageLoader": "🦅 本地图片加载",
    "EagleImageMaskEditor": "🦅 遮罩编辑器&放大",
    "EagleLocalInpaintCrop": "🦅 局部重绘裁切",
    "EagleLocalInpaintStitch": "🦅 局部重绘回填",
    "EagleImageCollage": "🦅 图像拼贴工作台",

    # 批量视频处理
    "EagleBatchVideoLoader":    "🦅 批量视频加载",
    "EagleVideoFrameExtractor": "🦅 视频帧提取",
    "EagleVideoInfo":           "🦅 视频信息",
    "EagleMediaTimelineEditor": "🦅 媒体剪辑台",

    # API
    "EagleAPIUnifiedNode": "🦅 API 多功能调用",
    "EagleAPIImageNode":   "🦅 API 生图",
    "EagleAPIKeyNode":      "🦅 API Key Input",
    "EagleAPILoader":       "🦅 API 配置加载器",
    "EagleLocalLLMLoader":      "🦅 本地大模型加载器",
    "EagleLocalLLMNode":        "🦅 本地大模型反推",
    "EagleLocalLLMServerNode":  "🦅 本地大模型服务(OpenAI兼容)",

    # 动画
    "GifCompressorNode": "🦅 GIF 压缩保存",

    # 图库
    "WallhavenGalleryNode": "🦅 Wallhaven Gallery",
    "EagleGalleryNode": "🦅 Eagle Gallery",
    "EagleLoraGalleryNode": "🦅 LoRA Gallery",
    "UnifiedMediaBrowser": "🦅 统一媒体浏览器",
    "EagleH3DirectorNode": "🦅 H3 导演台",
    "EagleH3MediaBridgeNode": "🦅 H3 标准媒体桥",
    "EagleH3PVCreativeCardsNode": "🦅 H3 · PV 创意抽卡",
    "EagleSvelteCharacterInteractionNode": "🦅 Svelte · 角色动态交互",
    "EagleSvelteCharacterPVNode": "🦅 Svelte · 角色 PV 动效规划器",
    "EagleDirectorSkillNode": "🦅 skill工作台",
    "EagleMemoryReleaseNode": "🦅 模型显存释放",
    "EagleMossLayoutDirector": "🦅 MOSS Layout Design",
    "EagleMossPromptAssist": "🦅 MOSS AI 补全",
    "EaglePoseStudio": "🦅 角色姿势工作台",
    "EaglePackagingStudio": "🦅 包装工作台（旧版）",
    "EaglePackagingWorkbench": "🦅 包装工作台",
    "EaglePackagingChannels": "🦅 包装通道",
    "EagleHunyuan3DGenerate": "🦅 混元 3D 角色网格生成",
    "EaglePosePreviewMesh": "Eagle Pose Mesh Preview",
    "EaglePosePreviewMedia": "Eagle Pose Media Preview",
    # Danbooru
    "DanbooruVueSearchNode": "🦅 Danbooru 标签搜索",

   # 文本
    "EagleTextSwitchMulti": "🦅 多重文本切换",
    "EaglePromptVariablesNode": "🦅 变量输入",

    # Latent
    "EagleLatentSwitchMulti": "🦅 多重 Latent 随机切换",

    # 工具
    "EagleAudioList":     "🦅 音频浏览器",
    "EaglePromptPresets": "🦅 提示词预设",
    "EagleStringRows":    "🦅 行数统计",
}
NODE_DISPLAY_NAME_MAPPINGS.update(NODE_DISPLAY_NAME_MAPPINGS_TEXT)
NODE_DISPLAY_NAME_MAPPINGS.update(NODE_DISPLAY_NAME_MAPPINGS_H3PIPELINE)
NODE_DISPLAY_NAME_MAPPINGS.update(NODE_DISPLAY_NAME_MAPPINGS_H3_REVIEW_SVELTE)


# ── 菜单层级 ──
# 各实现文件仍可以保留自身 CATEGORY 作为独立调试默认值，
# 但插件正常加载时以这里为唯一的最终分类，避免节点散落到多个根菜单。
MENU_ROOT = "🦅 Eagle Suite"

# ComfyUI 按注册顺序遍历节点。用工作流中稳定的类型 ID 同时定义分类和菜单顺序，
# 不依赖实现类的名称或各子模块的导入顺序。
_CATEGORY_GROUPS = {
    f"{MENU_ROOT}/工作台": (
        "EaglePackagingWorkbench",
        "EaglePackagingChannels",
        "EaglePoseStudio",
        "EagleMossLayoutDirector",
        "EagleImageCollage",
        "EagleDirectorSkillNode",
        # 旧工作流及工作台内部调用使用，保留原有隐藏规则。
        "EaglePackagingStudio",
        "EagleMossPromptAssist",
        "EagleHunyuan3DGenerate",
    ),
    f"{MENU_ROOT}/图像": (
        "EagleLoader",
        "LocalImageLoader",
        "EagleSaver",
        "EagleReviewGate",
        "EagleImageMaskEditor",
        "EagleLocalInpaintCrop",
        "EagleLocalInpaintStitch",
    ),
    f"{MENU_ROOT}/素材库": (
        "UnifiedMediaBrowser",
        "EagleGalleryNode",
        "EagleLoraGalleryNode",
        "WallhavenGalleryNode",
        "DanbooruVueSearchNode",
    ),
    f"{MENU_ROOT}/视频": (
        "EagleBatchVideoLoader",
        "EagleVideoFrameExtractor",
        "EagleVideoInfo",
        "EagleMediaTimelineEditor",
        "EagleImagesToVideo",
        "EagleVideoConverter",
        "EagleVideoGifPreviewNode",
        "EagleAdvancedVideoSaver",
        "GifCompressorNode",
    ),
    f"{MENU_ROOT}/音频": (
        "EagleAudioList",
        "EagleAudioExtractor",
        "EagleAudioMixer",
    ),
    f"{MENU_ROOT}/文本": (
        "EagleTextSwitchMulti",
        "EaglePromptVariablesNode",
        "EaglePromptPresets",
        *NODE_CLASS_MAPPINGS_TEXT,
        "EagleStringRows",
    ),
    f"{MENU_ROOT}/API 与模型": (
        "EagleAPIKeyNode",
        "EagleAPILoader",
        "EagleAPIUnifiedNode",
        "EagleAPIImageNode",
        "EagleLocalLLMLoader",
        "EagleLocalLLMNode",
        "EagleLocalLLMServerNode",
    ),
    f"{MENU_ROOT}/工具": (
        "EagleMemoryReleaseNode",
        "EagleLatentSwitchMulti",
    ),
    f"{MENU_ROOT}/H3 导演台": (
        "EagleH3DirectorNode",
        "EagleH3MediaBridgeNode",
        "EagleH3PVCreativeCardsNode",
        "EagleSvelteCharacterInteractionNode",
        "EagleSvelteCharacterPVNode",
    ),
    f"{MENU_ROOT}/H3 制作流程": (
        "EagleH3RefineHandoffNode",
        "EagleH3LoadManifestNode",
        "EagleH3NativeLoopStartNode",
        "EagleH3ShotContextNode",
        "EagleH3ReferenceConditionNode",
        "EagleH3FrameTrimNode",
        "EagleH3CheckpointReviewNode",
        "EagleH3NativeLoopEndNode",
        "EagleH3ManifestAssembleNode",
    ),
    f"{MENU_ROOT}/H3 工具": (
        "EagleH3PlanInteropNode",
        "EagleH3StateInteropNode",
        "EagleH3ExportPNGSequenceNode",
        "EagleH3SeamProbeNode",
        "EagleH3SmartSplitNode",
        *NODE_CLASS_MAPPINGS_H3_REVIEW_SVELTE,
    ),
}

_menu_nodes = {}
for _category, _node_ids in _CATEGORY_GROUPS.items():
    for _node_id in _node_ids:
        _node = NODE_CLASS_MAPPINGS[_node_id]
        _node.CATEGORY = _category
        _menu_nodes[_node_id] = _node

# 未列入菜单的开发预览、后台执行节点仍按原 ID 注册在末尾。
NODE_CLASS_MAPPINGS = {**_menu_nodes, **NODE_CLASS_MAPPINGS}
NODE_DISPLAY_NAME_MAPPINGS = {
    key: NODE_DISPLAY_NAME_MAPPINGS[key]
    for key in NODE_CLASS_MAPPINGS if key in NODE_DISPLAY_NAME_MAPPINGS
}

del _category, _node_ids, _node_id, _node, _menu_nodes

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS"]

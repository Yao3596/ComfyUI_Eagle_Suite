# 🦅 ComfyUI Eagle Suite

将 Eagle 素材管理、图像与视频浏览、布局编排和 H3 视频制作接入 ComfyUI 工作流。

[GitHub 仓库](https://github.com/Yao3596/ComfyUI_Eagle_Suite)

## 安装

在 ComfyUI 的 `custom_nodes` 目录克隆插件，然后安装依赖：

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/Yao3596/ComfyUI_Eagle_Suite.git
cd ComfyUI_Eagle_Suite
python -m pip install -r requirements.txt
```

请使用运行 ComfyUI 的 Python；便携版或整合包使用其自带的 Python。
安装后重启 ComfyUI。前端组件随插件提供，无需单独安装 Vue 或运行 npm。

## 更新

在插件目录执行：

```bash
cd ComfyUI/custom_nodes/ComfyUI_Eagle_Suite
git pull --ff-only
python -m pip install -r requirements.txt
```

更新后重启 ComfyUI，并在浏览器按 `Ctrl+F5` 刷新节点界面。

## 节点菜单

在画布右键的「添加节点」中找到 Eagle 分类，也可以搜索节点名称。

<!-- EAGLE_NODE_MENU_BEGIN -->
```text
🦅 Eagle Suite
├── 图像         11
├── 媒体          2
├── 视频          9
├── 音频          3
├── API           7
├── 画廊          4
├── 文本          9
├── 工具          2
├── H3 导演台    20
└── H3 实验室     1
```

[查看完整节点结构树](docs/NODE_MENU.md)（当前发布版，68 个默认可见节点）。
<!-- EAGLE_NODE_MENU_END -->

## 核心入口

- **画廊与媒体浏览**：Eagle Gallery、LoRA Gallery 和统一媒体浏览器提供文件夹筛选及媒体选择，直接接入后续工作流。
- **预览确认**：检查生成结果并与参考图对比，确认后继续保存或其他下游节点。
- **MOSS Layout Design**：摆放参考图与区域框，编辑描述并输出布局 JSON、预览图与控制图。
- **角色姿势工作台**：编辑骨骼与角色姿态，输出白模、深度图和 OpenPose；可接入混元 3D 生成的网格。
- **H3 导演台**：集中编排场景、分镜、台词和参考素材，连接原生循环完成逐镜生成、审片与最终合成。
- **Danbooru 标签搜索**：结合本地词库与语义搜索整理标签，分批补全中文注释并自动入库，使用时可检索和修正。
- **API 与本地大模型**：通过配置加载器连接 OpenAI 兼容接口或本地模型，用于对话、图像分析、提示词及注释生成。

## 从这里开始

**已有图像或素材**

先用画廊或媒体浏览器选择内容，再连接编辑、生成或保存节点。
访问 Eagle 素材库时需要本机运行 Eagle；其他本地媒体功能可独立使用。

**将导演技能接入反推节点**

在「导演技能库」选择技能并点击「输出到端口」。

- 将 `director_skill` 接入 H3 导演台、API 多功能调用、本地大模型反推或本地大模型服务的同名输入。反推节点会把技能加入本轮系统提示词，使用 API 时所选服务会收到技能正文。
- 将 `any` 直接接入 Qwen TE 图像推理或多轮对话的「skill加载器」。Eagle 自动转换技能格式，同一端口还能向其他文本节点传递 Markdown 正文。旧工作流第三个技能输出的连线会迁移到 `any`。

通配端口允许连接不同类型的插槽。除上述两种直连接法外，下游需能处理文本。

**生成后检查图像**

```text
图像生成 / 编辑 → 预览确认 → 保存或其他下游节点
```

检查预览图后点击「继续下游」，放行当前结果；需要新结果时重新运行。

「预览确认」输出默认跟随上游类型。右键节点勾选「输出始终使用 ANY」可固定为通配输出。设置随工作流保存。

**制作多镜头视频**

从 H3 导演台开始准备场景和素材，按需要创建核心主链，再接入模型、采样与解码。
自动模式连续处理镜头，交互模式可逐镜通过、重试或停止。
具体连接与示例见 [H3 工作流说明](docs/H3_DIRECTOR_PIPELINE.md)。

**整理标签与提示词**

在 Danbooru 节点检索和编辑标签；需要补全时连接可用的本地模型、生成型 Qwen CLIP 或 API。
后台任务按批保存进度，翻译好的注释自动生效；已有注释可直接搜索并修正。
普通标签检索与模型补全是分开的操作，语义搜索模型也不同于生成注释的语言模型。

## 使用文档

需要某项功能的具体参数或接线时，再查看对应说明：

- [H3 导演台与原生循环](docs/H3_DIRECTOR_PIPELINE.md)
- [H3 更新记录](docs/H3_CHANGELOG.md)
- [Danbooru 本地词库与注释](docs/DANBOORU_LIBRARY.md)
- [API 配置加载器](docs/API_CONFIG_LOADER.md)
- [API 生图尺寸](docs/API_IMAGE_SIZE.md)
- [媒体剪辑台](docs/MEDIA_TIMELINE_EDITOR.md)
- [文本节点](docs/TEXT_NODES.md)

工作流示例位于 [example_workflows](example_workflows/)。
H3、混元 3D 及可选姿态反推模型按所用工作流另行准备；不随插件分发模型权重。
姿势工作台的内置白模和骨骼编辑可直接使用，本地导入的私人角色模型不会上传到仓库。

## 近期更新

- 导演技能库新增 `any` 输出，反推节点可直接接收技能。
- 局部重绘支持按遮罩或坐标裁切，预览通过后按原位置回填。新增图像拼贴工作台与 MOSS AI 补全。
- 更新预览确认、遮罩编辑、LoRA 收藏与备注、Danbooru 和 Wallhaven 画廊。

- 新增 MOSS 布局工作台，支持区域编排、参考图和布局/控制图输出。
- 新增角色姿势工作台与混元 3D 网格接口，内置白模、骨骼编辑和 OpenPose 输出。
- Danbooru 中文注释自动入库，提供后台批次进度、断点恢复、注释搜索和手动修正。
- 图像节点统一分类并补齐鹰图标；首页和节点目录改为精简导航。

更早的变更可查看 [Git 提交记录](https://github.com/Yao3596/ComfyUI_Eagle_Suite/commits/main/)。

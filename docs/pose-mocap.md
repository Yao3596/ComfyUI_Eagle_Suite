# Eagle 3D 姿态工作台 · 动作捕捉

## 从图片或视频开始

1. 在 ComfyUI 添加「角色姿势工作台」。用「参考图像 / 视频」连接 IMAGE 单图、IMAGE 批次或原生 VIDEO。这个输入保留了旧工作流的 reference_image 字段。
2. 在右侧「姿势识别」点击「读取连线图像 / 视频」。单图按所选模型估计当前姿势。视频或多张图像会打开「动作捕捉」。也可以从动作库进入，或把本地视频、NPZ、动作 JSON 拖入姿势视图。
3. 建议先用 MediaPipe 试一段 3 至 6 秒的单人素材。设置起点、时长、采样帧率，按需调整平滑和稳脚。IMAGE 批次本身不带帧率，默认按 24 fps 解释，可修改原始帧率。
4. 点击「提取动作」。空时间轴默认写入 K 帧。已有关键帧时先预览，再选择「应用当前帧」或「写入 K 帧」。替换已有关键帧需要确认，可以撤销。
5. 在底部时间轴检查动作，调整关节后按 K 更新该帧。点击「应用到节点」保存当前帧和时间轴。节点运行时输出选中帧的原有白模、深度、OpenPose 和 JSON，保留已有工作流的输出接口。
6. 要制作连贯镜头，点「导出序列」。ZIP 内有白模、深度、OpenPose 连号 PNG 和每帧姿势 JSON。按 manifest.json 中的 fps 播放。加大采样间隔可以减少图片数量。只有采样间隔整除末帧编号时才包含最后一帧。要恢复完整动作，解压后用「导入姿势」打开 eagle-motion.json。

上游已选的普通图片和常用视频会直接读取。需要上游计算时，工作台会单独请求参考分支的预览，临时素材约十分钟后清理。取消读取会停止等待，已进入 ComfyUI 队列的任务可能继续执行。

## 本机模型

默认模型目录为 `ComfyUI/models/eagle_pose`。打开「动作捕捉 → 本机模型与存放路径」可核对工作台读取的位置。

| 用途 | 相对路径 |
| --- | --- |
| MediaPipe 身体 | [mediapipe/pose_landmarker_heavy.task](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task) |
| MediaPipe 手部 | [mediapipe/hand_landmarker.task](https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task) |
| SAM 3D Body 单帧推理 | sam3d_body/ |
| WholeBody 二维全身 | wholebody/ |
| 仅含 SMPL-X 参数的动作 | body_models/smplx/SMPLX_NEUTRAL.npz |
| ExMR 视频模型 | exmr/exmr.safetensors |
| Sapiens2 关键点 | sapiens2/sapiens2_1b_pose.safetensors |
| ExMR 人体检测 | yolo/yolo11x.pt |

[SMPL-X 代码库](https://github.com/vchoutas/smplx)提供实现。请在 [SMPL-X 官网](https://smpl-x.is.tue.mpg.de/download.php)注册并按照许可下载 SMPL-X v1.1 (NPZ+PKL) 的 models_smplx_v1_1.zip，取出里面的 SMPLX_NEUTRAL.npz 文件，放在表中对应位置。无需把整个仓库复制到 models 下。不要把 .pkl 改名为 .npz。

## 导入已有动作

[RGBMocap](https://github.com/toyxyz/toyxyz_RGBMocap) 导出的 *_joints.npz 有 22 个身体关节，手部止于腕关节。ExMR 的 results.npz 可含 76 个三维关节点，包括手指。两者只要含有支持的三维关节点即可直接导入，不用额外下载 SMPL-X。文件选择位置不受模型目录限制。更多格式和裁切方法见[动作导入说明](pose-motion-import.md)。

ExMR 的直接视频处理需要独立环境、额外权重、HaMeR 和 DINOv3 缓存。按[本地 ExMR 配置](exmr-setup.md)设置，或在外部处理后导入 NPZ。Windows 原生 ComfyUI 可以使用后一种流程。

## 使用限制

- 视频逐帧采样最多 60 秒、480 个样本，连线传输最大 256 MiB。推荐浏览器可解码的 MP4 或 WebM。仅处理一个人，多人交错或遮挡可能造成误识别。
- MediaPipe 身体关键点以髋部附近为原点，适合提取肢体动作。它不能可靠恢复人物在场景中的完整行进路线。需要行进轨迹时，优先导入含 joints_global 的 ExMR 文件。稳脚按速度和高度估算，跳跃、脚被遮挡或地面变化时可关掉再微调。
- NPZ 上传最多 32 MiB、3600 帧、60 秒。时间轴使用整数帧率，非整数素材按最邻近的帧号写入。旧工作流有关键帧大小限制，过长时可提高精简角度或分段处理。
- 序列导出每次最多 600 帧、512 MiB。体积超限时可缩小输出尺寸、改为单种图像或增加采样间隔。

# 在 Eagle 工作台启用本地 ExMR 视频识别

ExMR 是可选的单人视频识别后端。未配置时，图片识别、快速视频识别和[导入已有动作](pose-motion-import.md)仍可用。已有 ExMR 的 `results.npz` 时，直接导入即可。

## 准备运行环境

请使用自己信任的 [ExMR 官方安装](https://github.com/twehrbein/ExMR/blob/main/docs/INSTALL.md)，包括独立 Python 环境、FFmpeg、SAM 3D Body 子模块和预先准备好的本地模型。官方测试平台为 Linux 和 NVIDIA GPU，Windows 用户可在 WSL2 中同时运行 ComfyUI 和 ExMR。Windows 原生 ComfyUI 不能直接启动 WSL2 中的 Linux Python。请勿将解释器设置为命令行、启动脚本或 `wsl.exe`。

请在使用前核对 [ExMR 授权](https://github.com/twehrbein/ExMR/blob/main/LICENSE)和[第三方模型条款](https://github.com/twehrbein/ExMR/blob/main/THIRD_PARTY_NOTICES.md)。SAM 3D Body 需要获得访问许可，SMPL-X 需要注册。Eagle 不安装依赖、不下载模型，也不代为申请授权。

## 设置环境变量

在启动 ComfyUI 的同一个 Linux 环境中设置以下变量。请将示例路径换成实际的绝对路径，然后按平时的方式启动 ComfyUI。修改后需重启服务。

```bash
export EAGLE_EXMR_ROOT=/opt/ExMR
export EAGLE_EXMR_PYTHON=/opt/conda/envs/exmr/bin/python
export EXMR_CHECKPOINT_DIR=/mnt/e/ComfyUI/models/eagle_pose
export TORCH_HOME=/home/artist/.cache/torch
```

前两项必填。`EAGLE_EXMR_ROOT` 指向含 `tools/demo.py` 的官方仓库根目录。`EAGLE_EXMR_PYTHON` 指向安装了 ExMR 的独立 Python 可执行文件。后两项可省略。Torch 缓存默认是 `$XDG_CACHE_HOME/torch` 或 `~/.cache/torch`。

模型清单和推理进程按以下顺序确定同一个模型根目录。确认路径后，桥接会把它同时传给子进程的 `EXMR_CHECKPOINT_DIR` 和 `--checkpoint_dir` 参数。

1. 启动时显式设置的 `EXMR_CHECKPOINT_DIR`。
2. ComfyUI 的 `models/eagle_pose`，或独立工作台指定模型目录下的 `eagle_pose`。以 Windows 路径为例，若模型目录为 `E:\ComfyUI\models\eagle_pose`，在采用默认挂载点的 WSL2 中对应 `/mnt/e/ComfyUI/models/eagle_pose`。
3. 仅在无法取得 ComfyUI 模型目录且未指定模型目录时，使用 `$EAGLE_EXMR_ROOT/checkpoints`。

选定根目录后缺失的文件会直接列出，避免把不同版本的模型目录混用。

## 对照文件清单

桥接按 [ExMR 官方模型目录](https://github.com/twehrbein/ExMR/blob/main/exmr/assets.py)检查以下相对路径。请保留原仓库中的 `third_party/sam-3d-body` 子模块和完整的 [Torch Hub 本地缓存](https://github.com/twehrbein/ExMR/blob/main/tools/download_models.py)。其中必须存在 `$TORCH_HOME/hub/facebookresearch_dinov3_main/hubconf.py`。

```text
eagle_pose/
├── exmr/exmr.safetensors
├── body_models/smplx/SMPLX_NEUTRAL.npz
├── yolo/yolo11x.pt
├── sapiens2/sapiens2_1b_pose.safetensors
├── sam-3d-body-dinov3/
│   ├── model.ckpt
│   ├── model_config.yaml
│   └── assets/mhr_model.pt
└── hamer/
    ├── hamer_ckpts/checkpoints/hamer.ckpt
    ├── hamer_ckpts/model_config.yaml
    └── data/mano_mean_params.npz
```

本机的 `sam-3d-body-dinov3` 中有三个文件与原 `sam3d_body` 对应文件采用同卷硬链接。三个文件均已按[官方校验值](https://github.com/twehrbein/ExMR/blob/main/tools/download_models.py)核对。原地改写任一链接会同时改变两个路径看到的内容。更新权重时请先准备新文件再替换目标路径。

工作台把 RGBMocap 的额外文件单独列出。它们包括 `handflow/` 下的权重、配置和均值，`body_models/mano/MANO_RIGHT.pkl` 和可复用的 `models/ultralytics/bbox/yolov8x.pt`。这些文件缺失不影响官方 ExMR。YOLOv8x 不能替代 YOLO11x。[ExMR 手部特征提取](https://github.com/twehrbein/ExMR/blob/main/exmr/preprocessing/hand_features.py)直接使用 `hamer/data/mano_mean_params.npz`。

## Windows 保持现有 ComfyUI，在 WSL2 单独处理视频

如果 Windows 原生 ComfyUI 继续运行，且 WSL2 内已经按官方说明配置好 ExMR、CUDA、模型和 DINOv3 缓存，可以直接导入 WSL2 生成的 NPZ。这条路径无需为 Windows 上的 ComfyUI 设置独立 Python。

将一段视频保存为 `E:\ComfyUI\input\exmr-take.mp4`。在 WSL2 中激活已准备好的 ExMR Python 环境，将下面的 `/opt/ExMR` 改为实际仓库根目录。以下命令处理视频开头至第 5 秒，使用示例路径中的模型，并在 ComfyUI 输出目录下新建独立结果文件夹。

```bash
(
set -e
cd /opt/ExMR
export EXMR_CHECKPOINT_DIR=/mnt/e/ComfyUI/models/eagle_pose
export HF_HUB_OFFLINE=1 YOLO_AUTOINSTALL=false YOLO_OFFLINE=true
out=$(mktemp -d /mnt/e/ComfyUI/output/exmr-take-XXXXXXXX)
python tools/demo.py --video /mnt/e/ComfyUI/input/exmr-take.mp4 \
  --checkpoint_dir "$EXMR_CHECKPOINT_DIR" --output_dir "$out" \
  --mode accurate --vo simplevo --fps30 --no_render --start 0 --end 5
test -s "$out/results.npz" && wslpath -w "$out/results.npz"
)
```

最后一行会显示 Windows 路径，例如 `E:\ComfyUI\output\exmr-take-AB12cd34\results.npz`。在工作台选择导入 NPZ 动作，打开该文件。若要处理其他区间，修改起止秒数，保持单段不超过 60 秒。外部处理会保留整个结果目录。请自行管理其中的视频缓存和输出文件。

## 推理与排查

工作台使用[官方示例](https://github.com/twehrbein/ExMR/blob/main/tools/demo.py)的 `--mode accurate --vo simplevo --fps30 --no_render` 参数。人体检测采用 YOLO11x，关键点使用 1024×768 的 Sapiens2，移动相机估计使用 SimpleVO，无需另装 DPVO。接近 30 fps 的视频保留原帧率。起止时间按秒传给 `--start` 和 `--end`，仅处理指定片段。

- 支持 MP4、M4V、MOV、MKV、WebM、AVI。每次上传最多 256 MiB，总像素不超过 4096 × 2160，单段最长 60 秒。建议先用一段 3 至 5 秒的清晰单人视频验证。
- 文件就绪仅表示解释器、FFmpeg、代码和必需的模型文件存在。首次推理才会检查独立环境的 CUDA 和实际依赖。失败时请查看 ComfyUI 控制台上的 ExMR 日志。
- 每个服务进程同时运行一个 ExMR 任务，最长 30 分钟。处理时会生成临时视频、逐帧 JPEG 和中间文件，请预留磁盘空间。服务端任务取消或超时时会终止子进程并清理临时目录。
- 只解析 [results.npz](https://github.com/twehrbein/ExMR/blob/main/docs/OUTPUTS.md) 中的世界坐标关节。返回 Eagle 动作数据后清理本次输入和输出。需要原始 NPZ、BVH 或 AMASS 文件时，请直接在自己的 ExMR 环境运行官方示例。

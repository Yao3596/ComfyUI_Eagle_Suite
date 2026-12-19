# 在 Eagle 中导入 SMPL-X 动作

在 ComfyUI 的 Eagle 姿态工作台中，通过动作导入选择单人 `.npz` 文件。优先选择 ExMR 的 `results.npz` 或 RGBMocap 的 `*_joints.npz`，它们已经包含 3D 关节。纯参数文件需要把授权模型放到 ComfyUI 模型目录下的 `eagle_pose/body_models/smplx/SMPLX_NEUTRAL.npz`。

工作台接收最大 32 MiB 的 NPZ，解压后不超过 64 MiB，最多含 64 个顶层 NPY 数组。单次导入最多 3600 帧、60 秒、60 fps。长视频可在本地用下面的脚本截取片段，再导入生成的 `eagle-motion` v1 JSON。脚本使用装有 NumPy 的 Python，在 Eagle 开发目录中运行，全程离线。请为输出文件选择新文件名。

## 已有 3D 关节时

```powershell
python tools/convert_pose_motion.py "D:\ExMR\results.npz" "D:\ExMR\dance.json"
python tools/convert_pose_motion.py "D:\RGBMocap\initial_joints.npz" "D:\RGBMocap\take.json"
```

- [ExMR 的 results.npz](https://github.com/twehrbein/ExMR/blob/main/docs/OUTPUTS.md) 优先使用 `joints_global`。76 点包括指尖、脚跟、脚趾和面部定位点。加 `--camera` 可改用 `joints_incam`，脚本会翻转 Y、Z 轴。
- [RGBMocap 导出的 *_joints.npz](https://github.com/toyxyz/toyxyz_RGBMocap/blob/main/mocap/export.py) 中的 `joints` 仅有 22 个身体关节，能保留手腕位置，没有手指数据。请按实际输出选择原始或修正后的文件。
- 自备数组可命名为 `joints` 或 `joints_3d`，尺寸为 `(帧数, 关节数, 3)`，单位米，按 [SMPL-X 关节顺序](https://github.com/vchoutas/smplx/blob/main/smplx/joint_names.py) 排列。支持 22、24、55、76、127、144 个关节，55 点只含指节，缺失的指尖留空。默认 +Y 向上、+Z 朝前。可用 `--axes opencv` 或 `--axes zup` 指定输入坐标系。

上述关节文件都不需要人体模型权重。工作台拒绝含 pickle 对象的数组，脚本和工作台均不加载 `.pt`、`.pkl` 文件。

## 只有 SMPL-X 参数时

```powershell
python tools/convert_pose_motion.py "D:\ExMR\dance_amass.npz" "D:\ExMR\clip.json" --model "D:\models\smplx\SMPLX_NEUTRAL.npz" --start 30 --stop 330 --step 2
```

请使用已在本地取得授权的 [SMPL-X 中性模型](https://smpl-x.is.tue.mpg.de/)。脚本不下载权重。它用 NumPy 计算关节和表面定位点，支持以下输入。

- ExMR 早期输出中的 `smplx_global_*` 或 `smplx_incam_*` 参数，以及无前缀的 `body_pose`（63 维）、`global_orient`、`transl`、`betas`、`left_hand_pose` 和 `right_hand_pose`。旋转使用弧度制轴角，每手 45 维。默认按 ExMR 的平手基准处理。若手指旋转相对于模型平均手势，请加 `--hand-mean model`。
- [ExMR 的 AMASS 导出](https://github.com/twehrbein/ExMR/blob/main/exmr/export.py) 使用 `poses`（165 维）、`trans`、`betas` 和 `mocap_frame_rate`，脚本自动把 Z 向上转为 Y 向上。无帧率标记的 Z 向上文件请加 `--axes zup`。

脚本优先读取文件帧率，缺失时使用 30 fps，`--fps 25` 可覆盖源帧率。帧号从 0 开始，`--stop` 指定的帧不包含在内。上例保留第 30 到 328 帧中的偶数帧，输出帧率减半并保留采样时间间隔。长视频可用这些选项截取片段。

输出包含关节位置，未保留原始网格、面部表情或相机参数。仅有 2D 关键点、手部 PCA 系数、多人批次或其他骨骼顺序的输入，需要先转为上述格式。

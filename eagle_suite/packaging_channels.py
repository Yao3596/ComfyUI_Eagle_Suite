"""A single ComfyUI connection carries all passes from one packaging shot."""
import base64
import json
import math
import re

from . import packaging_api as api, packaging_storage as storage
from .packaging_studio import EaglePackagingStudio, decode, tensor


class EaglePackagingWorkbench(EaglePackagingStudio):
    DEPRECATED = False
    DESCRIPTION = "在节点内布置包装、调整机位。应用后把「包装数据」连到「包装通道」取得图像、遮罩和参数。"
    RETURN_TYPES = ("EAGLE_PACKAGING",)
    RETURN_NAMES = ("包装数据",)
    OUTPUT_TOOLTIPS = ("连接「包装通道」可取出同机位的全部图像与参数。",)

    def read(self, shot_id="", background=None):
        # Preserve the original tuple and its tensors. Every downstream consumer
        # must see the very same shot, including when following the live API.
        return (super().read(shot_id, background),)


def _number(value, default=0.0):
    try:
        if value is not None and not isinstance(value, bool):
            number = float(value)
            if math.isfinite(number):
                return number
    except (ValueError, TypeError, OverflowError):
        pass
    return default


def _object(value):
    return value if isinstance(value, dict) else {}


def _angles(camera, controls):
    # P9 provides a Y-up camera pose. Eagle also stores exact slider values,
    # which preserve the yaw at a vertical view.
    eye, target = camera.get("position"), camera.get("target")
    yaw = pitch = 0.0
    if all(isinstance(p, list) and len(p) == 3 for p in (eye, target)):
        x, y, z = (_number(a) - _number(b) for a, b in zip(eye, target))
        yaw = math.degrees(math.atan2(x, z))
        pitch = math.degrees(math.atan2(y, math.hypot(x, z)))
    return _number(controls.get("yaw"), yaw), _number(controls.get("pitch"), pitch)


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _legend(objects):
    def text(value):
        return " ".join(value[:64].split()) if isinstance(value, str) else ""

    if not isinstance(objects, list):
        return []
    rows = []
    for obj in objects:
        if not isinstance(obj, dict) or obj.get("visible") is False:
            continue
        color = obj.get("idColor")
        if not isinstance(color, str) or not re.fullmatch("#[a-fA-F0-9]{6}", color) or color == "#000000":
            continue
        rows.append({"id": text(obj.get("id")), "name": text(obj.get("name")),
                     "shape": text(obj.get("shape")), "idColor": color.lower(),
                     "product": obj.get("product") is True})
    return rows


def _id_image(shot_id, scene):
    # Optional project attachment, never a URL to fetch or an arbitrary path.
    # The project is already capped at 48 MiB, including base64 expansion.
    prefix = "data:image/png;base64,"
    try:
        value = api.parse(storage.read_project(shot_id)).get("idMap")
        if not isinstance(value, str) or not value.startswith(prefix) or len(value) > storage.MAX_PROJECT:
            return None
        png = base64.b64decode(value[len(prefix):], validate=True)
        # Limit this pass to 8-bit RGB/RGBA. decode also checks the PNG format,
        # interlacing and exact shot dimensions before loading its pixels.
        if len(png) < 45 or png[25] not in (2, 6):
            return None
        return tensor(decode(scene, "idMap", png))
    except (api.WorkbenchError, OSError, ValueError, OverflowError):
        # A missing or damaged optional attachment must not invalidate P9.
        return None


def _regions(package, scene):
    rows = _legend(_object(scene.get("eagle")).get("objects"))
    # Avoid reading a potentially large project for ordinary P9 or old shots.
    image = _id_image(package[9], scene) if rows else None
    if image is None:
        image = package[1].unsqueeze(-1).expand(-1, -1, -1, 3)
        rows = [{"id": "foreground", "name": "产品前景", "shape": "mask",
                 "idColor": "#ffffff", "product": True}]
        return image, _json(rows), "当前使用前景遮罩。#ffffff 为产品前景，#000000 为背景。", False
    labels = []
    for row in rows:
        name = row["name"] or row["shape"] or row["id"]
        role = "产品" if row["product"] else "摆件"
        labels.append(f"{row['idColor']} 对应{role}「{name}」")
    prompt = "按分区图保持物体的位置和轮廓。#000000 为背景，" + "，".join(labels) + "。成片中去除分区色。"
    return image, _json(rows), prompt, True


def _chroma(product, alpha, scene):
    # Original shots may omit the editor state. Prefer the shot's explicit
    # screen color, then the editable scene's setting, then green.
    for color in (scene.get("chroma"), _object(scene.get("eagle")).get("chroma")):
        if isinstance(color, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            break
    else:
        color = "#00ff00"
    # Broadcast one RGB triplet instead of allocating a full background frame.
    rgb = product.new_tensor(tuple(bytes.fromhex(color[1:]))) / 255
    return rgb.lerp(product, alpha.unsqueeze(-1))


def _parameters(scene):
    camera = _object(scene.get("camera"))
    controls = _object(_object(scene.get("eagle")).get("cam"))
    products = scene.get("products")
    products = products if isinstance(products, list) else []
    design = _object(_object(products[0]).get("design")) if products else {}
    depth = _object(scene.get("depthRange"))
    yaw, pitch = _angles(camera, controls)
    numbers = (
        scene["width"], scene["height"], len(products),
        _number(design.get("length")), _number(design.get("width")), _number(design.get("height")),
        _number(camera.get("focalLength"), _number(controls.get("focal"))), yaw, pitch,
        _number(camera.get("zoom"), _number(controls.get("zoom"), 100.0) / 100.0),
        _number(depth.get("near")), _number(depth.get("far")),
    )
    return numbers, camera, products


def brief_values(target=""):
    """Resolve the same shot as execution, without opening PNGs or project.json."""
    def load(info, client):
        data = api.read_file(info, "scene", client)
        scene = json.loads(decode(info, "scene", data))
        numbers, _, _ = _parameters(scene)
        values = {7: "stage" in info["files"], 9: info["id"]}
        values.update(enumerate(numbers, 11))
        # Object colors alone cannot prove that the optional PNG is present.
        if not _legend(_object(scene.get("eagle")).get("objects")):
            values[29] = False
        return values

    return api.batch(target, load)


class EaglePackagingChannels:
    CATEGORY = EaglePackagingStudio.CATEGORY
    DESCRIPTION = "从一份包装数据取出同机位图像、遮罩和相机参数。主产品尺寸取产品列表第一件的设计尺寸。"
    FUNCTION = "execute"
    RETURN_TYPES = EaglePackagingStudio.RETURN_TYPES + (
        "INT", "INT", "INT", "FLOAT", "FLOAT", "FLOAT",
        "FLOAT", "FLOAT", "FLOAT", "FLOAT", "FLOAT", "FLOAT",
        "STRING", "STRING", "STRING", "IMAGE", "STRING", "STRING", "BOOLEAN", "IMAGE",
    )
    RETURN_NAMES = EaglePackagingStudio.RETURN_NAMES + (
        "画面宽度", "画面高度", "产品数量", "主产品长 mm", "主产品宽 mm", "主产品高 mm",
        "焦距 mm", "环绕角度", "俯拍角度", "缩放比例", "深度近端 mm", "深度远端 mm",
        "相机 JSON", "灯光 JSON", "产品 JSON",
        "物体分区图", "颜色对照 JSON", "颜色提示词", "含分区图", "色幕图",
    )
    OUTPUT_TOOLTIPS = EaglePackagingStudio.OUTPUT_TOOLTIPS + (
        "输出宽度，单位为像素。", "输出高度，单位为像素。", "当前机位的可见产品数量。",
        "首件产品设计长度。", "首件产品设计宽度。", "首件产品设计高度。",
        "相机焦距。", "水平环绕角，单位为度。", "俯拍角，单位为度。", "相机缩放倍数，1 表示 100%。",
        "深度图灰度 255 对应的视轴距离。", "深度图灰度 1 对应的视轴距离。",
        "相机姿态和投影参数。", "当前场景的灯光参数。", "所有产品的设计尺寸、位置、旋转与开合参数。",
        "按颜色区分可见产品与摆件，黑色表示背景。旧机位回退到产品前景遮罩。",
        "分区颜色与物体名称、类型、ID 的对应表。", "描述分区颜色和物体对应关系的提示词。",
        "有本机工程分区图时为真，使用前景遮罩代替时为假。",
        "将产品按原始 Alpha 叠在绿幕、蓝幕或自定义纯色上。未设置时使用绿幕。",
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"package": ("EAGLE_PACKAGING", {"display_name": "包装数据"})}}

    def unpack(self, package):
        if not isinstance(package, tuple) or len(package) != len(EaglePackagingStudio.RETURN_TYPES):
            raise api.WorkbenchError("请连接「包装工作台」的包装数据输出。")
        scene = json.loads(package[8])
        numbers, camera, products = _parameters(scene)
        return package + numbers + (
            _json(camera), _json(scene.get("lights") or {}), _json(products),
            *_regions(package, scene),
            _chroma(package[0], package[3], scene),
        )

    def execute(self, package):
        result = self.unpack(package)
        values = {i: result[i] for i in (7, 9, *range(11, 23), 29)}
        return {"ui": {"pack_values": [_json(values)]}, "result": result}

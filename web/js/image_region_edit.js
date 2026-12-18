import { app } from "../../../scripts/app.js";

const CROP = "EagleLocalInpaintCrop";
const STITCH = "EagleLocalInpaintStitch";

const cropInputs = {
  image: "原图", mask: "重绘遮罩", optional_context_mask: "上下文遮罩",
  mode: "裁切模式", context_pixels: "上下文边距", feather: "回填羽化",
  target_width: "目标宽度", target_height: "目标高度",
  x: "原图选区 X", y: "原图选区 Y", width: "选区宽度", height: "选区高度",
  context_from_mask_extend_factor: "上下文倍率",
  output_resize_to_target_size: "缩放至目标尺寸", output_padding: "输出对齐倍数",
  downscale_algorithm: "缩小算法", upscale_algorithm: "放大算法",
  mask_fill_holes: "遮罩填孔", mask_expand_pixels: "遮罩扩展像素",
  mask_invert: "遮罩反相", mask_hipass_filter: "遮罩高通阈值",
  mask_blend_pixels: "遮罩混合像素",
  preresize: "预缩放", preresize_mode: "预缩放模式",
  preresize_min_width: "预缩放最小宽", preresize_min_height: "预缩放最小高",
  preresize_max_width: "预缩放最大宽", preresize_max_height: "预缩放最大高",
  extend_for_outpainting: "扩展画布", extend_up_factor: "上侧倍率",
  extend_down_factor: "下侧倍率", extend_left_factor: "左侧倍率",
  extend_right_factor: "右侧倍率", device_mode: "处理设备",
};

const cropOutputs = {
  region: "回填数据", cropped_image: "裁切图像", cropped_mask: "裁切遮罩",
  working_width: "重绘图宽", working_height: "重绘图高", coordinates_json: "坐标 JSON",
};

const controls = new Set(["mode", "output_resize_to_target_size", "preresize", "preresize_mode", "extend_for_outpainting"]);
const bound = new WeakSet();

function labelSlots(slots, labels) {
  for (const slot of slots ?? []) {
    // Leave custom port labels intact, including after loading a workflow.
    if (Object.hasOwn(labels, slot.name)) slot.localized_name = labels[slot.name];
  }
}

function syncCrop(node) {
  if (!node.widgets?.length) return;
  const linked = new Set((node.inputs ?? []).filter(s => s.link != null).map(s => s.widget?.name ?? s.name));
  const values = Object.fromEntries(node.widgets.map(w => [w.name, w.value]));
  // A linked control can change at execution time. Keep all its dependent fields available.
  const rect = linked.has("mode") || values.mode === "rectangle";
  const resize = linked.has("output_resize_to_target_size") || values.output_resize_to_target_size !== false;
  const advanced = !!node.properties.eagleCropAdvanced;
  const pre = advanced && (linked.has("preresize") || values.preresize);
  const min = pre && (linked.has("preresize_mode") || values.preresize_mode !== "最大尺寸");
  const max = pre && (linked.has("preresize_mode") || values.preresize_mode !== "最小尺寸");
  const extend = linked.has("extend_for_outpainting") || values.extend_for_outpainting;
  const visible = {
    mode: true, context_pixels: true, feather: true,
    target_width: resize, target_height: resize,
    x: rect, y: rect, width: rect, height: rect,
    context_from_mask_extend_factor: true, output_resize_to_target_size: true,
    preresize_mode: pre, preresize_min_width: min, preresize_min_height: min,
    preresize_max_width: max, preresize_max_height: max,
    extend_up_factor: advanced && extend, extend_down_factor: advanced && extend,
    extend_left_factor: advanced && extend, extend_right_factor: advanced && extend,
  };
  const frame = linked.has("extend_for_outpainting") ? "画布" : extend ? "扩图" : "原图";
  labelSlots(node.outputs, {
    ...cropOutputs,
    x: frame + "裁切 X", y: frame + "裁切 Y",
    width: frame + "裁切宽", height: frame + "裁切高",
  });
  let changed = false;
  for (const widget of node.widgets) {
    if (widget.name === "高级设置") widget.label = advanced ? "收起高级设置" : "展开高级设置";
    if (!Object.hasOwn(cropInputs, widget.name) || String(widget.type).startsWith("converted-widget")) continue;
    const hide = !linked.has(widget.name) && !(visible[widget.name] ?? advanced);
    if ((widget.visibility?.suppression?.byExtension ?? widget.hidden) === hide) continue;
    widget.hidden = hide;
    changed = true;
  }
  if (changed) node.setSize([node.size[0], node.computeSize()[1]]);
  node.setDirtyCanvas(true, true);
}

function setup(node, crop) {
  if (!crop) {
    labelSlots(node.inputs, { region: "回填数据", edited_image: "重绘图像", replacement_mask: "替换遮罩" });
    labelSlots(node.outputs, { image: "回填图像" });
    return;
  }
  labelSlots(node.inputs, cropInputs);
  for (const widget of node.widgets) {
    if (Object.hasOwn(cropInputs, widget.name)) widget.label = cropInputs[widget.name];
    // Nodes 2.0 invokes the widget callback without calling node.onWidgetChanged.
    if (!controls.has(widget.name) || bound.has(widget)) continue;
    const callback = widget.callback;
    widget.callback = function (...args) {
      const result = callback?.apply(this, args);
      syncCrop(node);
      return result;
    };
    bound.add(widget);
  }
  if (node.widgets.some(w => w.name === "preresize") && !node.widgets.some(w => w.name === "高级设置")) {
    // Append only, and exclude the UI toggle from both positional workflows and API prompts.
    const button = node.addWidget("button", "高级设置", null, () => {
      node.properties.eagleCropAdvanced = !node.properties.eagleCropAdvanced;
      syncCrop(node);
    }, { serialize: false });
    button.serialize = false;
  }
  syncCrop(node);
}

app.registerExtension({
  name: "EagleSuite.ImageRegionEdit",
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== CROP && nodeData.name !== STITCH) return;
    const proto = nodeType.prototype;
    for (const hook of ["onNodeCreated", "onConfigure"]) {
      const original = proto[hook];
      proto[hook] = function (...args) {
        const result = original?.apply(this, args);
        setup(this, nodeData.name === CROP);
        return result;
      };
    }
    if (nodeData.name !== CROP) return;
    const connected = proto.onConnectionsChange;
    proto.onConnectionsChange = function (...args) {
      const result = connected?.apply(this, args);
      syncCrop(this);
      return result;
    };
  },
});

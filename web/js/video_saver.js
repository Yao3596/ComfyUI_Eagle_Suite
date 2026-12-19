/**
 * 🦅 Eagle Video Saver Suite - 前端兼容层
 *
 * 原生视频/图像复用输入，保留旧工作流连线和原生参数的序列化顺序。
 */
import { app } from "../../../scripts/app.js";

const MEDIA_INPUTS = {
  EagleImagesToVideo: { primary: "images", type: "IMAGE,VIDEO", alias: "input_video", aliasType: "VIDEO" },
  EagleVideoConverter: { primary: "video", type: "VIDEO,IMAGE", alias: "images", aliasType: "IMAGE" },
  EagleBatchVideoLoader: { primary: "video", type: "VIDEO,IMAGE", alias: "images", aliasType: "IMAGE" },
  EagleAdvancedVideoSaver: { primary: "images", type: "IMAGE,VIDEO", alias: "video", aliasType: "VIDEO" },
  EagleVideoGifPreviewNode: { primary: "video", type: "VIDEO,IMAGE", alias: "images", aliasType: "IMAGE" },
};
const MEDIA_INPUT_LABEL = "视频 / 图像";
const VIDEO_WIDGET_ORDER = {
  EagleImagesToVideo: [
    "eagle_folder", "local_save_path", "filename_prefix", "format", "fps", "quality",
    "size_mode", "resolution", "frame_skip", "frame_limit", "crf", "custom_width",
    "custom_height", "tags", "annotation", "star",
  ],
  EagleVideoConverter: [
    "eagle_folder", "local_save_path", "filename_prefix", "format", "quality", "size_mode",
    "resolution", "fps", "frame_limit", "speed", "target_fps", "custom_width",
    "custom_height", "tags", "annotation", "star",
  ],
};
const LEGACY_SEPARATOR_INDEXES = {
  EagleImagesToVideo: new Set([0, 5, 10, 19]),
  EagleVideoConverter: new Set([0, 5, 9, 19]),
};

function findWidget(node, name) {
  return (node.widgets || []).find((widget) => widget.name === name);
}

function hasLinkedWidgetInput(node, name) {
  return (node.inputs || []).some((input) => input.link != null && (input.widget?.name === name || input.name === name));
}

function setWidgetVisible(node, widget, visible) {
  if (!widget || hasLinkedWidgetInput(node, widget.name) || String(widget.type).startsWith("converted-widget")) return;
  if (!widget._eagleVideoOriginal) {
    widget._eagleVideoOriginal = {
      type: widget.type,
      computeSize: widget.computeSize,
      draw: widget.draw,
      options: { ...(widget.options || {}) },
    };
  }
  const original = widget._eagleVideoOriginal;
  if (visible) {
    widget.type = original.type;
    widget.computeSize = original.computeSize;
    widget.draw = original.draw;
    widget.options = { ...original.options };
    widget.hidden = false;
    if (widget.inputEl) widget.inputEl.style.display = "";
  } else {
    widget.type = "hidden";
    widget.computeSize = () => [0, -4];
    widget.draw = () => {};
    widget.hidden = true;
    widget.options = { ...(widget.options || {}), hidden: true, vueNode: "never", hideInPanel: true };
    if (widget.inputEl) widget.inputEl.style.display = "none";
  }
  // ComfyUI 2.0 keeps widgets in a shallowReactive array, so nested option
  // changes alone do not re-run its visibility filter.
  const index = node?.widgets?.indexOf(widget) ?? -1;
  if (index >= 0) node.widgets.splice(index, 1, widget);
}

function syncInterpolationInput(node, visible) {
  const name = "interpolation_multiplier";
  const widget = findWidget(node, name);
  if (!widget) return;
  const index = (node.inputs || []).findIndex(input => input.name === name);
  const input = node.inputs?.[index];
  if (!visible && widget.type === "hidden" && input?.widget?.name === name && input.link == null) {
    widget._eagleInterpolationInput = {
      type: input.type, shape: input.shape, widget: input.widget,
      label: input.label, localized_name: input.localized_name,
    };
    node.removeInput(index);
  } else if (visible && !input && widget._eagleInterpolationInput) {
    const { type, ...options } = widget._eagleInterpolationInput;
    node.addInput(name, type, options);
  }
}

function removeLegacySeparators(node) {
  if (!node.widgets) return;
  node.widgets = node.widgets.filter((widget) => !String(widget?.name || "").startsWith("__sep__"));
}

function normalizeLegacyVideoWorkflowInfo(info, nodeName) {
  if (!info || !Object.hasOwn(VIDEO_WIDGET_ORDER, nodeName)) return false;
  const order = VIDEO_WIDGET_ORDER[nodeName];
  const named = info.widgets_values_named;
  const separatorKeys = named && typeof named === "object"
    ? Object.keys(named).filter((key) => key.startsWith("__sep__"))
    : [];
  let changed = false;
  const legacyIndexes = LEGACY_SEPARATOR_INDEXES[nodeName];
  if (Array.isArray(info.widgets_values) && info.widgets_values.length === order.length + legacyIndexes.size) {
    info.widgets_values = info.widgets_values.filter((_value, index) => !legacyIndexes.has(index));
    changed = true;
  }
  if (separatorKeys.length) {
    // Rebuild the positional payload from stable names before ComfyUI's native
    // onConfigure consumes it. This repairs workflows saved while the old
    // orange pseudo-widgets occupied four serialized positions.
    const positional = info.widgets_values;
    info.widgets_values = order.map((name, index) => Object.hasOwn(named, name) ? named[name] : positional?.[index]);
    for (const key of separatorKeys) delete named[key];
    changed = true;
  }

  const values = info.widgets_values;
  if (!Array.isArray(values) || values.length !== order.length) return changed;
  const positional = Object.fromEntries(order.map((name, index) => [name, values[index]]));
  const preferred = { ...positional, ...(named && typeof named === "object" ? named : {}) };
  const sourceName = nodeName === "EagleImagesToVideo" ? "crf" : "target_fps";
  const hasSavedNumericShift = (snapshot) => (
    typeof snapshot.tags === "number" && Number.isFinite(snapshot.tags) &&
    typeof snapshot.annotation === "number" && Number.isFinite(snapshot.annotation) &&
    typeof snapshot[sourceName] === "number" &&
    (sourceName !== "crf" || Number.isInteger(snapshot[sourceName])) &&
    snapshot[sourceName] >= 0 && snapshot[sourceName] <= (sourceName === "crf" ? 51 : 120) &&
    Number.isInteger(snapshot.custom_width) && snapshot.custom_width >= 64 && snapshot.custom_width <= 8192 &&
    snapshot.tags === snapshot[sourceName] && snapshot.annotation === snapshot.custom_width
  );
  if (hasSavedNumericShift(positional) || hasSavedNumericShift(preferred)) {
    // An old restore skipped native DOM text widgets, then saved CRF/FPS and
    // width into these two STRING fields. Numeric-looking strings are valid
    // user text; only the exact duplicated JSON-number pair is recoverable.
    for (const name of ["tags", "annotation"]) {
      const text = typeof named?.[name] === "string" ? named[name]
        : typeof positional[name] === "string" ? positional[name] : "";
      values[order.indexOf(name)] = text;
      if (named && typeof named === "object") named[name] = text;
    }
    changed = true;
  }
  return changed;
}

function syncVideoWidgets(node, nodeName) {
  if (VIDEO_WIDGET_ORDER[nodeName]) {
    removeLegacySeparators(node);
    const sizeMode = findWidget(node, "size_mode");
    const resolution = findWidget(node, "resolution");
    const showResolution = hasLinkedWidgetInput(node, "size_mode") || sizeMode?.value !== "original";
    const showCustom = showResolution && (hasLinkedWidgetInput(node, "resolution") ||
      String(resolution?.value || "").toLowerCase() === "custom");
    setWidgetVisible(node, resolution, showResolution);
    setWidgetVisible(node, findWidget(node, "custom_width"), showCustom);
    setWidgetVisible(node, findWidget(node, "custom_height"), showCustom);
  }

  if (nodeName === "EagleImagesToVideo") {
    const customQuality = hasLinkedWidgetInput(node, "quality") || findWidget(node, "quality")?.value === "custom";
    setWidgetVisible(node, findWidget(node, "crf"), customQuality);
  }
  if (nodeName === "EagleAdvancedVideoSaver") {
    const interpolate = hasLinkedWidgetInput(node, "enable_interpolation") || findWidget(node, "enable_interpolation")?.value === true;
    setWidgetVisible(node, findWidget(node, "interpolation_multiplier"), interpolate);
    // Wait until restored links have been associated with their final slots.
    queueMicrotask(() => syncInterpolationInput(node, interpolate));
  }
  node.setDirtyCanvas?.(true, true);
}

function syncMediaInput(node, nodeName) {
  const config = MEDIA_INPUTS[nodeName];
  const inputs = node.inputs || [];
  const primary = inputs.find((input) => input.name === config.primary);
  if (!primary) return;
  primary.type = config.type;
  const aliasIndex = inputs.findIndex((input) => input.name === config.alias);
  const alias = inputs[aliasIndex];
  if (alias?.link != null) {
    alias.type = config.aliasType;
    if (primary.label === MEDIA_INPUT_LABEL) delete primary.label;
    return;
  }
  primary.label = MEDIA_INPUT_LABEL;
  if (alias) node.removeInput(aliasIndex);
}

function installVideoNodeUi(node, nodeName) {
  syncMediaInput(node, nodeName);
  for (const name of ["size_mode", "resolution", "quality", "enable_interpolation"]) {
    const widget = findWidget(node, name);
    if (!widget || widget._eagleVideoVisibilityBound) continue;
    widget._eagleVideoVisibilityBound = true;
    const originalCallback = widget.callback;
    widget.callback = function () {
      const result = originalCallback?.apply(this, arguments);
      syncVideoWidgets(node, nodeName);
      return result;
    };
  }
  syncVideoWidgets(node, nodeName);
}

function migrateVideoWorkflowInputs(workflow) {
  const remaps = new Map();
  for (const node of workflow?.nodes || []) {
    normalizeLegacyVideoWorkflowInfo(node, node?.type);
    const config = MEDIA_INPUTS[node?.type];
    if (!config || !Array.isArray(node.inputs)) continue;
    const primaryIndex = node.inputs.findIndex((input) => input.name === config.primary);
    const aliasIndex = node.inputs.findIndex((input) => input.name === config.alias);
    const primary = node.inputs[primaryIndex >= 0 ? primaryIndex : aliasIndex];
    if (!primary) continue;
    primary.name = config.primary;
    primary.type = config.type;
    if (primaryIndex < 0 || aliasIndex < 0) continue;

    const alias = node.inputs[aliasIndex];
    if (primary.link != null && alias.link != null) {
      // The backend still accepts the older two-input call when both sources are wired.
      alias.type = config.aliasType;
      continue;
    }
    primary.link = primary.link ?? alias.link ?? null;
    node.inputs.splice(aliasIndex, 1);
    remaps.set(String(node.id), { aliasIndex, primaryIndex: node.inputs.indexOf(primary) });
  }

  for (const link of workflow?.links || []) {
    if (!link) continue;
    const tuple = Array.isArray(link);
    const target = remaps.get(String(tuple ? link[3] : link.target_id));
    if (!target) continue;
    const slot = tuple ? link[4] : link.target_slot;
    const next = slot === target.aliasIndex ? target.primaryIndex : slot - Number(slot > target.aliasIndex);
    if (tuple) link[4] = next;
    else link.target_slot = next;
  }

  for (const graph of workflow?.definitions?.subgraphs || []) migrateVideoWorkflowInputs(graph);
}

function syncVideoInfoPorts(node, definition) {
  const types = definition.output || [];
  const names = definition.output_name || [];
  if (types[7] !== "VHS_FILENAMES" || types[8] !== "STRING") return;
  const input = (node.inputs || []).find(slot => slot.name === "video_path");
  const inputType = (definition.input?.required?.video_path || definition.input?.optional?.video_path)?.[0];
  if (input && typeof inputType === "string") input.type = inputType;
  const previous = (node.outputs || []).length;
  for (let index = previous; index < types.length; index++) {
    node.addOutput(names[index] || types[index], types[index]);
  }
  if (previous < types.length && node.computeSize && node.setSize) {
    const minimum = node.computeSize();
    node.setSize([node.size?.[0] || minimum[0], Math.max(node.size?.[1] || 0, minimum[1])]);
  }
}

app.registerExtension({
  name: "ComfyUI_Eagle_Suite.VideoNodes",
  beforeConfigureGraph: migrateVideoWorkflowInputs,
  async beforeRegisterNodeDef(nodeType, nodeData) {
    const nodeName = nodeData.name;
    if (nodeName === "EagleVideoInfo") {
      // Only a matching server schema enables the bridge. Old running servers
      // keep their seven outlets until ComfyUI is restarted normally.
      if (nodeData.output?.[7] !== "VHS_FILENAMES" || nodeData.output?.[8] !== "STRING") return;
      for (const hook of ["configure", "onNodeCreated", "onConfigure"]) {
        const original = nodeType.prototype[hook];
        nodeType.prototype[hook] = function () {
          const result = original?.apply(this, arguments);
          syncVideoInfoPorts(this, nodeData);
          return result;
        };
      }
      return;
    }
    if (!Object.hasOwn(MEDIA_INPUTS, nodeName)) return;
    // LiteGraph consumes widgets_values before onConfigure. Normalize here as
    // well as before graph loading so direct configure/paste works correctly.
    const configure = nodeType.prototype.configure;
    nodeType.prototype.configure = function(info) {
      normalizeLegacyVideoWorkflowInfo(info, nodeName);
      return configure?.apply(this, arguments);
    };
    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const result = onNodeCreated?.apply(this, arguments);
      installVideoNodeUi(this, nodeName);
      setTimeout(() => syncVideoWidgets(this, nodeName), 0);
      return result;
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      normalizeLegacyVideoWorkflowInfo(info, nodeData.name);
      const result = onConfigure?.apply(this, arguments);
      installVideoNodeUi(this, nodeName);
      setTimeout(() => syncVideoWidgets(this, nodeName), 0);
      return result;
    };
  },
});

export { normalizeLegacyVideoWorkflowInfo };

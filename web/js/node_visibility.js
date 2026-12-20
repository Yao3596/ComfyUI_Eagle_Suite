import { app } from "../../../scripts/app.js";

// Pose and MOSS submit these types in internal prompts. Keep registration
// for those prompts and older workflows without offering standalone nodes.
const INTERNAL_NODE_TYPES = new Set([
  "EagleMossPromptAssist",
  "EagleHunyuan3DGenerate",
  "EaglePosePreviewMedia",
  "EaglePosePreviewMesh",
]);

const arranging = new WeakSet();
const guardedSlots = new WeakSet();

function isHiddenWidgetSlot(node, slot, index) {
  if (!slot?.widget || (node.isInputConnected?.(index) ?? slot.link != null)) return false;
  const widget = node.getWidgetFromSlot?.(slot);
  return widget?.hidden === true || widget?.options?.hidden === true || widget?.type === "hidden";
}

function protectHiddenWidgetSlots(prototype) {
  const { arrange, getInputPos } = prototype;
  if (typeof arrange !== "function" || typeof getInputPos !== "function") return;

  prototype.getInputPos = function (index) {
    const originalPosition = getInputPos.call(this, index);
    const slot = this.inputs?.[index];
    if (this.flags?.collapsed || arranging.has(this) ||
        !isHiddenWidgetSlot(this, slot, index)) return originalPosition;
    // The classic hit test includes the port label. Keep the hidden hit area
    // outside the node without changing the persisted slot or its link index.
    const label = slot.label || slot.localized_name || slot.name || "";
    return [this.pos[0] - 20 - 7 * label.length, originalPosition[1]];
  };

  prototype.arrange = function (...args) {
    arranging.add(this);
    try {
      return arrange.apply(this, args);
    } finally {
      arranging.delete(this);
      for (const slot of this.inputs ?? []) {
        if (!slot?.widget || typeof slot.draw !== "function" || guardedSlots.has(slot)) continue;
        guardedSlots.add(slot);
        const node = this;
        const draw = slot.draw;
        slot.draw = function (...drawArgs) {
          const index = node.inputs.indexOf(this);
          if (index < 0 || !isHiddenWidgetSlot(node, this, index)) {
            return draw.apply(this, drawArgs);
          }
        };
      }
    }
  };
}

app.registerExtension({
  name: "EagleSuite.NodeVisibility",
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (INTERNAL_NODE_TYPES.has(nodeData.name)) {
      // Comfy rewrites skip_list on registration and on every DevMode toggle
      // for dev_only definitions. Opt these internal types out on the client.
      if (nodeData.dev_only) nodeData.dev_only = false;
      nodeType.skip_list = true;
    }
    if (String(nodeData.python_module || "").includes("ComfyUI_Eagle_Suite")) {
      protectHiddenWidgetSlots(nodeType.prototype);
    }
  },
  beforeRegisterVueAppNodeDefs(nodeDefs) {
    // Vue search/library uses backend definitions independently of skip_list.
    for (let index = nodeDefs.length - 1; index >= 0; index--) {
      if (INTERNAL_NODE_TYPES.has(nodeDefs[index].name)) nodeDefs.splice(index, 1);
    }
  },
});

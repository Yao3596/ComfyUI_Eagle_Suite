import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../web/js/review_gate_flow.js", import.meta.url), "utf8");
const flow = await import(`data:text/javascript,${encodeURIComponent(source)}`);
const { downstreamOutputIds, reviewApprovalUsesInput, withReviewApprovalScope } = flow;

const nodes = new Map();
const links = {
  10: { origin_id: 1, target_id: 2 },
  11: { origin_id: 2, target_id: 3 },
  12: { origin_id: 1, target_id: 5 },
  13: { origin_id: 6, target_id: 4 },
  14: { origin_id: 7, target_id: 2 },
  15: { origin_id: 8, target_id: 1 },
};
const graph = { links, getNodeById: (id) => nodes.get(Number(id)) };
function node(id, linkIds, output = false) {
  const result = { id, graph, outputs: [{ links: linkIds }], constructor: { nodeData: { output_node: output } } };
  nodes.set(id, result);
  return result;
}
const gate = node(1, [10, 12]);
gate.inputs = [{ link: 15 }];
node(2, [11]).inputs = [{ link: 10 }, { link: 14 }];
node(3, [], true).inputs = [{ link: 11 }];
node(4, [], true);
node(5, [], false);
node(6, [13]);
const downstreamInput = node(7, [14]);
const previewInput = node(8, [15]);
assert.deepEqual(downstreamOutputIds(gate), ["3"]);
await withReviewApprovalScope(gate, ["3"], async () => {
  assert.equal(reviewApprovalUsesInput(downstreamInput), true);
  assert.equal(reviewApprovalUsesInput(previewInput), false);
  assert.equal(reviewApprovalUsesInput(nodes.get(6)), false);
});
assert.equal(reviewApprovalUsesInput(previewInput), true);

const ui = fs.readFileSync(new URL("../web/js/review_gate.js", import.meta.url), "utf8");
assert.match(ui, /app\.queuePrompt\(0,\s*1,\s*outputIds\)/);
assert.match(ui, /widget\.value\s*=\s*token/);
assert.match(ui, /widget\.value\s*=\s*""/);
assert.match(ui, /eagle_review/);

// Exercise real click handlers. Queue completion follows ComfyUI's auto-queue
// rule: an instant-running mode queues another workflow when the queue empties.
async function createGate(mode = "instant-running", legacyAuto = true) {
  let extension;
  const calls = [];
  const apiListeners = {};
  const checkbox = { checked: legacyAuto };
  const document = {
    getElementById: (id) => id === "autoQueueCheckbox" ? checkbox : null,
    head: { appendChild() {} },
    createElement() {
      return {
        style: {}, classList: { toggle() {} }, children: [], listeners: {},
        setAttribute(name, value) { this[name] = value; },
        append(...items) { this.children.push(...items); },
        addEventListener(name, callback) { this.listeners[name] = callback; },
      };
    },
  };
  const app = {
    extensionManager: { queueSettings: { mode, batchCount: 8 } },
    ui: { autoQueueEnabled: legacyAuto, autoQueueMode: "instant", graphHasChanged: true },
    registerExtension(value) { extension = value; },
    async queuePrompt(...args) {
      calls.push({ args, token: gate.widgets[0].value });
      return true;
    },
  };
  vm.runInNewContext(source.replace(/^export /gm, "") + "\n" + ui.replace(/^import .*;\r?\n/gm, ""), {
    app, document, api: { addEventListener(name, listener) { apiListeners[name] = listener; } },
    setTimeout() {}, console,
  });
  await extension.setup?.();
  class ReviewNode {
    constructor() {
      this.id = 1;
      this.size = [430, 340];
      this.widgets = [{ name: "确认令牌", value: "" }, { name: "保存后重新开始", value: false }];
      this.graph = graph;
      this.outputs = [{ links: [10] }];
    }
    addDOMWidget() {}
    setSize(value) { this.size = value; }
  }
  await extension.beforeRegisterNodeDef(ReviewNode, { name: "EagleReviewGate" });
  const gate = new ReviewNode();
  gate.onNodeCreated();
  gate.onExecuted({ eagle_review: [{ state: "pending", token: "candidate-1" }] });
  const click = (button) => button.listeners.click({ stopPropagation() {} });
  const complete = async () => {
    gate.onExecuted({ eagle_review: [{ state: "approved" }] });
    const settings = app.extensionManager.queueSettings;
    if (settings.mode === "instant-running" ||
        (settings.mode === "change" && app.ui.graphHasChanged) ||
        (app.ui.autoQueueEnabled && app.ui.autoQueueMode === "instant")) {
      await app.queuePrompt(0, settings.batchCount);
    }
  };
  return { gate, app, calls, checkbox, click, complete, apiListeners };
}

{
  const harness = await createGate();
  await harness.click(harness.gate._eagleReviewView.approve);
  await harness.complete();
  assert.equal(harness.calls.length, 1, "approval must stop after saving, even with instant auto-queue enabled");
  assert.deepEqual(Array.from(harness.calls[0].args[2]), ["3"], "approval must target downstream outputs only");
  assert.equal(harness.calls[0].token, "candidate-1");
  assert.equal(harness.app.extensionManager.queueSettings.mode, "disabled");
  assert.equal(harness.app.ui.autoQueueEnabled, false);
  assert.equal(harness.checkbox.checked, false);
}

{
  const harness = await createGate("disabled", false);
  await harness.click(harness.gate._eagleReviewView.approve);
  await harness.click(harness.gate._eagleReviewView.approve);
  assert.equal(harness.calls.length, 1, "the same pending result must not be queued twice before backend execution");
}

{
  const harness = await createGate("disabled", false);
  // The user can change queue mode while a candidate is waiting. The continue
  // button must stop that mode before mutating its transient approval widget.
  harness.app.extensionManager.queueSettings.mode = "change";
  harness.app.ui.autoQueueEnabled = true;
  await harness.click(harness.gate._eagleReviewView.approve);
  await harness.complete();
  assert.equal(harness.calls.length, 1, "auto-queue on change must not restart after approval");
}

{
  const harness = await createGate("instant-running", true);
  await harness.click(harness.gate._eagleReviewView.regenerate);
  await harness.complete();
  assert.equal(harness.calls.length, 1, "regenerate is also one manual run, not a new auto-queue loop");
}

{
  const harness = await createGate("disabled", false);
  harness.app.extensionManager.queueSettings.mode = "instant-running";
  harness.apiListeners.executed?.({ detail: { output: { eagle_inactive_execution: [true] } } });
  assert.equal(harness.app.extensionManager.queueSettings.mode, "disabled",
    "a workflow containing only inactive Eagle nodes must not spin an automatic no-op loop");
}

{
  const h = await createGate("disabled", false);
  h.apiListeners.eagle_preview_waiting({ detail: { node_ids: ["1"] } });
  assert.equal(h.gate._eagleReviewView.approve.disabled, true, "old confirmation must be disabled while upstream runs");
  assert.match(h.gate._eagleReviewView.status.textContent, /等待本轮输入/);
  h.gate.onExecuted({ eagle_review: [{ state: "pending", token: "new-value" }] });
  assert.equal(h.gate._eagleReviewView.approve.disabled, false, "confirmation becomes available only after current input arrives");
  h.gate.title = "🦅 保存前确认";
  h.gate.onConfigure();
  assert.equal(h.gate.title, "🦅 预览确认");
}

{
  const h = await createGate("disabled", false);
  await h.click(h.gate._eagleReviewView.approve);
  h.apiListeners.executed({ detail: { node: "1", prompt_id: "save", output: { eagle_review: [{ state: "approved" }] } } });
  h.apiListeners.execution_success({ detail: { prompt_id: "save" } });
  assert.match(h.gate._eagleReviewView.status.textContent, /已结束/);
  assert.equal(h.calls.length, 1);
}

{
  const h = await createGate("disabled", false);
  h.gate.widgets[1].value = true;
  await h.click(h.gate._eagleReviewView.approve);
  h.apiListeners.executed({ detail: { node: "1", prompt_id: "save", output: { eagle_review: [{ state: "approved" }] } } });
  h.apiListeners.execution_success({ detail: { prompt_id: "save" } });
  await Promise.resolve();
  assert.equal(h.calls.length, 2, "the optional switch starts one new cycle after successful downstream completion");
  assert.deepEqual(Array.from(h.calls[1].args[2]), ["3"]);
  assert.equal(h.gate._eagleReviewView.approve.disabled, true);
  h.apiListeners.execution_success({ detail: { prompt_id: "save" } });
  assert.equal(h.calls.length, 2);
}

{
  const h = await createGate("disabled", false);
  h.gate.outputs[0].links = [];
  h.gate.widgets[1].value = true;
  h.apiListeners.executed({ detail: { node: "1", prompt_id: "preview-only", output: { eagle_review: [{ state: "bypass" }] } } });
  h.apiListeners.execution_success({ detail: { prompt_id: "preview-only" } });
  assert.equal(h.calls.length, 0, "a preview-only run must not start another round without a downstream output");
}

{
  const { gate } = await createGate("disabled", false);
  const upstream = { outputs: [{ type: "STRING" }] };
  const link = { origin_id: 8, origin_slot: 0, type: "IMAGE" };
  gate.graph = { getNodeById: () => upstream };
  gate.inputs = [{ name: "value", type: "IMAGE", label: "自定义输入", link: 15 }];
  gate.getInputLink = () => gate.inputs[0].link == null ? null : link;
  gate.outputs = [{ name: "结果", type: "IMAGE" }];
  gate.onConfigure();
  assert.equal(gate.inputs[0].type, "*", "serialized input must never pin the accepted type");
  assert.equal(gate.inputs[0].label, "自定义输入");
  assert.equal(gate.inputs[0].localized_name, "预览输入");
  assert.equal(gate.outputs[0].localized_name, "确认结果");
  assert.equal(gate.outputs[0].type, "STRING", "live output takes precedence over stale workflow data");
  function anyOption() {
    const options = [{ content: "已有选项" }];
    gate.getExtraMenuOptions(null, options);
    assert.equal(options.length, 2);
    return options.find(item => item?.content?.includes("输出始终使用 ANY"));
  }
  gate.outputs[0].label = "自定义输出";
  gate.properties = { other: true };
  const widgetCount = gate.widgets.length;
  gate.onExecuted({ eagle_review: [{ state: "pending", token: "keep" }] });
  anyOption().callback();
  assert.equal(gate._eagleReviewToken, "keep", "a display-mode change cannot discard the pending candidate");
  assert.equal(gate.outputs[0].type, "*");
  assert.equal(gate.properties.eagleReviewAlwaysAny, true);
  upstream.outputs[0].type = "AUDIO";
  gate.onConnectionsChange(1, 0, true, link);
  assert.equal(gate.outputs[0].type, "*");
  gate.outputs[0].type = "IMAGE";
  gate.onConfigure();
  assert.equal(gate.outputs[0].type, "*", "persisted ANY overrides stale output data");
  anyOption().callback();
  assert.equal(gate.outputs[0].type, "AUDIO", "disabling ANY restores the present source immediately");
  assert.equal(gate.properties.eagleReviewAlwaysAny, false);
  assert.equal(gate.properties.other, true);
  assert.equal(gate.outputs[0].label, "自定义输出");
  assert.equal(gate.widgets.length, widgetCount);
  for (const type of ["IMAGE", "AUDIO", "LATENT", "MASK", "IMAGE,VIDEO", "CUSTOM_TYPE", "*"]) {
    upstream.outputs[0].type = type;
    gate.onConnectionsChange(1, 0, true, link);
    assert.equal(gate.outputs[0].type, type);
    assert.equal(gate.inputs[0].type, "*");
  }
  gate.onExecuted({ eagle_review: [{ state: "pending", token: "stale" }] });
  assert.equal(gate._eagleReviewToken, "stale");
  gate.inputs[0].link = null;
  gate.onConnectionsChange(1, 0, false, link);
  assert.equal(gate.outputs[0].type, "*");
  assert.equal(gate._eagleReviewToken, "");
  assert.equal(gate.inputs[0].name, "value");
  assert.deepEqual(gate.outputs.map(output => output.name), ["结果"]);
}

console.log("Review gate ports, single execution and auto-queue interaction: PASS");

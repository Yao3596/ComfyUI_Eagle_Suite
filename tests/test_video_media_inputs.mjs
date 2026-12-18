import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync(new URL("../web/js/video_saver.js", import.meta.url), "utf8");
let extension;
globalThis.videoMediaFixture = { registerExtension(value) { extension = value; } };
const script = source.replace('import { app } from "../../../scripts/app.js";', "const app = globalThis.videoMediaFixture;");
await import(`data:text/javascript;base64,${Buffer.from(script).toString("base64")}`);
delete globalThis.videoMediaFixture;

const mediaSlots = [
  ["EagleImagesToVideo", "images", "IMAGE,VIDEO", "input_video", "VIDEO"],
  ["EagleVideoConverter", "video", "VIDEO,IMAGE", "images", "IMAGE"],
  ["EagleBatchVideoLoader", "video", "VIDEO,IMAGE", "images", "IMAGE"],
  ["EagleAdvancedVideoSaver", "images", "IMAGE,VIDEO", "video", "VIDEO"],
  ["EagleVideoGifPreviewNode", "video", "VIDEO,IMAGE", "images", "IMAGE"],
];

function widget(name, value, type = "combo") {
  return { name, value, type, options: { min: 0 }, computeSize: () => [210, 24] };
}

async function createVideoNode(name, inputs, widgets = []) {
  class VideoNode {
    constructor() {
      this.inputs = inputs;
      this.widgets = widgets;
    }
    removeInput(index) { this.inputs.splice(index, 1); }
    setDirtyCanvas() {}
  }
  await extension.beforeRegisterNodeDef(VideoNode, { name });
  const node = new VideoNode();
  node.onNodeCreated?.();
  return node;
}

function selectWidget(node, name, value) {
  const widget = node.widgets.find((entry) => entry.name === name);
  widget.value = value;
  widget.callback?.(value);
}

for (const [type, primary, union, alias, aliasType] of mediaSlots) {
  test(`${type} has one new optional media socket with a stable name`, async () => {
    const node = await createVideoNode(type, [
      { name: primary, type: union, link: null },
      { name: alias, type: aliasType, link: null },
      { name: "audio", type: "AUDIO", link: null },
    ]);
    assert.deepEqual(node.inputs.map(({ name, type }) => [name, type]), [[primary, union], ["audio", "AUDIO"]]);
  });

  test(`${type} remaps an old alias link and preserves every connected downstream slot`, () => {
    const node = { id: 12, type, widgets_values: [1, "value"], inputs: [
      { name: alias, type: aliasType, link: 24 },
      { name: "audio", type: "AUDIO", link: 25 },
      { name: primary, type: union.split(",")[0], link: null },
      { name: "fps", type: "FLOAT", link: 26 },
    ] };
    const workflow = { nodes: [node], links: [
      [24, 2, 0, 12, 0, aliasType],
      [25, 3, 0, 12, 1, "AUDIO"],
      [26, 4, 0, 12, 3, "FLOAT"],
      [27, 12, 0, 13, 2, "VIDEO"],
    ] };
    extension.beforeConfigureGraph(workflow);
    assert.deepEqual(node.widgets_values, [1, "value"]);
    assert.deepEqual(node.inputs, [
      { name: "audio", type: "AUDIO", link: 25 },
      { name: primary, type: union, link: 24 },
      { name: "fps", type: "FLOAT", link: 26 },
    ]);
    assert.deepEqual(workflow.links.map((link) => link[4]), [1, 0, 2, 2]);
    const once = structuredClone(workflow);
    extension.beforeConfigureGraph(workflow);
    assert.deepEqual(workflow, once);
  });

  test(`${type} preserves both linked legacy sockets in an object-link subgraph`, async () => {
    const primaryType = union.split(",")[0];
    const node = { id: 12, type, inputs: [
      { name: primary, type: primaryType, link: 1 },
      { name: alias, type: aliasType, link: 2 },
    ] };
    const links = [
      { id: 1, origin_id: 1, origin_slot: 0, target_id: 12, target_slot: 0, type: primaryType },
      { id: 2, origin_id: 2, origin_slot: 0, target_id: 12, target_slot: 1, type: aliasType },
    ];
    const originalLinks = structuredClone(links);
    extension.beforeConfigureGraph({ definitions: { subgraphs: [{ nodes: [node], links }] } });
    const runtime = await createVideoNode(type, node.inputs);
    assert.deepEqual(runtime.inputs.map(({ name, link }) => [name, link]), [[primary, 1], [alias, 2]]);
    assert.equal(runtime.inputs[0].type, union);
    assert.deepEqual(links, originalLinks);
  });
}

test("shows only active resize and quality controls without changing their values or order", async () => {
  const controls = [widget("size_mode", "original"), widget("resolution", "custom"),
    widget("custom_width", 1536, "number"), widget("custom_height", 1024, "number"),
    widget("quality", "high"), widget("crf", 21, "number")];
  const [size, resolution, width, height, quality, crf] = controls;
  const node = await createVideoNode("EagleImagesToVideo", [], controls);
  assert.ok(resolution.hidden && width.hidden && height.hidden && crf.hidden);
  selectWidget(node, size.name, "fit-max");
  assert.ok(!resolution.hidden && !width.hidden && !height.hidden);
  selectWidget(node, resolution.name, "1080p (1920x1080)");
  assert.ok(!resolution.hidden && width.hidden && height.hidden);
  selectWidget(node, quality.name, "custom");
  assert.equal(crf.hidden, false);
  assert.equal(crf.type, "number");
  assert.equal(crf.value, 21);
  assert.equal(width.value, 1536);
  assert.equal(height.value, 1024);
  assert.deepEqual(node.widgets, controls);
});

test("keeps a native linked widget intact and exposes settings for upstream resize controls", async () => {
  const size = widget("size_mode", "original", "converted-widget");
  const resolution = widget("resolution", "custom", "converted-widget");
  const width = widget("custom_width", 1536, "number");
  const height = widget("custom_height", 1024, "number");
  await createVideoNode("EagleVideoConverter", [
    { name: "size_mode", type: "COMBO", link: 1, widget: { name: "size_mode" } },
    { name: "resolution", type: "COMBO", link: 2, widget: { name: "resolution" } },
  ], [size, resolution, width, height]);
  assert.equal(resolution.type, "converted-widget");
  assert.ok(!width.hidden && !height.hidden);
});

test("only shows the interpolation factor when enabled and keeps audio settings accessible", async () => {
  const interpolate = widget("enable_interpolation", false, "toggle");
  const factor = widget("interpolation_multiplier", 3, "number");
  const codec = widget("audio_codec", "aac");
  const node = await createVideoNode("EagleAdvancedVideoSaver", [], [interpolate, factor, codec]);
  assert.equal(factor.hidden, true);
  selectWidget(node, interpolate.name, true);
  assert.equal(factor.hidden, false);
  assert.equal(factor.type, "number");
  assert.equal(factor.value, 3);
  assert.ok(!codec.hidden);
});

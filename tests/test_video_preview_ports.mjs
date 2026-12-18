import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const PREVIEW = "EagleVideoGifPreviewNode";
const source = fs.readFileSync(new URL("../web/js/video_saver.js", import.meta.url), "utf8");
let extension;
globalThis.testVideoSaverApp = { registerExtension(value) { extension = value; } };
const script = source.replace('import { app } from "../../../scripts/app.js";', "const app = globalThis.testVideoSaverApp;");
await import(`data:text/javascript;base64,${Buffer.from(script).toString("base64")}`);
delete globalThis.testVideoSaverApp;

function migrate(workflow) {
  assert.equal(typeof extension.beforeConfigureGraph, "function", "The preview migration is missing");
  extension.beforeConfigureGraph(workflow);
}

test("frontend keeps the server's native union definition intact", async () => {
  const definition = { name: PREVIEW, input: { optional: {
    video: ["VIDEO,IMAGE", { tooltip: "video or image" }],
  } } };
  const original = structuredClone(definition);
  await extension.beforeRegisterNodeDef(class Preview {}, definition);
  assert.deepEqual(definition, original);
});

test("moves a legacy images connection and subsequent widget link to their new slots", () => {
  const node = { id: 99, type: PREVIEW, inputs: [
    { name: "video", type: "IMAGE", link: null },
    { name: "images", type: "IMAGE", link: 42 },
    { name: "fps", type: "FLOAT", link: 43 },
  ], outputs: [{ name: "video", type: "VIDEO", links: [44] }, { name: "images", type: "IMAGE", links: [45] }] };
  const workflow = { nodes: [node], links: [
    [42, 11, 0, 99, 1, "IMAGE"], [43, 12, 1, 99, 2, "FLOAT"], [44, 99, 0, 20, 3, "VIDEO"], [45, 99, 1, 21, 7, "IMAGE"],
  ] };

  migrate(workflow);
  assert.deepEqual(node.inputs, [
    { name: "video", type: "VIDEO,IMAGE", link: 42 },
    { name: "fps", type: "FLOAT", link: 43 },
  ]);
  assert.deepEqual(workflow.links, [
    [42, 11, 0, 99, 0, "IMAGE"], [43, 12, 1, 99, 1, "FLOAT"], [44, 99, 0, 20, 3, "VIDEO"], [45, 99, 1, 21, 7, "IMAGE"],
  ]);
  const once = structuredClone(workflow);
  migrate(workflow);
  assert.deepEqual(workflow, once);
});

test("preserves both links and outlet indexes in a legacy dual-input workflow", () => {
  const node = { id: 99, type: PREVIEW, inputs: [
    { name: "video", type: "VIDEO", link: 7 },
    { name: "images", type: "IMAGE", link: 8 },
  ] };
  const links = [
    { id: 7, origin_id: 2, origin_slot: 0, target_id: 99, target_slot: 0, type: "VIDEO" },
    { id: 8, origin_id: 1, origin_slot: 0, target_id: 99, target_slot: 1, type: "IMAGE" },
  ];
  const original = structuredClone(links);
  migrate({ nodes: [node], links });
  assert.deepEqual(node.inputs.map(({ name, link }) => [name, link]), [["video", 7], ["images", 8]]);
  assert.equal(node.inputs[0].type, "VIDEO,IMAGE");
  assert.deepEqual(links, original);
});

test("migrates object-style links in a nested workflow definition and leaves other nodes alone", () => {
  const node = { id: 3, type: PREVIEW, inputs: [
    { name: "video", type: "VIDEO", link: null },
    { name: "images", type: "IMAGE", link: 9 },
  ] };
  const link = { id: 9, origin_id: 2, origin_slot: 0, target_id: 3, target_slot: 1, type: "IMAGE" };
  const unrelated = { id: 3, type: "OtherNode", inputs: [{ name: "images", link: 10 }] };
  migrate({ nodes: [unrelated], definitions: { subgraphs: [{ nodes: [node], links: [link] }] } });
  assert.equal(link.target_slot, 0);
  assert.deepEqual(node.inputs.map(({ name, link }) => [name, link]), [["video", 9]]);
  assert.deepEqual(unrelated.inputs, [{ name: "images", link: 10 }]);
});

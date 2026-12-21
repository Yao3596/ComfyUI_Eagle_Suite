import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
const source = read("../web/js/packaging_channels.js").replace(/^import .*;\r?$/gm, "");
const example = JSON.parse(read("../example_workflows/eagle_packaging_background.json"))
  .nodes.find(n => n.type === "EaglePackagingChannels");

// Exercise the registered ComfyUI hooks, including frontends that update the
// output schema *after* applying the saved node dimensions.
function setup(slotHeight = 20) {
  const window = Object.assign(new EventTarget(), {LiteGraph:{NODE_SLOT_HEIGHT:slotHeight}});
  let extension;
  vm.runInNewContext(source, {
    window, queueMicrotask, app:{registerExtension(ext) { extension = ext; }},
  });
  class Node {
    type = example.type;
    outputs = structuredClone(example.outputs);
    size = [240, 120];
    pos = [140, 77];
    setSize(size) {
      this.size = [...size];
      this.onResize(this.size);
    }
    getConnectionPos(input, index, out = []) {
      out[0] = this.pos[0] + (input ? 10 : this.size[0] - 10);
      out[1] = this.pos[1] + (index + 0.5) * slotHeight;
      return out;
    }
  }
  extension.beforeRegisterNodeDef(Node, {name:example.type});
  const node = new Node();
  node.onNodeCreated();
  return {node, extension};
}

function paint(node) {
  const labels = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, roundRect() {}, fill() {}, fillRect() {},
    measureText(text) { return {width: 10 * text.length}; },
    fillText(text, x, y) { labels.push({text,x,y}); },
  };
  node.onDrawForeground(ctx, {});
  return labels;
}

for (const count of [26, 30]) test(`an old ${count}-port node fits all 31 rows after a late schema update, before execution`, async () => {
  const {node, extension} = setup();
  const extra = node.outputs.splice(count);
  assert.equal(extra.length, 31 - count);
  assert.equal(extra.at(-1).name, "色幕图");
  node.outputs[9].links = [408];
  node.size = [240, count * 20 + 10];
  node.onConfigure();
  extension.loadedGraphNode(node);
  node.outputs.push(...extra);
  paint(node);
  await Promise.resolve();
  assert.ok(node.size[1] >= 31 * 20 + 10);
  assert.deepEqual(node.outputs[9].links, [408]);
});

test("loading or dragging cannot shrink a node below its ports, even with tall rows", () => {
  const {node} = setup(26);
  node.size = [248, 510];
  node.onConfigure();
  assert.ok(node.size[1] >= 31 * 26 + 10);
  node.setSize([180, 350]);
  assert.ok(node.size[1] >= 31 * 26 + 10);
  node.setSize([350, 980]);
  node.onConfigure();
  assert.deepEqual(node.size, [350, 980], "keep the user's larger dimensions");
});

test("left values follow their sockets, skipping the ID row without removing its links", async () => {
  const {node} = setup(24);
  node.outputs[9].links = [87, 95];
  const before = structuredClone(node.outputs);
  node.onConfigure();
  await Promise.resolve();
  const values = {
    7:true, 9:"a".repeat(32), 11:1536, 12:1024, 13:2, 14:90, 15:50, 16:140,
    17:56.456, 18:-15, 19:0, 20:1.39, 21:634.29, 22:739.346, 29:false,
  };
  node.onExecuted({pack_values:[JSON.stringify(values)]});
  const labels = paint(node);
  for (const [index, value] of Object.entries(values)) {
    const [right, center] = node.getConnectionPos(false, Number(index));
    const row = labels.filter(label => Math.abs(label.y - (center - node.pos[1])) < 12);
    if (index === "9") {
      assert.equal(row.length, 0, "no full or shortened ID in the readout");
      continue;
    }
    assert.equal(row.length, 1, node.outputs[index].name);
    assert.ok(row[0].x >= 0 && row[0].x < right - node.pos[0]);
    if (typeof value === "number") assert.equal(Number(row[0].text), value, node.outputs[index].name);
  }
  assert.deepEqual(node.outputs, before);
});

test("only default channel titles are shortened", () => {
  const {node, extension} = setup();
  for (const title of ["包装通道", "包装通道 / 同机位素材与参数", "🦅 包装通道 / 同机位素材与参数"]) {
    node.title = title;
    node.onConfigure();
    assert.equal(node.title, "🦅 包装通道");
  }
  node.title = "包装通道 / 旗舰款";
  extension.loadedGraphNode(node);
  assert.equal(node.title, "包装通道 / 旗舰款");
});

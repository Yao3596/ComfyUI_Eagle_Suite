import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync(new URL("../web/js/video_saver.js", import.meta.url), "utf8");
let extension;
globalThis.videoMappingFixture = { registerExtension(value) { extension = value; } };
const script = source.replace('import { app } from "../../../scripts/app.js";', "const app = globalThis.videoMappingFixture;");
await import(`data:text/javascript;base64,${Buffer.from(script).toString("base64")}`);
delete globalThis.videoMappingFixture;

const STAR = "0 ☆☆☆☆☆";
const HEADINGS = ["── 核心保存 ──", "── 输出格式 ──", "── 尺寸控制 ──", "── Eagle元数据 ──"];
const cases = [
  {
    type: "EagleImagesToVideo",
    names: "eagle_folder local_save_path filename_prefix format fps quality size_mode resolution frame_skip frame_limit crf custom_width custom_height tags annotation star".split(" "),
    defaults: ["", "", "video", "h264-mp4", 24, "high", "original", "1080p (1920x1080)", 0, 0, 20, 1920, 1080, "", "", STAR],
    separatorIndexes: [0, 5, 10, 19],
  },
  {
    type: "EagleVideoConverter",
    names: "eagle_folder local_save_path filename_prefix format quality size_mode resolution fps frame_limit speed target_fps custom_width custom_height tags annotation star".split(" "),
    defaults: ["", "", "converted", "h264-mp4", "medium", "original", "1080p (1920x1080)", 24, 0, 1, 0, 1920, 1080, "", "", STAR],
    separatorIndexes: [0, 5, 9, 19],
  },
];

const namedValues = (names, values) => Object.fromEntries(names.map((name, index) => [name, values[index]]));
const includeMetadata = (values, tags, annotation) => [...values.slice(0, 13), tags, annotation, values[15]];

function oldLayout(values, separatorIndexes) {
  const result = [...values];
  separatorIndexes.forEach((index, heading) => result.splice(index, 0, HEADINGS[heading]));
  return result;
}

async function restoreNode({ type, names, defaults }, info) {
  class ClassicNode {
    constructor() {
      this.widgets = names.map((name, index) => ({ name, value: defaults[index], type: "text" }));
      this.inputs = [];
    }
    configure(config) {
      // LiteGraph restores the positional sequence before calling onConfigure.
      this.consumedPositional = structuredClone(config.widgets_values);
      for (const [index, widget] of this.widgets.entries()) {
        if (index < config.widgets_values.length) widget.value = config.widgets_values[index];
      }
      this.onConfigure?.(config);
      return this;
    }
    setDirtyCanvas() {}
  }
  await extension.beforeRegisterNodeDef(ClassicNode, { name: type });
  return new ClassicNode().configure(info);
}

for (const fixture of cases) {
  const { type, names, defaults, separatorIndexes } = fixture;
  const damaged = includeMetadata(defaults, defaults[10], defaults[11]);

  test(`${type} strips the historical positional separators before native configure`, async () => {
    const expected = includeMetadata(defaults, "user tags", "original annotation");
    const info = { type, widgets_values: oldLayout(expected, separatorIndexes) };
    const node = await restoreNode(fixture, info);
    assert.deepEqual(node.consumedPositional, expected);
    assert.deepEqual(node.widgets.map(widget => widget.value), expected);
  });

  test(`${type} repairs the confirmed re-saved JSON-number pair without changing other settings`, () => {
    const info = { type, inputs: [], widgets_values: [...damaged], widgets_values_named: namedValues(names, damaged) };
    const workspace = { definitions: { subgraphs: [{ nodes: [info] }] } };
    extension.beforeConfigureGraph(workspace);
    assert.deepEqual(info.widgets_values, defaults);
    assert.deepEqual(info.widgets_values_named, namedValues(names, defaults));
    const once = structuredClone(workspace);
    extension.beforeConfigureGraph(workspace);
    assert.deepEqual(workspace, once);
  });

  test(`${type} keeps valid textual copies of metadata if one saved representation is damaged`, () => {
    const expected = includeMetadata(defaults, String(defaults[10]), String(defaults[11]));
    for (const [positional, named] of [[damaged, expected], [expected, damaged]]) {
      const info = { type, inputs: [], widgets_values: [...positional], widgets_values_named: namedValues(names, named) };
      extension.beforeConfigureGraph({ nodes: [info] });
      assert.deepEqual(info.widgets_values, expected);
      assert.deepEqual(info.widgets_values_named, namedValues(names, expected));
    }
  });

  test(`${type} does not erase numeric-looking strings or partial/uncertain signatures`, () => {
    const invalidWidth = [...damaged];
    invalidWidth[11] = invalidWidth[14] = -1;
    for (const values of [
      includeMetadata(defaults, String(defaults[10]), String(defaults[11])),
      includeMetadata(defaults, defaults[10], String(defaults[11])),
      includeMetadata(defaults, defaults[10] + 1, defaults[11]),
      invalidWidth,
    ]) {
      const info = { type, inputs: [], widgets_values: [...values], widgets_values_named: namedValues(names, values) };
      const before = structuredClone(info);
      extension.beforeConfigureGraph({ nodes: [info] });
      assert.deepEqual(info, before);
    }
  });
}

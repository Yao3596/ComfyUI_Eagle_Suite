import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../web/js/unified_media_browser.js", import.meta.url), "utf8");
const context = {
  app: { registerExtension() {} }, setTimeout() {},
  console: { log() {}, warn() {}, error() {} },
};
vm.runInNewContext(source.replace(/^import .*;\r?\n/gm, "") +
  "\nglobalThis.Media = UnifiedMediaBrowser;", context);
const values = new Map();
const grid = { style: { setProperty(name, value) { values.set(name, value); } } };
const input = {}, output = {}, reset = {};
const elements = { '[data-container="grid"]': grid, '[data-input="preview-scale"]': input,
  '[data-display="preview-scale"]': output, '[data-action="reset-preview-scale"]': reset };
let changes = 0;
const node = { properties: { eagle_media_preview_scale: 130, unrelated: "kept" },
  widgets: [{ name: "directory", value: "" }], graph: { change() { changes++; } }, setDirtyCanvas() {} };
const browser = new context.Media({ querySelector: selector => elements[selector] }, node);
browser.restoreStateFromNode();
assert.equal(browser._previewScale, 130, "restore per-node saved density");
for (const value of [140, 150, 160, 180]) browser.setPreviewScale(value);
assert.equal(changes, 0, "dragging layout controls must not repeatedly notify workflow auto-queue");
assert.equal(values.get("--umb-card-scale"), "1.8");
assert.equal(output.textContent, "180%");
browser.setPreviewScale(180, true);
assert.equal(changes, 1, "commit one workflow change after dragging");
browser.setPreviewScale(100, true);
assert.equal(reset.disabled, true);
assert.equal(node.properties.eagle_media_preview_scale, 100);
assert.equal(node.properties.unrelated, "kept");
browser.setPreviewScale(Infinity);
assert.equal(node.properties.eagle_media_preview_scale, 100);
console.log("Media density restoration and commit-only workflow notifications: PASS");

import assert from "node:assert/strict";
import fs from "node:fs";

const code = fs.readFileSync(new URL("../web/js/review_image_editor.js", import.meta.url), "utf8");
const { readReviewEditorSettings: read } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
const defaults = read("");
assert.equal(defaults.enabled, false);
assert.equal(defaults.upscale.enabled, false);
assert.equal(defaults.exposure, 0);
assert.equal(defaults.contrast, 1);
assert.equal(defaults.levels.gamma, 1);
assert.deepEqual(defaults.curves.master, [[0, 0], [1, 1]]);
assert.deepEqual(read("{invalid"), defaults);
assert.deepEqual(read("null"), defaults);
assert.deepEqual(read(false), defaults);

const configured = read({enabled:false, exposure:2, saturation:0,
  levels:{black:.1,white:.9,gamma:1.5,output_black:.2,output_white:.8},
  curves:{red:[[0,.1],[.4,.3],[1,.9]]},
  upscale:{enabled:true,source:"external",model:"models\\test.safetensors",factor:3.5,width:1200,mode:"width",multiple:16}});
assert.equal(configured.enabled, false, "stored grading parameters must not turn the effect on");
assert.equal(configured.exposure, 2);
assert.equal(configured.saturation, 0);
assert.equal(configured.upscale.enabled, true, "upscaling is independent of grading");
assert.equal(configured.upscale.model, "models/test.safetensors");
assert.deepEqual(read(JSON.stringify(configured)), configured);
assert.deepEqual(read({curves:{red:[[0,0],[.4,.2],[.4,.8],[1,1]]}}).curves.red, [[0,0],[1,1]]);
assert.deepEqual(read({levels:{black:.8,white:.2}}).levels, defaults.levels);
for (const model of ["../../bad.pth", "C:/bad.pth", "/bad.pth", "\\\\server\\bad.pth"]) {
  assert.equal(read({upscale:{model}}).upscale.model, "");
}
console.log("Image editor canonical defaults, stored disabled settings, curves and model paths passed");

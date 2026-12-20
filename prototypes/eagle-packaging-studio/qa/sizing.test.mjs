import test from 'node:test';
import assert from 'node:assert/strict';
import {outputPlan, outputPixels} from '../sizing.js';

test('custom sizes stay exact until alignment is requested', () => {
  assert.deepEqual(outputPixels(outputPlan(1301,899)),{width:1301,height:899});
  assert.deepEqual(outputPixels(outputPlan(1301,899,{multiple:16})),{width:1296,height:896});
});

test('area mode aligns both dimensions with the original aspect ratio', () => {
  const settings={mode:'area',mp:.79,multiple:32};
  assert.deepEqual(outputPixels(outputPlan(1024,768,settings)),{width:1024,height:768});
  assert.deepEqual(outputPixels(outputPlan(1536,1024,settings)),{width:1088,height:736});
});

test('long-edge limit keeps smaller inputs and never rounds past the limit', () => {
  const settings={mode:'edge',edge:1000,multiple:32};
  assert.deepEqual(outputPixels(outputPlan(640,480,settings)),{width:640,height:480});
  assert.deepEqual(outputPixels(outputPlan(1200,1600,settings)),{width:736,height:992});
});

test('oversized and impossible aligned outputs are rejected before rendering', () => {
  assert.throws(()=>outputPixels(outputPlan(8192,8192)));
  assert.throws(()=>outputPixels(outputPlan(1024,768,{mode:'edge',edge:125,multiple:128})));
});

import test from "node:test";
import assert from "node:assert/strict";
import {validMotion, recordFrame, applyFrame, retime} from "../motion.js";

function scene() {
  const state = {
    motion:validMotion({frames:11}),
    cam:{yaw:170, pitch:20, x:0, y:48, z:4, zoom:100, focal:52},
    objects:[{id:"a", x:0,y:5,z:0,rx:10,ry:-170,rz:0,open:0}],
  };
  recordFrame(state);
  Object.assign(state.cam,{yaw:-170,pitch:10,focal:68});
  Object.assign(state.objects[0],{x:200,y:10,z:-60,rx:30,ry:170,rz:14,open:100});
  state.motion.frame = 11;
  recordFrame(state);
  return state;
}
test("scrubbing uses adjacent samples, shortest angles and independent transforms", () => {
  const s = scene();
  applyFrame(s,6);
  assert.deepEqual(s.cam,{yaw:-180, pitch:15, x:0, y:48, z:4, zoom:100, focal:60});
  assert.deepEqual(s.objects[0],{id:"a",x:100,y:7.5,z:-30,rx:20,ry:-180,rz:7,open:50});
  s.motion.ease = true;
  applyFrame(s,3);
  assert.ok(Math.abs(s.objects[0].x - 20.8)<1e-8);
  applyFrame(s,11);
  assert.equal(s.cam.yaw,-170);
  s.objects[0].open=24;
  recordFrame(s);
  assert.equal(s.motion.keys.length,2);
  assert.equal(s.motion.keys[1].objects.a.open,24);
});
test("orbit loops without duplicating the initial frame, recording removes the offset",()=>{
  const s = scene();
  s.motion.keys.pop();
  s.motion.orbit = true;
  s.motion.frames = 4;
  const yaw = [1,2,3,4].map(i=>{applyFrame(s,i);return s.cam.yaw});
  assert.deepEqual(yaw,[170,-100,-10,80]);
  recordFrame(s);
  applyFrame(s,4);
  assert.equal(s.cam.yaw,80);
  assert.equal(s.motion.keys[1].cam.yaw,170);
});
test("retiming preserves colliding keyframes and current key under compression",()=>{
  const s = scene();
  applyFrame(s,2);
  recordFrame(s);
  retime(s.motion,2);
  assert.deepEqual(s.motion.keys.map(k=>k.frame),[1,2,3]);
  assert.equal(s.motion.frames,3);
  assert.equal(s.motion.frame,2);
  retime(s.motion,101);
  assert.deepEqual(s.motion.keys.map(k=>k.frame),[1,51,101]);
  assert.equal(s.motion.frame,51);
});
test("loading normalizes settings, rebinds IDs and discards unknown tracks",()=>{
  const s = scene();
  const loaded = validMotion({...s.motion,fps:900,channel:"<img>",frame:-4,
    keys:[null,{},...s.motion.keys,s.motion.keys[0]]},s.objects,[{id:"fresh"}]);
  assert.equal(loaded.keys.length,2);
  assert.equal(loaded.fps,60);
  assert.equal(loaded.frame,1);
  assert.equal(loaded.channel,"stage");
  assert.deepEqual(Object.keys(loaded.keys[0].objects),["fresh"]);
  const restored = {...s, objects:[{id:"fresh"}], motion:loaded};
  applyFrame(restored,6);
  assert.equal(restored.objects[0].open,50);
  assert.deepEqual(validMotion(null),validMotion());
});
test("an object added after the first key uses its own adjacent keys",()=>{
  const s = scene();
  applyFrame(s,4);
  s.objects.push({id:"b",x:70,y:0,z:5,ry:18,open:0});
  recordFrame(s);
  applyFrame(s,8);
  s.objects[1].x=90;
  recordFrame(s);
  const xs=[1,6,11].map(i=>{applyFrame(s,i);return s.objects[1].x});
  assert.deepEqual(xs,[70,80,90]);
});

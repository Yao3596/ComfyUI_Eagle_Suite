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

test("multiple turns, reverse playback and precise partial turns share the recorded yaw",()=>{
  const s = scene(), m = s.motion;
  m.keys.pop();
  Object.assign(m,{orbit:true, turns:2, direction:-1, frames:8});
  const yaw = Array.from({length:8}, (_,i)=>{ applyFrame(s,i+1); return s.cam.yaw; });
  assert.deepEqual(yaw,[170,80,-10,-100,170,80,-10,-100]);
  recordFrame(s);
  assert.equal(m.keys[1].cam.yaw,170);
  m.turns = .5;
  applyFrame(s,8);
  assert.equal(s.cam.yaw,-10);
  m.turns = 1.25;
  m.direction = 1;
  applyFrame(s,8);
  assert.equal(s.cam.yaw,-100);
  recordFrame(s);
  assert.equal(m.keys[1].cam.yaw,170);
  const loaded = validMotion(JSON.parse(JSON.stringify(m)),s.objects,s.objects);
  assert.equal(loaded.turns,1.25);
  assert.equal(loaded.direction,1);
});

function litScene() {
  const s = scene();
  s.motion = validMotion({frames:11});
  Object.assign(s.cam,{distance:500,focus:450,aperture:2,dof:false});
  Object.assign(s.objects[0],{shape:"box",w:10,h:20,d:30,visible:true,paper:"#000000",ink:"#ff0000",
    accent:"#ff0000",finish:"哑光",craft:"gold",cover:"brand",power:10,
    vertices:[[1,2,3]],image:"large",craftMask:"large",source:"large",cloth:{frames:[1,2]}});
  s.light={az:170,el:20,key:80,fill:20,rim:60,ambient:0,tint:"#000000",background:"#0000ff",
    x:5,y:30,z:40,shadows:true,extras:[
      {id:"lamp1",name:"区域灯",type:"area",x:0,y:0,z:0,tx:0,ty:0,tz:0,power:0,
        color:"#000000",angle:30,width:50,height:100,enabled:true},
      {id:"lamp2",power:20,enabled:false}
    ]};
  recordFrame(s);
  s.motion.frame = 11;
  Object.assign(s.cam,{distance:900,focus:850,aperture:8,dof:true});
  Object.assign(s.objects[0],{w:20,h:40,d:60,visible:false,paper:"#ffffff",ink:"#00ff00",
    accent:"#0000ff",finish:"亮膜",craft:"uv",cover:"full",power:90});
  Object.assign(s.light,{az:-170,el:60,key:120,fill:60,rim:120,ambient:80,tint:"#ffffff",
    background:"#00ff00",x:15,y:80,z:60,shadows:false});
  Object.assign(s.light.extras[0],{name:"聚光灯",type:"spot",x:100,y:120,z:-80,tx:200,ty:40,tz:-20,
    power:140,color:"#ffffff",angle:60,width:150,height:300,enabled:false});
  s.light.extras.reverse();
  s.light.extras[0].power = 30;
  recordFrame(s);
  return s;
}

test("K frames interpolate optics, colors, dimensions and stable-ID lights, without copying mesh data",()=>{
  const s = litScene(), [o] = s.objects;
  const {vertices,cloth} = o;
  const data = JSON.stringify(s.motion);
  assert.doesNotMatch(data,/vertices|cloth|craftMask|large|source/);
  applyFrame(s,6);
  assert.deepEqual([s.cam.distance,s.cam.focus,s.cam.aperture,s.cam.dof],[700,650,5,false]);
  assert.deepEqual([o.w,o.h,o.d,o.visible,o.paper,o.ink,o.accent],[15,30,45,true,"#808080","#808000","#800080"]);
  assert.deepEqual([o.finish,o.craft,o.cover,o.power],["哑光","gold","brand",50]);
  const l = s.light;
  assert.deepEqual([l.az,l.el,l.key,l.fill,l.rim,l.ambient,l.tint,l.background],[-180,40,100,40,90,40,"#808080","#008080"]);
  assert.deepEqual([l.x,l.y,l.z,l.shadows],[10,55,50,true]);
  assert.equal(l.extras[0].power,25);
  assert.deepEqual(l.extras[1],{id:"lamp1",name:"区域灯",type:"area",x:50,y:60,z:-40,tx:100,ty:20,tz:-10,
    power:70,color:"#808080",angle:45,width:100,height:200,enabled:true});
  applyFrame(s,11);
  assert.deepEqual([o.visible,o.finish,o.craft,o.cover],[false,"亮膜","uv","full"]);
  assert.deepEqual([s.cam.dof,l.shadows,l.extras[1].type,l.extras[1].enabled],[true,false,"spot",false]);
  assert.equal(o.cloth,cloth);
  assert.equal(o.vertices,vertices);
  assert.equal(JSON.stringify(s.motion),data);
});

test("project reload filters unknown lamp IDs, invalid values and foreign fields",()=>{
  const s = litScene(), k = s.motion.keys[0];
  Object.assign(k.cam,{distance:9,focus:Infinity,aperture:100,dof:1});
  Object.assign(k.objects.a,{w:-1,h:10,d:9999,visible:1,craft:"<svg>",cover:[],image:"lost",power:NaN});
  Object.assign(k.light,{key:700,shadows:0,background:"transparent",extras:[{}]});
  Object.assign(k.extras.lamp1,{id:"lamp2",angle:180,width:1,x:3500,color:"#fff",type:"<svg>",name:"<script>"});
  k.extras.other = {power:12};
  const loaded = validMotion({...s.motion,turns:100,direction:"-1",channel:["mask"]},
    s.objects,[{id:"new",shape:"plane"}],[{id:"lamp1"}]);
  const first=loaded.keys[0], o=first.objects.new;
  assert.deepEqual([loaded.turns,loaded.direction,loaded.channel],[20,1,"stage"]);
  assert.deepEqual([first.cam.distance,first.cam.focus,first.cam.aperture,first.cam.dof],[100,undefined,22,undefined]);
  assert.deepEqual([o.w,o.h,o.d],[5,0,1200]);
  for (const field of ["visible","craft","cover","image","power"]) assert.ok(!(field in o));
  assert.equal(first.light.key,200);
  for (const field of ["shadows","background","extras"]) assert.ok(!(field in first.light));
  assert.deepEqual(Object.keys(first.extras),["lamp1"]);
  const lamp = first.extras.lamp1;
  assert.deepEqual([lamp.angle,lamp.width,lamp.x],[89,10,2000]);
  for (const field of ["id","type","name","color"]) assert.ok(!(field in lamp));
});

test("older camera-only keys do not replace newly introduced scene properties",()=>{
  const s=litScene();
  s.motion=validMotion({frames:3,orbit:true,keys:[{frame:1,cam:{yaw:10},objects:{a:{x:10}}}]},s.objects,s.objects);
  const light=structuredClone(s.light);
  applyFrame(s,2);
  assert.equal(s.cam.yaw,130);
  assert.equal(s.cam.focus,850);
  assert.equal(s.objects[0].x,10);
  assert.equal(s.objects[0].h,40);
  assert.deepEqual(s.light,light);
});

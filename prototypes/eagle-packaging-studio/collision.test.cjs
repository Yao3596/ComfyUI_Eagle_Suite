const test = require("node:test");
const assert = require("node:assert/strict");
require("./collision.js");
const { pairs, resolve, floor } = globalThis.EagleCollision;
const box = (id, props = {}) => ({
  id, x: 0, y: 0, z: 0, ry: 0, w: 20, h: 50, d: 10, shape: "box", visible: true, ...props,
});
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + " != " + b);

test("touching sides and stacked surfaces are legal; hidden objects do not collide", () => {
  const a = box("a");
  for (const props of [{ x: 20 }, { y: 50 }, { z: -10 }, { visible: false }]) {
    assert.deepEqual(pairs([a, box("b", props)]), []);
  }
  const [hit] = pairs([a, box("b", { x: -18, y: 49 })]);
  assert.equal(hit.a, "a");
  assert.equal(hit.b, "b");
  close(hit.depth, 2); close(hit.dx, -2); close(hit.dz, 0);
});

test("oblique boxes use the Three.js Y rotation convention", () => {
  const r = Math.SQRT1_2;
  const a = box("a", { ry: 45 });
  const b = box("b", { ry: 45, x: r * 9, z: r * 9 });
  const [hit] = pairs([a, b]);
  close(hit.depth, 1); close(hit.dx, r); close(hit.dz, r);
  const solved = resolve([a, b]);
  close(solved[1].x, 10 * r); close(solved[1].z, 10 * r);
  assert.deepEqual(pairs(solved), []);
  assert.deepEqual(pairs([a, { ...b, x: 8, z: 8 }]), []);
  assert.deepEqual(pairs([box("a"), box("b", { ry: 90, x: 15 })]), []);
});

test("a tilted body rests on its lowest corner and moves by its footprint displacement", () => {
  const flat = box("flat", { rx: 90 });
  const obstacle = box("obstacle", { z: 52 });
  const [hit] = pairs([obstacle, flat]);
  close(hit.depth, 3); close(hit.dz, -3);
  const solved = resolve([obstacle, flat]);
  close(solved[1].y, 5); close(solved[1].z, -3); close(solved[1].x, 0);
  assert.deepEqual(pairs(solved), []);
  assert.deepEqual(resolve(solved), solved);
  const support = box("support", { z: 35, h: 12 });
  close(floor([support,flat], "flat")[1].y, 17);
  close(floor([box("lean", { rz: 45 })], "lean")[0].y, 10 * Math.SQRT1_2);
});

test("YXZ order applies local roll before pitch and yaw, including for supporting objects", () => {
  const tilted = box("base", { rx: 90, ry: 90, rz: 90, y: 5 });
  const above = box("item", { z: 40, y: 80 });
  close(floor([tilted,above], above.id)[1].y, 10);
  assert.equal(pairs([tilted,{ ...above, y: 9 }]).length, 1);
  assert.deepEqual(pairs([tilted,{ ...above, y: 10 }]), []);
  assert.deepEqual(pairs([tilted,{ ...above, z: -10, y: 0 }]), []);
});

test("edited normalized coordinates determine bounds and preserve the original pivot", () => {
  const vertices = [];
  for (const x of [.5,1.5]) for (const y of [-.2,1.2]) for (const z of [0,1]) vertices.push([x,y,z]);
  const item = box("item", { shape:"cube", ry:90, vertices });
  const support = box("support", { x:5, z:-20, h:12 });
  close(floor([support,item], item.id)[1].y, 22);
  const solved = resolve([box("wall", { x:12, z:-20, w:6 }), item]);
  close(solved[1].x, -1); close(solved[1].z, 0); close(solved[1].y, 10);
  assert.deepEqual(pairs(solved), []);
  assert.deepEqual(resolve(solved), solved);
  const sheet = box("sheet", { shape:"plane", h:0, vertices:[[-.5,-3,-.5],[-.5,4,.5],[.5,4,.5]] });
  close(floor([sheet], sheet.id)[0].y, 3);
});

test("round footprints clear diagonal corners and move along the corner normal", () => {
  const a = box("a"), b = box("b", { shape: "bottle", w: 10, d: 10, x: 14, z: 9 });
  assert.deepEqual(pairs([a, b]), []);
  const c = { ...b, x: 13, z: 8 };
  const [hit] = pairs([a, c]);
  close(hit.depth, 5 - Math.hypot(3, 3));
  close(hit.dx, hit.dz);
  const [reverse] = pairs([c, a]);
  close(reverse.dx, -hit.dx); close(reverse.dz, -hit.dz);
  const circle = box("base", { shape: "cylinder", w: 20, d: 20 });
  assert.deepEqual(pairs([circle, { ...c, shape: "sphere", x: 9, z: 12 }]), []);
  close(pairs([circle, { ...c, shape: "sphere", x: 6, z: 8 }])[0].depth, 5);
});

test("floor chooses highest overlapping support below, handles partial clipping, ignores hidden props", () => {
  const objects = [box("platform", { h: 12, w: 60, d: 60, shape: "cylinder" }),
    box("riser", { y: 12, h: 5 }), box("item", { y: 16 }), box("shelf", { y: 80 }),
    box("ghost", { visible: false, h: 40 })];
  const lowered = floor(objects, "item");
  assert.equal(lowered[2].y, 17);
  assert.equal(objects[2].y, 16);
  assert.deepEqual(lowered[0], objects[0]);
  assert.equal(floor([...objects, box("side", { x: 40, y: 60 })], "side").at(-1).y, 0);
});

test("order, custom properties and first visible anchor survive exact coincidences", () => {
  const objects = [
    box("ghost", { visible: false, y: -3 }), box("first", { title: "包装" }),
    box("second", { y: -8, shape: "sphere" }), box("third", { shape: "arch" }),
    box("fourth", { shape: "cylinder" }), box("fifth", { shape: "pouch" }),
  ].map(Object.freeze);
  const result = resolve(objects);
  assert.deepEqual(result[0], objects[0]); assert.deepEqual(result[1], objects[1]);
  assert.equal(result[2].y, 0);
  assert.deepEqual(pairs(result), []);
  assert.deepEqual(resolve(result), result);
  assert.notEqual(result[1], objects[1]);
});

test("mounted tabs occupy their own slots without detaching during resolve or floor", async () => {
  const {standObjects} = await import("./stand-import.js");
  const insert = {shape:"rect", hole:false, legs:1, feet:[{x:3,width:12}], yaw:90,
    slotAngle:90, roundEnds:true, tabRadius:.8, clearance:0, autoDepth:false, tabLength:3};
  const detail = {...insert, slotX:-22, baseYaw:38, baseW:110, baseD:70, baseT:5,
    inserts:[{...insert, id:"insert1", width:50, height:70, thickness:3, slotX:0},
      {...insert, id:"insert2", width:60, height:80, thickness:3, slotX:22, autoDepth:true}]};
  const parts = await standObjects({id:"stand",params:{l:50,h:60,thickness:3,detail}},async()=>"");
  const scene = parts.map((o,i)=>({...o, id:String(i), x:o.x+7, z:o.z-13}));
  const [panel,,other,base] = scene;
  close(panel.plate.tab*panel.h,3);
  close(other.plate.tab*other.h,5);
  for (const order of [scene,scene.slice().reverse()]) {
    assert.deepEqual(pairs(order),[]);
    assert.deepEqual(resolve(order),order);
  }
  close(floor([base,{...panel,y:90}], panel.id)[1].y,2);
  close(floor([base,other], base.id)[0].y,0);
  close(floor([{...base,y:12},{...panel,y:90}],panel.id)[1].y,14);
  for (const edit of [{x:panel.x+1},{ry:panel.ry+5},{rx:1},{y:1},{d:4}]) {
    const moved = {...panel,...edit};
    assert.equal(pairs([moved,base]).length,1);
    assert.deepEqual(pairs(resolve([base,moved])),[]);
  }
  const solid = {...base,plate:{...base.plate,holes:[]}};
  assert.equal(pairs([panel,solid]).length,1);
  close(floor([solid,panel],panel.id)[1].y,5);
  assert.equal(pairs([panel,box("other",{x:panel.x,z:panel.z,h:4})]).length,1);
});

test("all feet must fit matching holes and upright bodies still collide", async () => {
  const {standObjects} = await import("./stand-import.js");
  const parts = await standObjects({id:"stand",params:{l:80,h:55,thickness:3,detail:{legs:2}}},async()=>"");
  const [panel,base] = parts.map((o,i)=>({...o,id:String(i)}));
  assert.deepEqual(pairs([panel,base]),[]);
  const oneHole = {...base,plate:{...base.plate,holes:base.plate.holes.slice(1)}};
  assert.equal(pairs([panel,oneHole]).length,1);
  assert.equal(pairs([panel,{...panel,id:"another"},base]).length,1);
  assert.equal(pairs([{...panel,plate:{...panel.plate,tab:0}},base]).length,1);
  assert.equal(pairs([panel,{...base,rz:1}]).length,1);
});

test("dense mixed clusters always resolve without moving clear layers", () => {
  let seed = 1581;
  const random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  for (let pass = 0; pass < 40; pass++) {
    const objects = Array.from({ length: 20 }, (_, i) => box(String(i), {
      shape: i % 3 ? "box" : "sphere", x: random() * 30, z: random() * 30,
      ry: random() * 360, w: 10 + random() * 25, d: 8 + random() * 20, y: random() * 12,
    }));
    objects.push(box("sky", { y: 200 }));
    const result = resolve(objects);
    assert.deepEqual(pairs(result), []);
    assert.deepEqual(result[0], objects[0]); assert.deepEqual(result.at(-1), objects.at(-1));
  }
});

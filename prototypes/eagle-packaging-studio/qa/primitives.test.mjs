import test from "node:test";
import assert from "node:assert/strict";
import {primitiveNames, primitiveDims, topology, primitiveIcon} from "../primitives.js";

const counts = {
  cube:[8,6], plane:[4,1], cyl:[48,26], cone:[25,25], disc:[24,1], tube:[96,96],
  ball:[146,160], torus:[192,192], pyramid:[5,5], prism:[6,5], capsule:[130,144], octa:[6,8],
};
const sub = (a,b) => a.map((v,i) => v-b[i]);
const cross = ([x,y,z],[a,b,c]) => [y*c-z*b,z*a-x*c,x*b-y*a];
const dot = (a,b) => a.reduce((s,v,i) => s+v*b[i],0);
const eps = 1e-9;
for (const shape of Object.keys(counts)) {
  test(shape + " dimensions, unique vertices, planar faces, outward normals and manifold edges", () => {
    const {vertices,faces} = topology(shape);
    const flat = ["plane","disc"].includes(shape);
    const hollow = ["tube","torus"].includes(shape);
    assert.deepEqual([vertices.length,faces.length],counts[shape]);
    assert.equal(new Set(vertices.map(v=>v.map(n=>Math.round(n/eps)).join())).size,vertices.length);
    assert.equal(primitiveDims[shape][1]===0,flat);
    for (let axis = 0; axis < 3; axis++) {
      const values = vertices.map(p => p[axis]);
      const [min,max] = axis===1 ? [0,flat?0:1] : [-.5,.5];
      assert.ok(Math.abs(Math.min(...values)-min)<eps && Math.abs(Math.max(...values)-max)<eps);
      assert.ok(primitiveDims[shape][axis] > 0 || (axis===1 && flat));
    }
    const edges = new Map();
    for (const face of faces) {
      assert.ok(face.length>=3 && new Set(face).size===face.length);
      const points = face.map(i=>vertices[i]);
      const [a,b,c] = points;
      const normal = cross(sub(b,a),sub(c,a));
      const midpoint = a.map((_,i)=>points.reduce((sum,p)=>sum+p[i],0)/points.length);
      const [x,,z] = midpoint;
      const r = Math.hypot(x,z);
      const inside = hollow ? [.37*x/r,.5,.37*z/r] : [0,.5,0];
      assert.ok(flat ? normal[1]>eps : dot(normal,sub(midpoint,inside))>eps);
      points.forEach((p,i)=>{
        assert.ok(Math.abs(dot(normal,sub(p,a)))<eps);
        const j = (i+1)%face.length;
        const k = (i+2)%face.length;
        assert.ok(dot(normal,cross(sub(points[j],p),sub(points[k],p)))>0);
        const key = [face[i],face[j]].sort((a,b)=>a-b).join();
        if (!edges.has(key)) edges.set(key,[]);
        edges.get(key).push(face[i]<face[j]?1:-1);
      });
    }
    for (const uses of edges.values()) {
      assert.equal(uses.length,flat?1:2);
      if (!flat) assert.equal(uses[0],-uses[1]);
    }
    assert.equal(vertices.length-edges.size+faces.length,flat?1:hollow?0:2);
    vertices[0][0]=99;
    faces[0][0]=-1;
    const fresh = topology(shape);
    assert.notEqual(fresh.vertices[0][0],99);
    assert.notEqual(fresh.faces[0][0],-1);
  });
}
test("XYZ cuts share vertices across six outward-facing quad grids",()=>{
  const {vertices,faces}=topology("cube",[3,2,3]);
  assert.equal(vertices.length,44);
  assert.equal(faces.length,42);
  assert.equal(new Set(vertices.map(p=>p.join())).size,44);
  assert.deepEqual(vertices.slice(0,8),topology("cube").vertices);
  assert.deepEqual(topology("block",[3,2,3]),{vertices,faces});
  const directed=new Set();
  for(const face of faces){
    assert.equal(face.length,4);
    const [a,b,c]=face.map(i=>vertices[i]);
    assert.ok(dot(cross(sub(b,a),sub(c,a)),sub(a,[0,.5,0]))>eps);
    face.forEach((i,k)=>directed.add(i+','+face[(k+1)%4]));
  }
  assert.equal(directed.size,168);
  for(const edge of directed)assert.ok(directed.has(edge.split(',').reverse().join()));
});
test("sheet cuts use X and Z, keep upward winding and cap segment counts",()=>{
  const {vertices,faces}=topology("plane",[3,9,2]);
  assert.equal(vertices.length,12);
  assert.equal(faces.length,6);
  for(const face of faces){
    const [a,b,c]=face.map(i=>vertices[i]);
    assert.ok(cross(sub(b,a),sub(c,a))[1]>eps);
  }
  assert.equal(topology("plane",[-5,3,1000]).faces.length,12);
  assert.deepEqual(topology("cube",[1,1,1]).faces,
    [[3,2,1,0],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7],[4,5,6,7]]);
});
test("all 12 icons have independent SVG paint definitions",()=>{
  assert.deepEqual(Object.keys(primitiveNames),Object.keys(counts));
  assert.deepEqual(Object.keys(primitiveDims),Object.keys(counts));
  const seen = new Set();
  for (const shape of [...Object.keys(counts),...Object.keys(counts)]) {
    const svg = primitiveIcon(shape);
    assert.match(svg,/^<svg .*width="46" height="40".*<\/svg>$/);
    const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);
    for (const id of ids) {assert.ok(!seen.has(id));seen.add(id)}
    for (const [,id] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids.includes(id));
  }
});

import * as T from '../eagle-pose-studio/vendor/three.module.js';
import {segmentsFor,topology} from './primitives.js';

// The IDs used by the editor are polygon IDs, independent of GPU triangulation.
const layouts = new Map();
function layout(o) {
  const shape = o.shape === 'block' ? 'cube' : o.shape;
  const segments = segmentsFor(shape,o.segments), key = shape + ':' + segments.join();
  if (!layouts.has(key)) {
    const {vertices, faces} = topology(shape,segments);
    const edges = new Map();
    for (const face of faces) face.forEach((a,i) => {
      const b = face[(i+1) % face.length];
      const pair = a < b ? [a,b] : [b,a];
      edges.set(pair.join(','), pair);
    });
    const smooth = faces.map(face => ['ball','torus','capsule'].includes(shape) ||
      (['cyl','cone','tube'].includes(shape) && face.some(i => vertices[i][1] !== vertices[face[0]][1])));
    // Do not retain every intermediate grid from dragging the segment controls.
    if (layouts.size >= 64) layouts.delete(layouts.keys().next().value);
    layouts.set(key, {vertices, point:vertices.map((_,i) => [i]), edge:[...edges.values()], face:faces, smooth});
  }
  return layouts.get(key);
}

export const parts = (o,mode) => layout(o)[mode] || [];
function coordinates(o) {
  const {vertices} = layout(o);
  return Array.isArray(o.vertices) && o.vertices.length === vertices.length &&
    o.vertices.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) ? o.vertices : vertices;
}

// Sample the edited surface in the original grid's coordinate system. At least
// one axis is on the boundary, so only four corners of one quad contribute.
function gridSampler(o) {
  const [nx,ny,nz] = segmentsFor(o.shape,o.segments), edited = coordinates(o);
  const grid = ([x,y,z]) => [(x+.5)*nx,y*ny,(z+.5)*nz];
  const points = new Map(layout(o).vertices.map((p,i) => [grid(p).map(Math.round).join(),edited[i]]));
  function weights(t) {
    const nearest = Math.round(t);
    if (Math.abs(t-nearest) < 1e-9) return [[nearest,1]];
    const lo = Math.floor(t);
    return [[lo,lo+1-t],[lo+1,t-lo]];
  }
  return p => {
    const [xs,ys,zs] = grid(p).map(weights), result = [0,0,0];
    for (const [x,a] of xs) for (const [y,b] of ys) for (const [z,c] of zs) {
      const corner = points.get([x,y,z].join());
      for (let i=0;i<3;i++) result[i] += corner[i]*a*b*c;
    }
    return result;
  };
}

export function planeSampler(o) {
  const sample = gridSampler(o);
  return (u,v) => sample([u-.5,0,v-.5]);
}

export function resegment(o,segments) {
  const current = segmentsFor(o.shape,o.segments), next = segmentsFor(o.shape,segments);
  if (current.every((n,i) => n === next[i])) return false;
  if (o.vertices) {
    const grid = layout({shape:o.shape,segments:next});
    o.vertices = grid.vertices.map(gridSampler(o));
  }
  o.segments = next;
  return true;
}
// A flat sheet has h=0. Store any out-of-plane displacement directly in mm.
const scale = o => [o.w||1, o.h||1, o.d||1];
function positions(o) {
  const [w,h,d] = scale(o);
  return coordinates(o).map(([x,y,z]) => new T.Vector3(x*w,y*h,z*d));
}
function selection(o,mode,indices) {
  const elements = parts(o,mode);
  return new Set(indices.flatMap(i => elements[i] || []));
}

export function center(o,mode,indices) {
  const chosen = selection(o,mode,indices), points = positions(o), p = new T.Vector3();
  for (const i of chosen) p.add(points[i]);
  return p.divideScalar(chosen.size || 1).toArray();
}
export function deform(o,mode,indices,delta) {
  const chosen = selection(o,mode,indices), dims = scale(o);
  return coordinates(o).map((p,i) => chosen.has(i) ? p.map((x,j) => x + delta[j]/dims[j]) : p.slice());
}

// A dragged corner can turn a convex polygon concave. Triangulate that polygon
// in its largest projected plane while retaining the original winding.
function triangles(face,points) {
  if (face.length === 3) return [face];
  const p = face.map(i => points[i]), normal = new T.Vector3(), cross = new T.Vector3();
  for (let i=0;i<p.length;i++) normal.add(cross.crossVectors(p[i],p[(i+1)%p.length]));
  const spans = normal.toArray().map(Math.abs), axis = spans.indexOf(Math.max(...spans));
  const a = 'yzx'[axis], b = 'zxy'[axis];
  const polygon = p.map(v => new T.Vector2(v[a], v[b]));
  const reverse = T.ShapeUtils.isClockWise(polygon);
  const tris = T.ShapeUtils.triangulateShape(polygon, []);
  if (tris.length !== face.length - 2) return face.slice(2).map((c,i) => [face[0],face[i+1],c]);
  return tris.map(([i,j,k]) => reverse ? [face[k],face[j],face[i]] : [face[i],face[j],face[k]]);
}

export function geometry(o) {
  const data = layout(o), points = positions(o), normals = points.map(() => new T.Vector3());
  const trianglesByFace = data.face.map(f => triangles(f,points));
  const pos = [], norm = [], faceMap = [];
  // Average once per polygon around a vertex to avoid shading diagonals.
  // Cap boundaries and the tips of cones remain sharp.
  trianglesByFace.forEach((tris,i) => {
    if (!data.smooth[i]) return;
    const n = new T.Vector3(), t = new T.Vector3();
    for (const [a,b,c] of tris) n.add(T.Triangle.getNormal(points[a],points[b],points[c],t));
    n.normalize();
    for (const id of data.face[i]) normals[id].add(n);
  });
  for (const n of normals) n.normalize();
  trianglesByFace.forEach((tris,i) => {
    for (const tri of tris) {
      const [a,b,c] = tri, flat = T.Triangle.getNormal(points[a],points[b],points[c],new T.Vector3());
      faceMap.push(i);
      for (const id of tri) {
        const smooth = data.smooth[i] && !(o.shape === 'cone' && data.vertices[id][1] === 1);
        pos.push(...points[id].toArray());
        norm.push(...(smooth ? normals[id] : flat).toArray());
      }
    }
  });
  const g = new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  g.setAttribute('normal',new T.Float32BufferAttribute(norm,3));
  g.userData.faceMap = faceMap;
  return g;
}

const style = {transparent:true, depthWrite:false, fog:false, toneMapped:false};
// Offset line and point fragments slightly toward the camera, leaving the
// depth test enabled so the back of the object does not show through.
function bias(shader) {
  shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>',
    '#include <project_vertex>\n gl_Position.z -= 0.000003 * gl_Position.w;');
}
function markerMaterial(selected) {
  const mat = new T.PointsMaterial({...style, color:selected ? 0xffa320 : 0xe5f5ff,
    size:selected ? 14 : 9, sizeAttenuation:false});
  mat.onBeforeCompile = shader => {
    bias(shader);
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      float r = distance(gl_PointCoord, vec2(0.5));
      if (r > 0.5) discard;
      outgoingLight = mix(outgoingLight, vec3(.007,.042,.13), smoothstep(.28,.35,r));
      diffuseColor.a *= 1.0 - smoothstep(.41,.5,r);
      #include <opaque_fragment>`);
  };
  return mat;
}

// A projected ribbon keeps the selected edge legible at any zoom in WebGL,
// where native line primitives are restricted to a single device pixel.
function highlightEdges(points,edges) {
  const ends = [], others = [], sides = [];
  for (const [a,b] of edges) {
    for (const [i,j,s] of [[a,b,1],[a,b,-1],[b,a,-1],[b,a,-1],[a,b,-1],[b,a,1]]) {
      ends.push(points[i]); others.push(points[j]); sides.push(s);
    }
  }
  const g = new T.BufferGeometry().setFromPoints(ends);
  g.setAttribute('other',new T.Float32BufferAttribute(others.flatMap(p => p.toArray()),3));
  g.setAttribute('side',new T.Float32BufferAttribute(sides,1));
  const size = new T.Vector2();
  const mat = new T.ShaderMaterial({...style, side:T.DoubleSide, uniforms:{resolution:{value:size}},
    vertexShader:`
      uniform vec2 resolution;
      attribute vec3 other;
      attribute float side;
      void main() {
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.);
        vec4 q = projectionMatrix * modelViewMatrix * vec4(other,1.);
        vec2 dir = (q.xy/q.w - p.xy/p.w) * resolution;
        p.xy += vec2(-dir.y,dir.x) / max(length(dir),0.01) * side * 4. * p.w / resolution;
        p.z -= 0.000004 * p.w;
        gl_Position = p;
      }`,
    fragmentShader:'void main() { gl_FragColor = vec4(1.,.52,.035,1.); }'});
  mat.forceSinglePass = true;
  const m = new T.Mesh(g,mat);
  m.onBeforeRender = renderer => renderer.getDrawingBufferSize(size);
  return m;
}

export function overlay(o,mode,indices=[]) {
  const root = new T.Group(), points = positions(o), elements = parts(o,mode);
  const selected = [...new Set(indices)].map(i => elements[i]).filter(Boolean);
  const buffer = ids => new T.BufferGeometry().setFromPoints(ids.map(i => points[i]));
  root.userData.editOverlay = true;
  const add = obj => {
    obj.renderOrder = 10 + root.children.length;
    obj.raycast = () => {};
    root.add(obj);
  };
  if (mode === 'face' && selected.length) {
    const mat = new T.MeshBasicMaterial({...style, color:0xff8b13, opacity:.58, side:T.DoubleSide,
      polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1});
    mat.forceSinglePass = true;
    add(new T.Mesh(buffer(selected.flatMap(face => triangles(face,points).flat())),mat));
  }
  const line = new T.LineBasicMaterial({...style,color:0x12599c,opacity:.94});
  line.onBeforeCompile = bias;
  add(new T.LineSegments(buffer(parts(o,'edge').flat()),line));
  if (mode === 'edge' && selected.length) add(highlightEdges(points,selected));
  if (mode === 'point') add(new T.Points(new T.BufferGeometry().setFromPoints(points),markerMaterial(false)));
  if (mode !== 'face' && selected.length) add(new T.Points(buffer([...new Set(selected.flat())]),markerMaterial(true)));
  return root;
}

export function pickPart(o,mode,model,camera,x,y,width,height) {
  const mesh = model?.children[0];
  if (!mesh?.isMesh || !model.visible || !width || !height) return null;
  camera.updateWorldMatrix(true,false);
  model.updateWorldMatrix(true,true);
  const ray = new T.Raycaster();
  function surface(ndc) {
    ray.setFromCamera(ndc,camera);
    return ray.intersectObject(mesh,false)[0];
  }
  const ndc = new T.Vector2(2*x/width-1,1-2*y/height);
  if (mode === 'face') {
    const hit = surface(ndc);
    return hit ? mesh.geometry.userData.faceMap[hit.faceIndex] : null;
  }
  const projected = positions(o).map(p => p.applyMatrix4(model.matrixWorld).project(camera));
  const screen = projected.map(p => new T.Vector2((p.x-ndc.x)*width/2,(p.y-ndc.y)*height/2));
  const candidates = [];
  parts(o,mode).forEach(([a,b=a],index) => {
    const start = screen[a], dir = screen[b].clone().sub(start);
    const t = T.MathUtils.clamp(-start.dot(dir)/(dir.lengthSq() || 1),0,1);
    const distance = dir.multiplyScalar(t).add(start).length();
    if (distance > (mode === 'point' ? 10 : 8)) return;
    const p = projected[a].clone().lerp(projected[b],t);
    if (Math.abs(p.z) <= 1) candidates.push({index,distance,p});
  });
  // Check occlusion along the ray through each candidate, not just the cursor:
  // a near miss outside an object's silhouette can still grab its corner.
  candidates.sort((a,b) => a.distance-b.distance || a.p.z-b.p.z);
  for (const {index,p} of candidates) {
    const hit = surface(p);
    if (!hit || hit.point.project(camera).z >= p.z - 1e-6) return index;
  }
  return null;
}

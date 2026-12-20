import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../eagle-pose-studio/vendor/three.module.js';
import {primitiveDims} from '../primitives.js';
import {geometry, parts, center, deform, overlay, pickPart} from '../submesh.js';

const shape = (shape,[w,h,d]=primitiveDims[shape]) => ({shape,w,h,d});
const cube = shape('cube',[80,90,60]);
test('all solids retain face IDs and unit normals after triangulation', () => {
  for (const name of Object.keys(primitiveDims)) {
    const o=shape(name), g=geometry(o), {position,normal}=g.attributes;
    const v = (buffer,i) => new T.Vector3().fromBufferAttribute(buffer,i);
    assert.equal(g.userData.faceMap.length,position.count/3);
    assert.equal(parts(o,'face').length,new Set(g.userData.faceMap).size);
    for(let i=0;i<position.count;i+=3) {
      const tri = new T.Triangle(...[i,i+1,i+2].map(j=>v(position,j)));
      for(let j=i;j<i+3;j++) {
        const n=v(normal,j);
        assert.ok(Math.abs(n.length()-1)<1e-5,name);
        assert.ok(tri.getNormal(new T.Vector3()).dot(n) > 0,name);
      }
    }
    g.computeBoundingBox();
    const size = g.boundingBox.getSize(new T.Vector3()).toArray();
    assert.deepEqual(size,primitiveDims[name]);
  }
});
test('shared edges and vertices move once, using local mm, without mutating the input', () => {
  assert.equal(parts(cube,'edge').length,12);
  assert.deepEqual(parts({...cube,shape:'block'},'edge'),parts(cube,'edge'));
  assert.deepEqual(center(cube,'face',[5]),[0,90,0]);
  const o = {...cube,vertices:deform(cube,'face',[2,5,2],[8,90,6])};
  assert.deepEqual(center(o,'point',[6]),[48,180,36]);
  assert.deepEqual(center(o,'face',[5]),[8,180,6]);
  assert.deepEqual(center(cube,'face',[5]),[0,90,0]);
  assert.deepEqual(center(o,'point',[0]),[-40,0,-30]);
  const sheet=shape('plane');
  sheet.vertices=deform(sheet,'edge',[0],[0,42,0]);
  assert.deepEqual(center(sheet,'edge',[0]),[-80,42,0]);
});

function scene(o) {
  const m=new T.Group(), camera=new T.PerspectiveCamera(36,1.5,1,6000);
  m.add(new T.Mesh(geometry(o),new T.MeshStandardMaterial({side:T.DoubleSide})));
  m.position.set(5,1,12);m.rotation.y=.33;m.updateMatrixWorld();
  camera.position.set(5,145,320);camera.lookAt(5,46,12);camera.updateMatrixWorld();
  const pick=(mode,point,x=0,y=0)=>{
    const p=new T.Vector3(...point).applyMatrix4(m.matrixWorld).project(camera);
    return pickPart(o,mode,m,camera,300*(p.x+1)+x,200*(1-p.y)+y,600,400);
  };
  return {m,camera,pick};
}
test('projected picking handles model transforms, perspective, silhouettes and occlusion', () => {
  const {m,pick} = scene(cube);
  const edge=parts(cube,'edge').findIndex(([a,b])=>a===5&&b===6);
  for(const mode of ['point','edge','face']) {
    const g=overlay(cube,mode,[0,1]);
    assert.ok(g.userData.editOverlay);
    const ray=new T.Raycaster(new T.Vector3(0,45,300),new T.Vector3(0,0,-1));
    assert.equal(ray.intersectObject(g).length,0);
    m.add(g);
  }
  assert.equal(pick('point',center(cube,'point',[6]),3,-4),6);
  assert.equal(pick('point',center(cube,'point',[3])),null);
  assert.equal(pick('edge',[0,90,30],2,-1),edge);
  assert.equal(pick('face',[0,45,30]),2);
  assert.equal(pick('face',[0,45,30],320,0),null);
  assert.equal(scene(shape('cyl')).pick('face',[0,110,0]),25);
  assert.equal(scene(shape('disc')).pick('face',[0,0,0]),0);
});

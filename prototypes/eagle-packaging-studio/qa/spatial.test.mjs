import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Object3D,PerspectiveCamera,Vector3} from '../../eagle-pose-studio/vendor/three.module.js';
import {orbitCamera,panCamera,wrapAngle,positionPivot,readPivot,followTransform} from '../spatial.js';
import {handles,startHandle} from '../handles.js';
import {center} from '../submesh.js';

const xyz=({x,y,z})=>new Vector3(x,y,z);
const near=(a,b)=>assert.ok(a.distanceTo(b)<1e-7,JSON.stringify([a,b]));
const view={x:21,y:11,z:-34,distance:300,yaw:0,pitch:0};
const box={id:'a',x:12,y:110,z:3,w:80,h:100,d:60,rx:0,ry:0,rz:0,shape:'cube',visible:true};

test('orbit continues below horizontal and past both poles over multiple full turns',()=>{
  const cam=new PerspectiveCamera(),target=xyz(view);
  let previous;
  for(let pitch=-720;pitch<=720;pitch++){
    const p=wrapAngle(pitch),r=pitch*Math.PI/180;
    assert.ok(p>=-180&&p<180);
    orbitCamera(cam,{...view,pitch:p});
    const offset=new Vector3(0,Math.sin(r),Math.cos(r));
    near(cam.position,target.clone().addScaledVector(offset,view.distance));
    near(cam.getWorldDirection(new Vector3()),offset.negate());
    near(cam.up,new Vector3(0,Math.cos(r),-Math.sin(r)));
    const ndc=target.clone().project(cam);
    assert.ok(Math.hypot(ndc.x,ndc.y)<1e-8);
    if(previous)assert.ok(Math.abs(previous.angleTo(cam.quaternion)-Math.PI/180)<1e-7);
    previous=cam.quaternion.clone();
  }
});

test('panning stays in screen space at low angles, upside down and with roll',()=>{
  const cam=new PerspectiveCamera();
  for(const [yaw,pitch,roll] of [[90,-40,0],[33,90,45],[156,-90,0],[125,130,-70],[0,-180,90]]){
    const c={...view,yaw,pitch,roll};
    orbitCamera(cam,c);
    const a=yaw*Math.PI/180,b=pitch*Math.PI/180;
    const axis=new Vector3(Math.sin(a)*Math.cos(b),Math.sin(b),Math.cos(a)*Math.cos(b));
    near(cam.position,xyz(view).addScaledVector(axis,view.distance));
    const delta=xyz(panCamera(cam,c,50,-32)).sub(xyz(view));
    near(delta.applyQuaternion(cam.quaternion.clone().invert()),new Vector3(-50,-32,0));
  }
  orbitCamera(cam,{...view,roll:90});
  near(cam.position,xyz(view).add(new Vector3(0,0,view.distance)));
  near(cam.up,new Vector3(-1,0,0));
});

test('all three rotation rings use the model centre and round-trip at quarter turns',()=>{
  const middle=xyz(box).add(new Vector3(0,50,0));
  for(const [axis,base] of [['X',[12,160,-47]],['Y',[12,110,3]],['Z',[62,160,3]]]){
    const o={...box},pivot=new Object3D();
    positionPivot(pivot,o);
    near(pivot.position,middle);
    pivot['rotate'+axis](Math.PI/2);
    readPivot(pivot,o);
    near(xyz(o),new Vector3(...base));
    const restored=new Object3D();
    positionPivot(restored,o);
    near(restored.position,middle);
    assert.ok(restored.quaternion.angleTo(pivot.quaternion)<1e-7);
  }
});

test('a multi-axis drag preserves relative transforms, including reversing back to the start',()=>{
  const other={...box,id:'b',x:-25,y:125,z:40,h:22,rx:-7,ry:82,rz:4};
  const original=[{...box,rx:25,ry:-19,rz:34},other],active={...original[0]},member={...other};
  const pivot=new Object3D(),second=new Object3D();
  positionPivot(pivot,active);
  positionPivot(second,other);
  const offset=second.position.clone().sub(pivot.position);
  const relative=pivot.quaternion.clone().invert().multiply(second.quaternion);
  const start=pivot.quaternion.clone();
  for(const angles of [[.2,0,0],[0,.6,0],[0,0,.3],[-.4,.32,-.8],[0,0,0]]){
    pivot.quaternion.copy(start);
    pivot.rotateX(angles[0]).rotateY(angles[1]).rotateZ(angles[2]);
    readPivot(pivot,active);
    followTransform(original[0],active,[member,active],original);
    positionPivot(second,member);
    const delta=pivot.quaternion.clone().multiply(start.clone().invert());
    near(second.position,pivot.position.clone().add(offset.clone().applyQuaternion(delta)));
    assert.ok(second.quaternion.angleTo(pivot.quaternion.clone().multiply(relative))<1e-7);
  }
});

// Front view at 2 pixels per mm with the DOM's positive Y pointing down.
function world(o){
  const model=new Object3D();
  model.position.copy(xyz(o));
  model.rotation.set(o.rx*Math.PI/180,o.ry*Math.PI/180,o.rz*Math.PI/180,'YXZ');
  return {model:()=>model,project:p=>[300+2*p.x,500-2*p.y,0]};
}

test('the only height handle is above the top face, with both X and Z handles retained',()=>{
  for(const tool of ['size','select']){
    const html=handles(world(box),box,'object',[],tool);
    const ids=[...html.matchAll(/data-handle="([^"]+)"/g)].map(m=>m[1]);
    assert.deepEqual(ids.sort(),['0,-1','0,1','1,1','2,-1','2,1']);
    const top=Number(html.match(/data-handle="1,1"[^>]*top:([-\d.]+)px/)[1]);
    assert.ok(top<500-2*(box.y+box.h));
  }
  assert.equal(handles(world(box),box,'object',[],'rotate'),'');
});

test('dragging +Y up raises height from a fixed base, including after releasing Alt',()=>{
  const o={...box},drag=startHandle(world(o),o,'object',[],'1,1');
  drag(9,-40,false,false);
  assert.deepEqual(o,{...box,h:120});
  drag(0,-40,true,false);
  assert.deepEqual(o,{...box,w:96,h:120,d:72});
  drag(0,-40,false,true);
  assert.deepEqual(o,{...box,h:140,y:90});
  drag(0,20,false,false);
  assert.deepEqual(o,{...box,h:90});
});

test('rotated local Y grows towards the model top while component editing only moves the selection',()=>{
  const o={...box,rz:90};
  startHandle(world(o),o,'object',[],'1,1')(-32,0,false,false);
  assert.deepEqual(o,{...box,h:116,rz:90});
  const drag=startHandle(world(o),o,'face',[5],'1,1');
  drag(-16,0,false,false);
  drag(-24,0,false,false);
  near(new Vector3(...center(o,'face',[5])),new Vector3(0,128,0));
  near(new Vector3(...center(o,'face',[0])),new Vector3(0,0,0));
  assert.equal(o.h,116);
});

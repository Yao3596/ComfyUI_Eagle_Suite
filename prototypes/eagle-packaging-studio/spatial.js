import {MathUtils,Euler,Vector3} from '../eagle-pose-studio/vendor/three.module.js';
import {rotation} from './slope.js';

const rad=MathUtils.degToRad,deg=MathUtils.radToDeg;
export const wrapAngle=a=>((a+180)%360+360)%360-180;

// An explicit camera frame stays continuous through both poles. A world-up
// lookAt would become singular at 90° and flip sideways on the far side.
export function orbitCamera(camera,c){
  camera.rotation.set(-rad(c.pitch),rad(c.yaw),rad(c.roll||0),'YXZ');
  camera.up.set(0,1,0).applyQuaternion(camera.quaternion);
  camera.position.set(0,0,c.distance||688).applyQuaternion(camera.quaternion);
  camera.position.add(new Vector3(c.x,c.y,c.z));
  camera.updateProjectionMatrix();camera.updateMatrixWorld();
}

export function panCamera(camera,c,dx,dy){
  const delta=new Vector3(-dx,dy,0).applyQuaternion(camera.quaternion);
  return {x:c.x+delta.x,y:c.y+delta.y,z:c.z+delta.z};
}

function angles(q){
  const e=new Euler().setFromQuaternion(q,'YXZ');
  return {rx:deg(e.x),ry:deg(e.y),rz:deg(e.z)};
}
export function positionPivot(pivot,o){
  pivot.quaternion.copy(rotation(o));
  pivot.position.set(0,o.h/2,0).applyQuaternion(pivot.quaternion).add(new Vector3(o.x,o.y,o.z));
}
export function readPivot(pivot,o){
  const p=new Vector3(0,-o.h/2,0).applyQuaternion(pivot.quaternion).add(pivot.position);
  Object.assign(o,{x:p.x,y:p.y,z:p.z},angles(pivot.quaternion));
}
// The group uses the active object's transform delta, evaluated from the
// start of the drag to avoid rounding drift in the other selected pieces.
export function followTransform(before,now,group,original){
  const delta=rotation(now).multiply(rotation(before).invert());
  const moved=delta.angleTo(rotation({}))>1e-7;
  let minY=now.y;
  for(const o of group){
    if(o.id===now.id)continue;
    const base=original.find(a=>a.id===o.id);
    const pos=new Vector3(base.x-before.x,base.y-before.y,base.z-before.z).applyQuaternion(delta);
    Object.assign(o,{x:now.x+pos.x,y:now.y+pos.y,z:now.z+pos.z});
    Object.assign(o,moved?angles(rotation(base).premultiply(delta)):{rx:base.rx,ry:base.ry,rz:base.rz});
    minY=Math.min(minY,o.y);
  }
  if(minY<0)for(const o of group)o.y-=minY;
}

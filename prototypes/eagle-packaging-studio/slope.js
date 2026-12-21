import * as T from '../eagle-pose-studio/vendor/three.module.js';
import {primitiveNames} from './primitives.js';
import {geometry} from './submesh.js';

// Coordinates relative to the pivot. Reuse the editor's triangulation for
// deformed (including non-planar) faces, so contact follows the visible mesh.
const eps=1e-7;
export function rotation(o){
  return new T.Quaternion().setFromEuler(new T.Euler(
    ...[o.rx,o.ry,o.rz].map(a=>T.MathUtils.degToRad(a||0)),'YXZ'));
}

export function surface(o){
  let shape=Object.hasOwn(primitiveNames,o.shape)?o.shape:'cube';
  if(['cylinder','podium','bottle'].includes(o.shape))shape='cyl';
  if(['orange','sphere'].includes(o.shape))shape='ball';
  // Subdividing unchanged planar faces does not change their silhouette.
  const segments=o.vertices?.length?o.segments:undefined;
  const geo=geometry({...o,shape,segments}),positions=geo.attributes.position;
  const points=Array.from({length:positions.count},(_,i)=>new T.Vector3().fromBufferAttribute(positions,i));
  geo.dispose();
  const sheet=shape==='plane'||shape==='disc';
  let previous,mesh;
  return function project(){
    const q=rotation(o);
    if(previous?.equals(q))return mesh;
    previous=q;
    const top=[],bottom=[];
    let low=Infinity;
    for(let i=0;i<points.length;i+=3){
      const tri=points.slice(i,i+3).map(p=>p.clone().applyQuaternion(q));
      const [a,b,c]=tri;
      low=Math.min(low,a.y,b.y,c.y);
      const normal=T.Triangle.getNormal(a,b,c,new T.Vector3());
      if(Math.abs(normal.y)<eps)continue;
      const up=normal.y>0;
      if(!up){normal.negate();tri.reverse()}
      const face={tri,normal,
        minX:Math.min(a.x,b.x,c.x),maxX:Math.max(a.x,b.x,c.x),
        minZ:Math.min(a.z,b.z,c.z),maxZ:Math.max(a.z,b.z,c.z),
        height:(x,z)=>a.y-((x-a.x)*normal.x+(z-a.z)*normal.z)/normal.y};
      if(up||sheet)top.push(face);
      if(!up||sheet)bottom.push(face);
    }
    return mesh={o,top,bottom,low,contacts:new WeakMap()};
  };
}

// The vertical separation of two triangles is linear on their common XZ
// footprint. Its maximum is at a clipped vertex (including edge crossings).
function overlap(a,b,dx,dz){
  let polygon=b.tri.map(p=>({x:p.x+dx,z:p.z+dz}));
  for(let i=0;i<3;i++){
    const u=a.tri[i],v=a.tri[(i+1)%3];
    const side=p=>(p.x-u.x)*(v.z-u.z)-(p.z-u.z)*(v.x-u.x);
    const clipped=[];
    let p=polygon.at(-1),s=side(p);
    for(const q of polygon){
      const t=side(q);
      if((s<0)!==(t<0)){
        const k=s/(s-t);
        clipped.push({x:p.x+k*(q.x-p.x),z:p.z+k*(q.z-p.z)});
      }
      if(t>=0)clipped.push(q);
      p=q;s=t;
    }
    if(clipped.length<3)return -Infinity;
    polygon=clipped;
  }
  let area=0,level=-Infinity,p=polygon.at(-1);
  for(const q of polygon){
    area+=q.x*p.z-q.z*p.x;
    level=Math.max(level,a.height(q.x,q.z)-b.height(q.x-dx,q.z-dz));
    p=q;
  }
  return Math.abs(area)>eps?level:-Infinity;
}

export function hitSurface(lower,upper){
  const dx=upper.o.x-lower.o.x,dz=upper.o.z-lower.o.z;
  // Pure vertical motion changes only the translation, including in stacks.
  const previous=lower.contacts.get(upper);
  if(previous?.dx===dx&&previous.dz===dz)return {y:previous.y+lower.o.y,normal:previous.normal};
  let y=-Infinity,normal;
  for(const a of lower.top)for(const b of upper.bottom){
    if(a.minX>=b.maxX+dx||a.maxX<=b.minX+dx||a.minZ>=b.maxZ+dz||a.maxZ<=b.minZ+dz)continue;
    const height=overlap(a,b,dx,dz);
    if(height>y+eps||(height>=y-eps&&normal&&a.normal.y>normal.y)){
      y=height;normal=a.normal;
    }
  }
  lower.contacts.set(upper,{dx,dz,y,normal});
  return {y:y+lower.o.y,normal};
}

export function shapedSupport(o){
  return !!(o.vertices?.length||o.rx||o.rz||o.shape==='prism'||o.shape==='pyramid')&&!o.plate;
}

// The editor's broad-phase warning sees the whole height of a ramp at its
// low end. Narrow that result with the same faces used for rigid contacts.
const cache=new WeakMap();
function cached(o){
  const key=[o.shape,o.w,o.h,o.d,o.vertices,o.segments];
  let entry=cache.get(o);
  if(!entry||key.some((item,i)=>item!==entry.key[i])){
    entry={key,project:surface(o)};
    cache.set(o,entry);
  }
  return entry.project();
}
export function slopeClearance(a,b){
  if(!a||!b||a.plate||b.plate||(!shapedSupport(a)&&!shapedSupport(b)))return false;
  const first=cached(a),second=cached(b);
  return b.y>=hitSurface(first,second).y-1e-4||a.y>=hitSurface(second,first).y-1e-4;
}

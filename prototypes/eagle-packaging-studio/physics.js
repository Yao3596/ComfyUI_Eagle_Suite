import * as T from '../eagle-pose-studio/vendor/three.module.js';
import {surface,hitSurface,shapedSupport,rotation} from './slope.js';
import {planeSampler} from './submesh.js';
import './collision.js';

const N=16, stride=N+1, dt=1/120, gravity=9810; // seconds, mm, +Y up
const vec=(...args)=>new T.Vector3(...args);
const unit=(value,fallback)=>Number.isFinite(value)?T.MathUtils.clamp(value,0,1):fallback;

export function drapeGeometry(o){
  const geometry=new T.PlaneGeometry(1,1,N,N);
  const position=geometry.attributes.position;
  o.drape.forEach((point,i)=>position.setXYZ(i,...point));
  geometry.computeVertexNormals();
  return geometry;
}

const up=vec(0,1,0);
function align(o,normal){
  // Undo yaw before solving YXZ for the normal of the local base. Preserve
  // the printed front's heading, even when the ramp has its own yaw.
  const n=normal.clone().applyAxisAngle(up,-T.MathUtils.degToRad(o.ry||0));
  const rx=T.MathUtils.radToDeg(Math.atan2(n.z,n.y));
  const rz=T.MathUtils.radToDeg(Math.asin(T.MathUtils.clamp(-n.x,-1,1)));
  // Tip around the contact edge over several fixed steps, keeping the
  // lowest point in contact throughout the turn.
  const dx=rx-(o.rx||0),dz=rz-(o.rz||0);
  const step=Math.min(1,360*dt/Math.hypot(dx,dz));
  o.rx=rx-dx*(1-step);o.rz=rz-dz*(1-step);
  return step<1;
}

function slide(body,n){
  // Resolve gravity along the plane. Static friction holds small inclines;
  // kinetic friction slows sliding objects after they reach the floor.
  const sin=Math.hypot(n.x,n.z),cos=n.y;
  if(sin>.55*cos){
    const impulse=gravity*dt*cos*(sin-.4*cos)/sin;
    body.vx+=impulse*n.x;body.vz+=impulse*n.z;
  }else{
    const speed=Math.hypot(body.vx,body.vz);
    const drag=speed?Math.max(0,1-.4*gravity*dt/speed):0;
    body.vx*=drag;body.vz*=drag;
  }
  body.v=-(n.x*body.vx+n.z*body.vz)/cos;
}

function rigidBodies(objects){
  const fixed=objects.filter(o=>o.physics!=='rigid');
  const flat=fixed.filter(o=>!shapedSupport(o));
  const floor=(o,others)=>EagleCollision.floor([...others,o],o.id).at(-1).y;
  const bodies=objects.filter(o=>o.physics==='rigid').map(o=>({
    o,v:0,vx:0,vz:0,baseline:floor(o,[]),start:o.y,bounce:unit(o.bounce,.15),
  }));
  if(!bodies.length)return ()=>true;
  const ramps=fixed.filter(shapedSupport).map(o=>surface(o)());
  bodies.sort((a,b)=>(a.o.y-a.baseline)-(b.o.y-b.baseline));
  for(const [i,body] of bodies.entries()){
    body.lower=bodies.slice(0,i);
    body.ramps=ramps.filter(r=>r.low+r.o.y<=body.start-body.baseline+1e-6);
    body.project=surface(body.o);
  }
  function contact(body){
    const {o}=body,platforms=body.ramps.slice(),others=flat.slice();
    for(const lower of body.lower){
      if(lower.aligned||lower.o.vertices?.length)platforms.push(lower.project());
      else others.push(lower.o);
    }
    // Retain oriented footprints and fitted tabs on ordinary level supports.
    let hit={y:floor({...o,y:Math.max(body.start,o.y)},others),normal:up};
    for(const platform of platforms){
      const candidate=hitSurface(platform,body.project());
      if(candidate.y>hit.y+1e-6)hit=candidate;
    }
    return hit;
  }
  return function fall(time){
    let resting=true;
    for(const body of bodies){
      const {o}=body;
      o.x+=body.vx*dt;o.z+=body.vz*dt;
      let hit=contact(body);
      const next=o.y+body.v*dt-.5*gravity*dt*dt;
      body.v-=gravity*dt;
      if(next>hit.y){
        o.y=next;resting=false;continue;
      }
      // Bounce off the first corner that touches. Once the rebound dies
      // away, tip onto the supporting face and solve the new clearance.
      const rebound=-body.v*body.bounce*T.MathUtils.clamp(5-time,0,1);
      if(rebound>100&&!body.vx&&!body.vz){
        o.y=hit.y;body.v=rebound;resting=false;continue;
      }
      let turning=false;
      if(body.aligned||hit.normal.y<1-1e-10){
        body.aligned=true;
        turning=align(o,hit.normal);
        hit=contact(body);
      }
      o.y=hit.y;
      body.touchdown??=time;
      if(time-body.touchdown>=3&&hit.normal!==up){
        // Bound the one-shot bake between opposing steep faces. Give the
        // final slide its own time even after several seconds of bouncing.
        body.v=body.vx=body.vz=0;
      }else if(turning){
        body.v=0;resting=false;
      }else{
        slide(body,hit.normal);
        if(body.vx||body.vz)resting=false;
      }
    }
    return resting;
  };
}

const spheres=new Set(['ball','sphere','orange']);
const cylinders=new Set(['cylinder','cyl','podium','bottle','disc','tube','capsule','cone']);
function collider(o,world){
  const q=rotation(o),inverse=q.clone().invert(),origin=vec(o.x,o.y,o.z);
  const half=vec(o.w/2,o.h/2,o.d/2),center=vec(0,o.h/2,0);
  const sphere=spheres.has(o.shape),round=sphere||cylinders.has(o.shape);
  const bounds=new T.Box3();
  if(o.vertices?.length){
    for(const [x,y,z] of o.vertices)bounds.expandByPoint(vec(x*o.w,y*(o.h||1),z*o.d));
  }else if(o.shape==='model'||o.open>0){
    const model=world?.model?.(o.id);
    if(model){
      model.updateWorldMatrix(true,true);
      const inv=model.matrixWorld.clone().invert();
      model.traverse(child=>{
        if(!child.isMesh||child.userData.ao)return;
        if(!child.geometry.boundingBox)child.geometry.computeBoundingBox();
        bounds.union(child.geometry.boundingBox.clone().applyMatrix4(inv.clone().multiply(child.matrixWorld)));
      });
    }
  }
  if(!bounds.isEmpty()){bounds.getSize(half).multiplyScalar(.5);bounds.getCenter(center)}
  const radius=half.length(),p=vec(),old=vec();
  return {
    update(){
      if(o.physics==='rigid'){
        q.copy(rotation(o));inverse.copy(q).invert();
      }
      origin.copy(center).applyQuaternion(q).add(o);
    },
    project(pos,previous,skin){
      const r=radius+2*skin;
      if(Math.abs(pos.x-origin.x)>r||Math.abs(pos.z-origin.z)>r||pos.y>origin.y+r||previous.y<origin.y-r)return false;
      p.copy(pos).sub(origin).applyQuaternion(inverse);
      const a=half.x+skin,b=half.y+skin,c=half.z+skin;
      const dx=a-Math.abs(p.x),dz=c-Math.abs(p.z);
      if(dx<=0||dz<=0||p.y>=b)return false;
      const radial=round?(p.x/a)**2+(p.z/c)**2:0;
      if(radial>=1)return false;
      const top=sphere?b*Math.sqrt(1-radial):b;
      if(p.y>=top)return false;
      // Catch a particle which crossed an entire thin panel in one step.
      old.copy(previous).sub(origin).applyQuaternion(inverse);
      if((old.y>=top-.001&&!sphere)||old.y>=b)p.y=top;
      else if(p.y<=-top)return false;
      else if(sphere){
        const norm=Math.sqrt(radial+(p.y/b)**2);
        if(norm>1e-8)p.divideScalar(norm);else p.y=b;
      }else{
        const side=round?(1-Math.sqrt(radial))*Math.min(a,c):Math.min(dx,dz);
        if(b-Math.abs(p.y)<=side||round&&radial<1e-10)p.y=p.y<0?-b:b;
        else if(round){const s=1/Math.sqrt(radial);p.x*=s;p.z*=s}
        else if(dx<dz)p.x=p.x<0?-a:a;
        else p.z=p.z<0?-c:c;
      }
      pos.copy(p).applyQuaternion(q).add(origin);
      return true;
    },
  };
}

function cloth(o,obstacles){
  const q=rotation(o),inverse=q.clone().invert(),origin=vec(o.x,o.y,o.z);
  const sample=planeSampler(o);
  const points=[],links=[],delta=vec();
  const soft=unit(o.softness,.65),skin=T.MathUtils.clamp(Math.min(o.w,o.d)/N*.08,.3,1.6);
  const structural=.98-soft*.1,shear=.89-soft*.35,bend=.01+.72*(1-soft)**2;
  function link(i,j,k){
    links.push({a:points[i],b:points[j],length:points[i].distanceTo(points[j]),k});
  }
  for(let row=0;row<=N;row++)for(let col=0;col<=N;col++){
    const index=points.length,u=col/N,v=row/N;
    const [x,y,z]=sample(u,v);
    points.push(vec(x*o.w,y,z*o.d).applyQuaternion(q).add(origin));
    if(col)link(index,index-1,structural);
    if(row)link(index,index-stride,structural);
    if(row&&col){
      link(index,index-stride-1,shear);
      link(index-1,index-stride,shear);
    }
    if(col>1)link(index,index-2,bend);
    if(row>1)link(index,index-2*stride,bend);
  }
  const previous=points.map(p=>p.clone()),touch=new Uint8Array(points.length);
  const middle=vec(),before=vec();
  function projectEdges(){
    // On a coarse sheet two vertices can be clear of a carton while the
    // segment joining them slices through a sharp edge. Also constrain the
    // midpoints of all horizontal, vertical and triangulated diagonal edges.
    function constrain(i,j){
      const a=points[i],b=points[j];
      middle.addVectors(a,b).multiplyScalar(.5);
      before.addVectors(previous[i],previous[j]).multiplyScalar(.5);
      let hit=false;
      for(const obstacle of obstacles)if(obstacle.project(middle,before,skin*.7))hit=true;
      if(!hit)return;
      delta.addVectors(a,b).multiplyScalar(-.5).add(middle);
      a.add(delta);b.add(delta);
    }
    for(let i=0;i<points.length;i++){
      if(i%stride)constrain(i-1,i);
      if(i>=stride)constrain(i-stride,i);
      if(i>=stride&&i%stride)constrain(i-stride,i-1);
    }
  }
  let quiet=0;
  return {
    step(){
      // Verlet integration followed by alternating position-constraint sweeps.
      for(const [i,p] of points.entries()){
        delta.copy(p).sub(previous[i]).multiplyScalar(touch[i] ? .62 : .985);
        previous[i].copy(p);
        p.add(delta);p.y-=gravity*dt*dt;
      }
      touch.fill(0);
      for(let pass=0;pass<6;pass++){
        for(let i=0;i<links.length;i++){
          const {a,b,length,k}=links[pass%2?links.length-1-i:i];
          delta.subVectors(b,a);
          const dist=delta.length();
          if(dist<1e-8)continue;
          delta.multiplyScalar(.5*k*(1-length/dist));
          a.add(delta);b.sub(delta);
        }
        if(obstacles.length&&(pass===2||pass===5))projectEdges();
        for(let i=0;i<points.length;i++){
          const p=points[i];
          for(const obstacle of obstacles)if(obstacle.project(p,previous[i],skin))touch[i]=1;
          if(p.y<skin){p.y=skin;touch[i]=1}
        }
      }
      const settled=points.every((p,i)=>p.distanceToSquared(previous[i])<.04**2);
      quiet=settled?quiet+1:0;
      return quiet>=20;
    },
    bake(){
      o.drape=points.map(p=>delta.copy(p).sub(origin).applyQuaternion(inverse).toArray());
    },
  };
}

export function createSimulation(objects,world){
  const active=objects.filter(o=>o.visible!==false&&o.physics!=='off');
  const isSheet=o=>o.shape==='plane'&&o.physics==='cloth';
  const solids=active.filter(o=>!isSheet(o)),sheets=active.filter(isSheet);
  const fall=rigidBodies(solids);
  const obstacles=sheets.length?solids.map(o=>collider(o,world)):[];
  const fabrics=sheets.map(o=>cloth(o,obstacles));
  let elapsed=0,accumulator=0,done=!sheets.length&&!solids.some(o=>o.physics==='rigid');
  return {
    step(seconds){
      if(done)return true;
      accumulator+=Number.isFinite(seconds)?T.MathUtils.clamp(seconds,0,.1):0;
      if(accumulator<dt)return false;
      while(accumulator>=dt&&!done){
        accumulator-=dt;elapsed+=dt;
        const atRest=fall(elapsed);
        for(const box of obstacles)box.update();
        let settled=true;
        for(const sheet of fabrics)if(!sheet.step())settled=false;
        done=atRest&&(settled||elapsed>=5);
      }
      for(const sheet of fabrics)sheet.bake();
      return done;
    },
  };
}

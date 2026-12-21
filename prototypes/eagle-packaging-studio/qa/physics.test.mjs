import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../eagle-pose-studio/vendor/three.module.js';
import {createSimulation,drapeGeometry} from '../physics.js';
import {topology} from '../primitives.js';
import {slopeClearance} from '../slope.js';

const block=(id,patch={})=>({id,shape:'cube',x:0,y:0,z:0,w:92,h:90,d:92,...patch});
const fabric=(patch={})=>block('fabric',{shape:'plane',w:210,h:0,d:210,y:130,physics:'cloth',...patch});
const close=(a,b,eps=.0001)=>assert.ok(Math.abs(a-b)<eps,a+' differs from '+b);
function settle(sim){
  for(let i=0;i<480;i++)if(sim.step(1/60))return;
  assert.fail('Simulation did not settle');
}
function globalPoints(o){
  const q=new T.Quaternion().setFromEuler(new T.Euler(...[o.rx,o.ry,o.rz].map(v=>(v||0)*Math.PI/180),'YXZ'));
  return o.drape.map(p=>new T.Vector3(...p).applyQuaternion(q).add(new T.Vector3(o.x,o.y,o.z)));
}

function ramp(shape,grade){
  const o=block('ramp',{shape,w:300,h:shape==='plane'?0:90,d:270,y:shape==='plane'?90:0});
  o.vertices=topology(shape).vertices.map(([x,y,z])=>[x,
    shape==='plane'?grade*o.w*x:y*(1+grade*o.w*x/o.h),z]);
  return o;
}
function checkBase(o,point,normal){
  const q=new T.Quaternion().setFromEuler(new T.Euler(...[o.rx,o.ry,o.rz].map(a=>a*Math.PI/180),'YXZ'));
  for(const x of [-o.w/2,o.w/2])for(const z of [-o.d/2,o.d/2]){
    const corner=new T.Vector3(x,0,z).applyQuaternion(q).add(new T.Vector3(o.x,o.y,o.z));
    close(corner.sub(point).dot(normal),0);
  }
}
test('edited cube and plane use their local slope at the drop, preserving yaw',()=>{
  for(const shape of ['cube','plane']){
    const stand=ramp(shape,.22),before=structuredClone(stand);
    const o=block('product',{shape:'box',y:260,x:-63,z:15,ry:37,physics:'rigid',bounce:.25});
    settle(createSimulation([o,stand]));
    assert.deepEqual(stand,before);
    close(o.x,-63);close(o.z,15);close(o.ry,37);
    close(o.y,90+.22*o.x);
    checkBase(o,new T.Vector3(0,90,0),new T.Vector3(-.22,1,0));
    assert.equal(slopeClearance(o,stand),true);
    assert.equal(slopeClearance(stand,{...o,y:o.y-.5}),false);
    const landed=structuredClone(o);
    settle(createSimulation([stand,o]));
    for(const key of ['x','y','z','rx','ry','rz'])close(o[key],landed[key]);
  }
});

test('the local patch of a segmented block determines contact, including stacked cartons',()=>{
  const stand=block('stand',{shape:'block',w:360,h:100,d:200,segments:[3,1,2]});
  stand.vertices=topology(stand.shape,stand.segments).vertices.map(([x,y,z])=>
    [x,y*(x>.25?1.9:1+.72*x),z]);
  const lower=block('lower',{x:-110,y:170,w:75,d:63,h:32,ry:3,physics:'rigid',bounce:0});
  const upper=block('upper',{x:-110,y:300,w:36,d:42,h:28,ry:12,physics:'rigid',bounce:0});
  settle(createSimulation([upper,stand,lower]));
  const n=new T.Vector3(-.2,1,0).normalize(),point=new T.Vector3(0,100,0);
  checkBase(lower,point,n);
  checkBase(upper,point.clone().addScaledVector(n,lower.h),n);
  assert.equal(slopeClearance(lower,upper),true);
});

test('tilted and turned platforms support only their actual footprint',()=>{
  const stand=block('stand',{w:264,h:16,d:220,y:70,x:8,z:13,rx:-12,ry:61,rz:8});
  const o=block('product',{y:250,x:15,z:36,ry:-54,physics:'rigid'});
  const outside=block('outside',{x:325,y:250,physics:'rigid'});
  const q=new T.Quaternion().setFromEuler(new T.Euler(...[stand.rx,stand.ry,stand.rz].map(a=>a*Math.PI/180),'YXZ'));
  const normal=new T.Vector3(0,1,0).applyQuaternion(q);
  const point=new T.Vector3(stand.x,stand.y,stand.z).addScaledVector(normal,stand.h);
  settle(createSimulation([stand,o,outside]));
  close(o.ry,-54);checkBase(o,point,normal);
  close(outside.y,0);close(outside.x,325);
});

test('steep sloping surfaces accelerate a rigid body downhill, over the edge and onto the floor',()=>{
  const stand=ramp('plane',.85);stand.y=150;
  const o=block('product',{w:50,d:56,h:60,x:70,y:350,ry:17,physics:'rigid',bounce:0});
  const sim=createSimulation([o,stand]);
  let sliding=false;
  for(let i=0;i<480;i++){
    const done=sim.step(1/120);
    if(o.x<55&&o.x>-80){checkBase(o,new T.Vector3(0,150,0),new T.Vector3(-.85,1,0));sliding=true}
    if(done)break;
  }
  assert.ok(sliding);
  assert.ok(o.x<-170);
  close(o.y,0);close(o.z,0);close(o.ry,17);close(o.rx,0);close(o.rz,0);
  assert.equal(sim.step(1/60),true);
});

test('a long rebound sequence still leaves time to slide and settle level',()=>{
  const stand=ramp('plane',.7);
  Object.assign(stand,{y:165,ry:84});
  const o=block('item',{y:520,w:68,h:58,d:61,physics:'rigid',bounce:1,ry:156});
  settle(createSimulation([stand,o]));
  assert.ok(o.z>150);close(o.ry,156);
  close(o.y,0);close(o.rx,0);close(o.rz,0);
});

test('rigid free fall uses mm, fixed substeps, restitution and an eventual stop',()=>{
  for(const bounce of [0,.65,1]){
    const down=block('drop',{y:180,bounce,physics:'rigid'});
    const sim=createSimulation([down]);
    assert.equal(sim.step(0),false);
    assert.equal(sim.step(.1),false);
    close(down.y,180-9810*.1*.1/2);
    let jumped=false;
    for(let i=0;i<65;i++){
      const before=down.y;
      sim.step(1/120);
      if(down.y>before)jumped=true;
      assert.ok(down.y>=0);
    }
    assert.equal(jumped,bounce>0);
    settle(sim);close(down.y,0);
  }
});

test('rotated rigid stack, hidden objects, disabled colliders and static props',()=>{
  const lower=block('lower',{y:125,w:55,h:20,rx:32,ry:-56,physics:'rigid'});
  const upper=block('upper',{y:250,physics:'rigid',bounce:.5});
  const stand=block('stage',{shape:'podium',h:25});
  const off=block('off',{physics:'off'}),hidden=block('hidden',{y:222,physics:'rigid',visible:false});
  const initial=structuredClone([off,hidden,stand]);
  settle(createSimulation([upper,off,stand,lower,hidden]));
  assert.deepEqual([off,hidden,stand],initial);
  close(lower.y,EagleCollision.floor([stand,lower],lower.id)[1].y);
  close(upper.y,EagleCollision.floor([stand,lower,upper],upper.id)[2].y);
  assert.deepEqual(EagleCollision.pairs([upper,stand,lower]),[]);
});

test('cloth data is local to the rotated plane, refreshed per tick and carries UVs',()=>{
  const o=fabric({x:53,y:230,z:-75,rx:12,ry:42,rz:-8,
    vertices:[[-.5,12,-.5],[-.5,0,.5],[.5,0,.5],[.5,0,-.5]]});
  const sim=createSimulation([o]);
  sim.step(1/120);
  const start=o.drape;
  assert.equal(start.length,289);
  const q=new T.Quaternion().setFromEuler(new T.Euler(12*Math.PI/180,42*Math.PI/180,-8*Math.PI/180,'YXZ'));
  const corner=new T.Vector3(-105,12,-105).applyQuaternion(q).add(new T.Vector3(53,230,-75));
  const actual=globalPoints(o)[0];
  close(actual.x,corner.x);close(actual.z,corner.z);close(actual.y,corner.y-9810/120**2);
  sim.step(1/120);
  assert.notEqual(start,o.drape);
  settle(sim);
  assert.ok(globalPoints(o).every(p=>p.y>=0));
  assert.equal(o.y,230);
  const geometry=drapeGeometry(o);
  assert.equal(geometry.index.count,16*16*6);
  for(const name of ['position','normal','uv']){
    assert.equal(geometry.attributes[name].count,289);
    assert.ok(geometry.attributes[name].array.every(Number.isFinite));
  }
  assert.deepEqual(Array.from(geometry.attributes.uv.array.slice(0,2)),[0,1]);
  assert.deepEqual(Array.from(geometry.attributes.uv.array.slice(-2)),[1,0]);
  geometry.dispose();
});

test('cloth samples edits to the middle of a segmented plane before it falls',()=>{
  const o=fabric({segments:[2,1,2]});
  o.vertices=topology('plane',o.segments).vertices.map(([x,y,z])=>[x,x||z?0:31,z]);
  const sim=createSimulation([o]);
  sim.step(1/120);
  const points=globalPoints(o);
  close(points[144].y-points[0].y,31);
});

test('cloth wraps a rotated carton, preserves its top face and responds to stiffness',()=>{
  const results=[];
  for(const softness of [0,1]){
    const o=fabric({softness}),box=block('carton',{ry:32});
    settle(createSimulation([o,box]));
    const p=globalPoints(o);
    assert.ok(p[144].y>=90&&p[144].y<100);
    assert.ok(p.some(v=>v.y<30));
    assert.ok(p.every(v=>v.y>=0));
    for(const point of p){
      point.applyAxisAngle(new T.Vector3(0,1,0),-32*Math.PI/180);
      if(Math.abs(point.x)<46&&Math.abs(point.z)<46)assert.ok(point.y>=90);
    }
    results.push(p);
  }
  assert.ok(results[0].some((v,i)=>v.distanceTo(results[1][i])>5));
});

test('round colliders and thin elevated sheets stop a falling fabric',()=>{
  for(const shape of ['ball','podium','plane']){
    const o=fabric({y:330}),base=block('base',{shape});
    if(shape==='plane')Object.assign(base,{y:90,h:0,w:330,d:330});
    settle(createSimulation([o,base]));
    const points=globalPoints(o);
    assert.ok(Math.max(...points.map(p=>p.y))>=89);
    for(const p of points){
      assert.ok(p.y>=0);
      if(shape==='ball')assert.ok((p.x/46)**2+((p.y-45)/45)**2+(p.z/46)**2>=.9999);
      if(shape==='podium'&&Math.hypot(p.x,p.z)<46)assert.ok(p.y>=90);
      if(shape==='plane')assert.ok(p.y>=90);
    }
  }
});

test('imported model uses actual mesh bounds, and disabled colliders are ignored',()=>{
  const group=new T.Group(),mesh=new T.Mesh(new T.BoxGeometry(260,100,260));
  mesh.position.y=50;group.add(mesh);
  const o=fabric(),model=block('mesh',{shape:'model',h:12});
  settle(createSimulation([o,model],{model:()=>group}));
  assert.ok(globalPoints(o).every(p=>p.y>=100&&p.y<102));
  model.physics='off';
  settle(createSimulation([o,model]));
  assert.ok(globalPoints(o).every(p=>p.y>0&&p.y<2));
  mesh.geometry.dispose();mesh.material.dispose();
});

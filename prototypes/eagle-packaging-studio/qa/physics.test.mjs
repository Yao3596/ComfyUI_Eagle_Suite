import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../eagle-pose-studio/vendor/three.module.js';
import {createSimulation,drapeGeometry} from '../physics.js';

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

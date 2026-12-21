import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isStand,standObjects} from '../stand-import.js';

const design=(detail={},id='stand')=>({id,params:{l:80,h:60,thickness:3,detail}});
const blank=async()=>'';
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' ≠ '+b);
const rect=(l=0,t=0,r=1,b=1)=>[[l,t],[r,t],[r,b],[l,b]];
function footprint(ring,w,h){
  const x=ring.map(p=>p[0]*w),y=ring.map(p=>p[1]*h);
  return [Math.min(...x),Math.min(...y),Math.max(...x),Math.max(...y)];
}
function checkRing(o){
  for(const r of [o.plate.outer,...o.plate.holes]){
    assert.ok(r.length>=3);
    for(const [i,p] of r.entries()){
      assert.ok(p.every(x=>Number.isFinite(x)&&x>=0&&x<=1));
      assert.notDeepEqual(p,r[(i+1)%r.length]);
    }
  }
}

test('three custom inserts keep their own transformed slots, tip profiles and full print area',async()=>{
  const outline={outer:[[0,0],[1,0],[1,1],[.75,1],[.75,.82],[.68,.82],[.68,1],[0,1]],
    holes:[rect(.2,.2,.3,.4)]};
  const piece={outline,legs:1,feet:[{x:2,width:12,tip:[[1,0],[.1,0],[0,.2]]}],
    slotAngle:90,yaw:90,autoDepth:false,tabLength:3,clearance:.2};
  const s=design({...piece,baseW:120,baseD:70,baseT:5,baseYaw:90,baseShape:'rect',
    slotX:-28,slotZ:4,x:1,y:2,z:3,layerNames:{front:'测试主板'},inserts:[
      {...piece,id:'insert3',slotX:0,width:60,height:40,thickness:2},
      {...piece,id:'insert1',slotX:28,width:64,height:48,thickness:4}
    ]});
  const before=structuredClone(s),calls=[];
  const result=await standObjects(s,async(id,w,h,back=false)=>{
    calls.push([id,w,h,back]);
    return back?(id==='front'?'back':''):id;
  });
  assert.deepEqual(s,before);
  assert.deepEqual(result.map(o=>o.shape),['panel','panel','panel','block']);
  assert.deepEqual(result.map(o=>o.image),['front','insert3','insert1','base']);
  const [front,insert,other,base]=result;
  assert.equal(front.faces.back,'back');
  assert.equal(insert.faces,undefined);
  assert.deepEqual(calls.filter(c=>!c[3]).map(c=>c.slice(0,3)),
    [['front',80,63],['insert3',60,43],['insert1',64,51],['base',120,70]]);
  assert.equal(calls.length,8);
  assert.equal(front.name,'立牌 · 测试主板');
  near(front.x,7);near(front.y,4);near(front.z,27);
  assert.equal(front.ry,180);
  assert.equal(base.ry,90);
  assert.deepEqual([base.w,base.h,base.d],[120,5,70]);
  for(const o of result)checkRing(o);
  for(const o of [front,insert,other]){
    assert.equal(o.plate.holes.length,1);
    near(o.plate.holes[0][0][1],.2*(o.h-3)/o.h);
    assert.ok(o.plate.outer.some(([u,v])=>Math.abs(u*o.w-(o.w/2-4))<1e-8&&Math.abs(v*o.h-(o.h-.6))<1e-8));
  }
  assert.equal(base.plate.holes.length,3);
  for(const [i,slot] of base.plate.holes.entries()){
    const [l,t,r,b]=footprint(slot,base.w,base.d);
    near(r-l,[3.2,2.2,4.2][i]);near(b-t,12.2);
    near((l+r)/2,60+[-28,0,28][i]);
    near((t+b)/2,35+[4,0,0][i]-2);
  }
});

test('reuses original slots and seats asymmetrical feet at their centres',async()=>{
  const baseOutline={outer:rect(),holes:[rect(.34,.45,.5,.55),rect(.54,.45,.7,.55)]};
  const [o,base]=await standObjects(design({baseW:100,baseD:50,baseOutline,legs:2,feet:[{x:-7,width:10},{x:13,width:10}],
    slotMethod:'existing',slotRefs:[0,1],slotX:20,slotZ:-4}),blank);
  near(o.x,-1);near(o.z,0);
  assert.equal(base.plate.holes.length,2);
  assert.equal(o.h,64);assert.equal(o.y,0);
  const [,duplicate]=await standObjects(design({baseOutline,legs:1,slotMethod:'pending'}),blank);
  assert.equal(duplicate.plate.holes.length,2);
});

test('presets support rectangular, arched and cloud inserts plus circle, oval and rounded bases',async()=>{
  const [cloud,oval]=await standObjects(design(),blank);
  assert.ok(cloud.plate.outer.length>100);
  assert.equal(cloud.plate.holes.length,1);
  assert.equal(oval.plate.holes.length,2);
  const [arch,circle]=await standObjects(design({shape:'arch',hole:false,roundEnds:true,tabRadius:1,baseT:6,
    baseShape:'circle',baseW:90,baseD:50,legWidth:12,clearance:.25}),blank);
  assert.equal(arch.h,66);assert.equal(arch.plate.holes.length,0);
  assert.equal(circle.d,90);
  const [l,t,r,b]=footprint(circle.plate.holes[0],90,90);
  near(b-t,3.25);near(r-l,12.25+3.25);
  const [front,rounded]=await standObjects(design({shape:'rect',frontRadius:0,legs:0,baseShape:'round'}),blank);
  assert.deepEqual(front.plate.outer,rect());
  assert.equal(front.y,4);assert.equal(front.h,60);assert.equal(rounded.plate.holes.length,0);
  for(const o of [cloud,oval,arch,circle,front,rounded])checkRing(o);
});

test('transparent unprinted plates have linked or independent optics',async()=>{
  const detail={transmission:60,frost:6,tint:'#ABCDEF',edgePolish:74,baseTransmission:43,
    baseTint:'#123456',baseFrost:29,baseEdgePolish:15};
  const [front,linked]=await standObjects(design(detail),blank);
  assert.equal(front.image,'');
  assert.deepEqual(front.plastic,{type:'acrylic',light:60,haze:6,polish:74,ink:100});
  assert.equal(front.paper,'#ABCDEF');assert.equal(linked.paper,front.paper);
  assert.deepEqual(linked.plastic,front.plastic);
  const [,base]=await standObjects(design({...detail,linkMaterial:false}),blank);
  assert.equal(base.paper,'#123456');
  assert.deepEqual(base.plastic,{type:'acrylic',light:43,haze:29,polish:15,ink:100});
});

test('collectible stocks and transparent cards retain holes, measured thickness and ink coverage',async()=>{
  const s=design({collectStock:'milk',count:1,holeW:4,inkCoverage:42},'clearCard');
  s.params.thickness=.38;
  const [card]=await standObjects(s,blank);
  assert.equal(card.d,.38);
  assert.equal(card.plate.holes.length,1);
  assert.deepEqual(card.plastic,{type:'acrylic',light:63,haze:35,polish:40,ink:42});
  assert.equal(isStand(design({},'coaster')),false);
  assert.equal(isStand(design({substrate:'paper'},'shikishi')),false);
  assert.equal(isStand(design({},'box')),false);
  for(const id of ['acrylicBlock','shikishi','coaster']){
    const s=design({collectStock:'clear',substrate:'acrylic'},id);
    assert.ok(isStand(s));
    const [o]=await standObjects(s,blank);
    checkRing(o);
    assert.equal(o.shape,id==='coaster'?'block':'panel');
  }
});

test('pending feet and conflicting slots are never cut twice',async()=>{
  const [front,base]=await standObjects(design({pendingFeet:true}),blank);
  assert.equal(front.h,60);
  assert.equal(base.plate.holes.length,0);
  const [,conflict]=await standObjects(design({baseShape:'rect',baseW:60,slotX:20}),blank);
  assert.equal(conflict.plate.holes.length,0);
});

test('invalid contours and excess parts fail before image decode',async()=>{
  const bad=[
    {outline:{outer:rect().slice(0,2)}},
    {outline:{outer:rect(0,0,1.1,1)}},
    {outline:{outer:[[0,0],[.5,1],[1,0],[0,.5]]}},
    {outline:{outer:rect(),holes:[rect(.2,.2,.6,.6),rect(.5,.5,.7,.7)]}},
    {outline:{outer:Array(4097).fill([0,1])}},
    {baseOutline:{outer:rect(),holes:Array(97).fill(rect())}},
    {inserts:Array(6).fill({})},
    {inserts:[{id:'front',width:1,height:1,thickness:1}]}
  ];
  let called=false;
  for(const d of bad)await assert.rejects(standObjects(design(d),async()=>{called=true}),/无效/);
  assert.equal(called,false);
});

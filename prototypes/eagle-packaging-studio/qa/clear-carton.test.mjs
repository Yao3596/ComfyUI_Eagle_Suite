import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../eagle-pose-studio/vendor/three.module.js';
import {isClearCarton,clearCarton,validateCarton,buildClearCarton} from '../clear-carton.js';

const box=()=>({shape:'box',w:104,h:128,d:72,name:'折叠盒 · 1',paper:'#c99d6c',
  image:'opaque blank',faces:{top:'opaque blank'}});
const blank=async()=>'';
const showcase=()=>({id:'hangShowcase',params:{tuck:24,glue:13,thickness:.65},stock:'kraft',
  clearCarton:{inside:'jade'},partMaterials:Object.fromEntries(
    ['cover','coverTop','coverLeft','coverRight','coverRear'].map(id=>[id,{stock:'pet'}]))});
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-4,a+' != '+b);
function build(o){
  const group=new T.Group();
  buildClearCarton(group,o,{
    mesh(parent,geo,mat,x,y,z){
      const m=new T.Mesh(geo,mat);m.position.set(x,y,z);parent.add(m);return m;
    },
    art(face){
      assert.ok(face==='front'?o.image:o.faces[face],'blank panels must not generate fallback art');
      return new T.MeshStandardMaterial({name:face});
    },
    plastic(p,edge){
      return new T.MeshStandardMaterial({name:p.plastic.type+(edge?'-edge':''),transparent:true,color:p.paper});
    }
  });
  group.updateMatrixWorld(true);
  return group;
}
const rays=(g,x,y)=>new T.Raycaster(new T.Vector3(x,y,1000),new T.Vector3(0,0,-1))
  .intersectObject(g,true).map(hit=>hit.object.name);

test('ordinary paper cartons stay on the existing importer',async()=>{
  const state={id:'tuck',stock:'white'},o=box();
  assert.equal(isClearCarton(state),false);
  assert.equal(await clearCarton(state,o,blank),null);
  assert.deepEqual(o,box());
  assert.ok(isClearCarton({id:'hangShowcase',stock:'kraft'}));
  assert.ok(isClearCarton({id:'tuck',stock:'pvc'}));
});

test('the PET case, sloped tray, and double card share one hanging display envelope',async()=>{
  const o=await clearCarton(showcase(),box(),blank);
  assert.equal(o.h,157);
  assert.equal(o.carton.kind,'hangShowcase');
  assert.deepEqual(o.plastic,{type:'pet',light:98,haze:1,ink:100,polish:96});
  assert.equal(o.paper,'#e0f3ff');
  assert.equal(o.image,'');
  assert.deepEqual(o.faces,{});
  assert.deepEqual(validateCarton(JSON.parse(JSON.stringify(o.carton))),o.carton);
  const g=build(o),bounds=new T.Box3().setFromObject(g,true);
  close(bounds.min.distanceTo(new T.Vector3(-52,0,-36)),0);
  close(bounds.max.distanceTo(new T.Vector3(52,157,36)),0);
  const cover=g.getObjectByName('cover');
  assert.equal(cover.castShadow,false);
  assert.deepEqual(cover.material.map(m=>m.name),['pet','pet-edge']);
  close(cover.geometry.parameters.options.depth,.3);
  close(new T.Box3().setFromObject(cover,true).max.x,52-.65-.099);
  const front=g.getObjectByName('front');
  assert.equal(front.material.color.getHexString(),'c99d6c');
  assert.equal(front.castShadow,true);
  close(new T.Box3().setFromObject(front,true).max.y,24);
  assert.ok(g.getObjectByName('right').geometry.attributes.position.count>front.geometry.attributes.position.count);
  assert.ok(g.getObjectByName('contents'));
  assert.deepEqual(rays(g,0,142.5),[],'the Euro slot must pass through both pieces of card');
  assert.ok(rays(g,23,142.5).includes('liner'));
  assert.ok(rays(g,0,90).includes('cover'));
  const open=build({...o,open:100});
  assert.ok(new T.Box3().setFromObject(open.getObjectByName('cover')).min.y>o.h);
});

test('each panel keeps its own ink artwork, tint, and opacity',async()=>{
  const s=showcase();
  s.clearCarton={inside:'none',ink:85,haze:3};
  s.partMaterials.coverLeft={stock:'pvc',clearCarton:{dye:100,color:'#ff6411',ink:42}};
  const labels=['right','left','coverLeft','cover','front','liner'];
  const o=await clearCarton(s,box(),async(id,w,h,back,fill)=>{
    assert.ok(w>0&&h>0);assert.ok(!fill&&!back);
    return labels.includes(id)?'art-'+id:'';
  });
  assert.equal(o.image,'art-front');
  assert.equal(o.faces.side,'art-right');
  assert.equal(o.faces.left,'art-left');
  assert.equal(o.faces.liner,'art-liner');
  assert.equal(o.faces.cover,'art-cover');
  const local=o.carton.panels.coverLeft;
  assert.equal(local.paper,'#ff6411');
  assert.equal(local.plastic.haze,3);
  close(local.plastic.light,92*.28);
  const g=build(o);
  assert.equal(g.getObjectByName('coverLeft').material[0].name,'pvc');
  close(g.getObjectByName('coverLeft-ink').material.opacity,.42);
  close(g.getObjectByName('cover-ink').material.opacity,.85);
  assert.ok(!g.getObjectByName('contents'));
  assert.deepEqual(rays(g,0,142.5),[],'the print must not bridge the slot');
  for(const id of labels){
    const m=g.getObjectByName(id+'-ink');
    assert.ok(m.material.transparent);
    assert.ok(m.geometry.attributes.uv.array.every(x=>x>=-1e-5&&x<=1.00001));
  }
});

test('PVC panes have thickness and a hinged lid, and paper overrides stay opaque',async()=>{
  const o=await clearCarton({id:'tuck',stock:'pvc',params:{thickness:.4},
    clearCarton:{inside:'amber'},partMaterials:{left:{stock:'white'}}},box(),blank);
  assert.equal(o.plastic.type,'pvc');
  assert.equal(o.plastic.light,92);
  assert.equal(o.paper,'#d2e7ed');
  const g=build(o);
  for(const id of ['front','back','right','bottom','top']){
    const m=g.getObjectByName(id);
    assert.ok(m.material[0].transparent&&!m.castShadow);
    close(m.geometry.parameters.options.depth,.4);
  }
  assert.ok(!g.getObjectByName('left').material.transparent);
  assert.equal(g.getObjectByName('contents').material[0].color.getHexString(),'b04c1c');
  const opened=build({...o,open:100});
  assert.ok(new T.Box3().setFromObject(opened.getObjectByName('top')).max.y>o.h+50);
});

test('a glazed window cuts only the front and does not make the rest of the box clear',async()=>{
  for(const shape of ['rect','round','oval','diamond']){
    const o=await clearCarton({id:'window0005',stock:'kraft',clearCarton:{film:'frost',inside:'none'},
      params:{detail:{closure:{window:shape,winWidth:60,winHeight:50}}}},box(),blank);
    const g=build(o);
    const center=rays(g,0,60);
    assert.ok(center.includes('window')&&!center.includes('front'));
    assert.ok(rays(g,45,60).includes('front'));
    assert.ok(g.getObjectByName('window').material.transparent);
    assert.ok(!g.getObjectByName('back').material.transparent);
  }
});

test('stored settings only restore known fields and bounded dimensions',()=>{
  assert.equal(validateCarton({kind:'arbitrary'}),null);
  const c=validateCarton({kind:'hangShowcase',header:Infinity,lip:-8,gauge:900,inside:'invalid',
    panels:{unknown:{paper:'#123abc'},front:{paper:'invalid'},cover:{paper:'#abcdef',
      arbitrary:true,plastic:{type:'pet',light:200,haze:-50}}}});
  assert.equal(c.header,29);assert.equal(c.gauge,1);assert.equal(c.inside,'none');
  assert.deepEqual(Object.keys(c.panels),['cover']);
  assert.deepEqual(c.panels.cover,{paper:'#abcdef',plastic:{type:'pet',light:100,haze:0,ink:100,polish:96}});
  const g=build({...box(),h:5,d:5,w:5,carton:c,plastic:c.panels.cover.plastic});
  g.traverse(m=>{
    if(m.isMesh)assert.ok(m.geometry.attributes.position.array.every(Number.isFinite));
  });
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../eagle-pose-studio/vendor/three.module.js';
import {buildPackage} from '../packages.js';

const sizes={box:[90,148,54],lid:[110,70,85],sleeve:[108,80,56],
  cylinder:[65,102,65],bottle:[55,138,55],pouch:[98,145,50]};

function build(shape,open,[w,h,d]=sizes[shape]){
  const root=new T.Group();
  const material=()=>new T.MeshStandardMaterial();
  buildPackage(root,{shape,w,h,d,open,ink:'#a4461d'},{
    base:material(),trim:material(),art:material,
    mesh(parent,geo,mat,x,y,z){
      const obj=new T.Mesh(geo,mat);
      obj.position.set(x,y,z);parent.add(obj);return obj;
    }
  });
  root.updateMatrixWorld();
  return root;
}

test('closed packages sit on the floor and respect the requested envelope',()=>{
  for(const [shape,[w,h,d]] of Object.entries(sizes)){
    const b=new T.Box3().setFromObject(build(shape,0),true);
    assert.ok(b.min.distanceTo(new T.Vector3(-w/2,0,-d/2))<1e-4,shape);
    assert.ok(b.max.distanceTo(new T.Vector3(w/2,h,d/2))<1e-4,shape);
  }
});

// Separating axes of two oriented boxes. Surface contact is intentional,
// but a positive overlap in all axes indicates intersecting cardboard.
function panel(m){
  const axes=[0,1,2].map(i=>new T.Vector3().setFromMatrixColumn(m.matrixWorld,i));
  const {width,height,depth}=m.geometry.parameters;
  const half=[width/2,height/2,depth/2];
  return {
    axes,center:m.getWorldPosition(new T.Vector3()),
    radius:n=>axes.reduce((sum,v,i)=>sum+half[i]*Math.abs(v.dot(n)),0)
  };
}
function overlap(a,b){
  const delta=b.center.clone().sub(a.center);
  const cross=a.axes.flatMap(u=>b.axes.map(v=>u.clone().cross(v)));
  return [...a.axes,...b.axes,...cross].every(n=>n.lengthSq()<1e-10||
    a.radius(n)+b.radius(n)-Math.abs(delta.dot(n))>1e-6);
}
test('tuck, dust flaps, drawer and lid clear adjacent panels during opening',()=>{
  for(const shape of ['box','lid','sleeve']){
    for(const size of [sizes[shape],[5,5,5],[15,120,260],[250,10,8]]){
      for(const open of [0,1,3,6,10,15,20,30,40,54,55,62,75,90,100]){
        const panels=[];
        build(shape,open,size).traverse(m=>{if(m.isMesh)panels.push(panel(m))});
        panels.forEach((p,i)=>panels.slice(0,i).forEach((q,j)=>{
          assert.ok(!overlap(p,q),[shape,size,open,i,j].join(' '));
        }));
      }
    }
  }
});

test('the label shares the surface with the body and never enters the bottom rim',()=>{
  for(const open of [0,54,100])for(const shape of ['cylinder','bottle','pouch']){
    const root=build(shape,open),printed=root.children.filter(m=>Array.isArray(m.material));
    assert.equal(printed.length,1);
    const g=printed[0].geometry;
    let index=0;
    for(const group of g.groups){
      assert.equal(group.start,index);
      index+=group.count;
    }
    assert.equal(index,g.index.count);
    if(shape==='pouch')continue;
    const front=g.groups.find(group=>group.materialIndex===1);
    for(let i=front.start;i<front.start+front.count;i++){
      const vertex=g.index.getX(i),u=g.attributes.uv.getX(vertex);
      assert.ok(u>=-1e-6&&u<=1.000001);
      assert.ok(g.attributes.position.getZ(vertex)>0);
    }
    if(shape==='cylinder'){
      const b=new T.Box3().setFromObject(printed[0],true);
      assert.ok(Math.abs(b.min.y-sizes.cylinder[1]*.026)<1e-4);
    }
  }
});

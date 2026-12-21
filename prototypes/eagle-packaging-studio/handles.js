import {Vector3} from '../eagle-pose-studio/vendor/three.module.js';
import {center,deform} from './submesh.js';
const round=x=>Math.round(x*10)/10;
const dim=['w','h','d'];
function frameOf(world,o,mode,chosen,i,sign){
  const edit=mode!=='object',m=world.model(o.id);
  const mid=edit?new Vector3(...center(o,mode,chosen)):new Vector3(0,o.h/2,0);
  const origin=m.localToWorld(mid),axis=new Vector3().setComponent(i,sign).applyQuaternion(m.quaternion);
  const a=world.project(origin),b=world.project(origin.clone().addScaledVector(axis,10));
  const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
  const u=length<.65?[.707*sign,.707*sign]:[dx/length,dy/length];
  const edge=edit?32:Math.max(20,Math.hypot(...world.project(origin.clone().addScaledVector(axis,o[dim[i]]/2)).slice(0,2).map((x,j)=>x-a[j]))+6);
  return {axis,u,a,edge,scale:Math.max(.38,length/10)};
}
export function handles(world,o,mode,chosen,tool){
  const edit=mode!=='object';
  if(!o.visible||(edit&&!chosen.length)||(!edit&&!['select','size'].includes(tool)))return '';
  let svg='',html='';
  const used=[];
  // The Y handle always belongs to the top. The object's base is its pivot.
  for(const i of [0,1,2])for(const sign of edit||i===1?[1]:[1,-1]){
    if(!edit&&!o[dim[i]])continue;
    const {a,u,edge}=frameOf(world,o,mode,chosen,i,sign);
    if(a[2]<-1||a[2]>1)continue;
    let x=a[0]+u[0]*edge,y=a[1]+u[1]*edge;
    for(let k=0;k<6&&used.some(p=>Math.hypot(p[0]-x,p[1]-y)<19);k++){x-=u[1]*10;y+=u[0]*10}
    used.push([x,y]);
    const color=['#ed5758','#1db074','#2d83ee'][i],axis='XYZ'[i];
    if(edit||tool==='size')svg+=`<line x1="${a[0]}" y1="${a[1]}" x2="${x}" y2="${y}" stroke="${color}" stroke-width="1.4" stroke-dasharray="4,3"/>`;
    const label=(edit?'沿':'调整')+axis+(edit?' 轴移动':(' 轴尺寸 · '+o[dim[i]]+' mm'));
    html+=`<button data-handle="${i},${sign}" class="dimension ${sign<0?'minor':''}" title="${label}" aria-label="${label}" style="left:${x}px;top:${y}px;--axis:${color}">${sign>0?axis:''}</button>`;
  }
  return (svg?'<svg class="axisLines" width="100%" height="100%">'+svg+'</svg>':'')+html;
}
export function startHandle(world,o,mode,chosen,value){
  const [i,sign]=value.split(',').map(Number),{axis,u,scale}=frameOf(world,o,mode,chosen,i,sign);
  const base={...o},k=dim[i];
  return function(dx,dy,shift,alt){
    let delta=round((dx*u[0]+dy*u[1])/scale);
    if(mode!=='object'){
      o.vertices=deform(base,mode,chosen,[0,1,2].map(n=>n===i?delta*sign:0));
      return 'XYZ'[i]+'  '+round(delta*sign)+' mm';
    }
    const min=['panel','model','block'].includes(o.shape)?.1:5;
    let size=Math.min(1200,Math.max(min,round(base[k]+delta*(alt?2:1))));
    for(const d of dim)o[d]=d===k?size:shift&&base[d]?Math.min(1200,Math.max(min,round(base[d]*size/base[k]))):base[d];
    if(k==='h'&&!alt){
      Object.assign(o,{x:base.x,y:base.y,z:base.z});
      return 'Y  '+round(size)+' mm';
    }
    const offset=axis.clone().multiplyScalar(alt?0:(size-base[k])/2);
    offset.addScaledVector(new Vector3(0,1,0).applyQuaternion(world.model(o.id).quaternion),(base.h-o.h)/2);
    o.x=round(base.x+offset.x);o.z=round(base.z+offset.z);o.y=Math.max(0,round(base.y+offset.y));
    return 'XYZ'[i]+'  '+round(size)+' mm';
  };
}

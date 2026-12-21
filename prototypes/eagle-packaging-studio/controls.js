import {lightVector,setLightAxis} from './light-gizmo.js';

const $=s=>document.querySelector(s);
const axis=['x','y','z'], round=n=>Math.round(n*10)/10;
export const lampTypes={point:'点光',area:'面光',spot:'聚光',directional:'平行射光'};
export const baseOptics={distance:688,focus:688,aperture:4,dof:false,roll:0};
const limited=(n,a,b,d)=>Number.isFinite(n)?Math.max(a,Math.min(b,n)):d;
export function optics(c){
  return {roll:limited(c?.roll,-180,180,0),distance:limited(c?.distance,100,4000,688),focus:limited(c?.focus,10,8000,688),
    aperture:limited(c?.aperture,1,22,4),dof:c?.dof===true};
}
export function cleanLamps(raw){
  const lamps=[];
  if(Array.isArray(raw))for(const item of raw.slice(0,6)){
    if(!item||!Object.hasOwn(lampTypes,item.type)||!/^lamp\d{1,8}$/.test(item.id)||lamps.some(l=>l.id===item.id))continue;
    const l={id:item.id,type:item.type,name:lampTypes[item.type],color:/^#[0-9a-f]{6}$/i.test(item.color)?item.color:'#ffffff',
      enabled:item.enabled!==false,power:limited(item.power,0,200,85),angle:limited(item.angle,1,89,32),
      width:limited(item.width,10,2000,160),height:limited(item.height,10,2000,110)};
    for(const a of axis)for(const p of [a,'t'+a])l[p]=limited(item[p],-2000,2000,0);
    lamps.push(l);
  }
  return lamps;
}
export function addLamp(state,o,type){
  const lights=state.light.extras||=[];
  if(lights.length>=6)throw Error('最多可添加 6 盏辅助灯。');
  const n=state.lampSerial=Math.max(state.lampSerial||0,...lights.map(l=>Number(l.id.slice(4))))+1;
  const a=(n*113-56)*Math.PI/180,tx=o.x,ty=o.y+o.h/2,tz=o.z;
  const [l]=cleanLamps([{id:'lamp'+n,type,tx,ty,tz,x:round(tx+Math.sin(a)*240),y:round(ty+180),z:round(tz+Math.cos(a)*240)}]);
  lights.push(l);return l.id;
}
const direction=()=>'<div class="cols">'+axis.map(k=>`<label class="field ${k}"><span>${k.toUpperCase()}</span><input type="number" data-lamp-axis="${k}" aria-label="主光方向 ${k.toUpperCase()}" min="${k==='y'?8.7:-99.6}" max="${k==='y'?100:99.6}" step="0.1"></label>`).join('')+'</div>';
export function lampsPanel(light,selected,base,{section,action,btns,range,line}){
  const extras=light.extras||[];
  const selector=line('当前灯光',`<select id="activeLight" aria-label="当前灯光"><option value="">主光 · 摄影棚</option>${extras.map((l,i)=>`<option value="${l.id}" ${l===selected?'selected':''}>${i+1} · ${lampTypes[l.type]}${l.enabled?'':'（关闭）'}</option>`).join('')}</select>`);
  const header=section('场景灯光',selector+'<div class="light-add">'+Object.entries(lampTypes).map(([k,v])=>`<button data-add-light="${k}" ${extras.length>=6?'disabled':''}>＋${v}</button>`).join('')+'</div>',`<span class="sm">辅助 ${extras.length}/6</span>`);
  if(!selected)return header+section('主光方向',direction()+'<p class="note">拖动视图中的太阳或 XYZ 手柄。方向向量会自动归一化。</p>','<span class="sm">%</span>')+base;
  const xyz=prefix=>'<div class="cols">'+axis.map(k=>`<label class="field ${k}"><span>${k.toUpperCase()}</span><input type="number" data-field="${prefix+k}" aria-label="${prefix?'目标':'灯位'} ${k.toUpperCase()}" step="0.1" min="-2000" max="2000" value="${round(selected[prefix+k])}"></label>`).join('')+'</div>';
  const kind=selected.type;
  return header+section(lampTypes[kind],range('强度','power',0,200,'%')+line('灯光颜色',`<input type="color" data-field="color" value="${selected.color}">`)+
    (kind==='area'?range('发光宽度','width',10,2000,'mm')+range('发光高度','height',10,2000,'mm'):'')+
    (kind==='spot'?range('光束半角','angle',1,89,'°'):'')+
    btns(action('toggleLamp',selected.enabled?'关闭此灯':'开启此灯'),action('removeLamp','删除灯光','trash')))+
    section('灯位',xyz(''),'<span class="sm">mm</span>')+
    (kind==='point'?'':section('照射目标',xyz('t')+btns(action('aimLamp','对准所选物体','focus')),'<span class="sm">mm</span>'))+
    section('提示','<p class="note">拖动灯光图标或坐标轴调节位置。只有主光投射阴影。面光用四个发光点近似。</p>');
}
export function syncDirection(light){
  const vector=lightVector(light);
  document.querySelectorAll('[data-lamp-axis]').forEach(el=>{el.value=round(vector[el.dataset.lampAxis])});
}
export function editDirection(light,el){
  if(Number.isFinite(el.valueAsNumber)){
    const next=setLightAxis(light,el.dataset.lampAxis,Math.max(+el.min,Math.min(+el.max,el.valueAsNumber)));
    Object.assign(light,next,{preset:''});
  }
  syncDirection(light);
}

export function checkSize(w,h){
  return [w,h].every(n=>Number.isInteger(n)&&n>=64&&n<=8192)&&w*h<=33554432;
}
export function customSize(state,locked,popup,commit){
  popup('自定义输出尺寸',`<div id="sizeEditor">
    <div class="size-row"><label class="field"><span>宽 px</span><input id="customWidth" type="number" min="64" max="8192" step="1" value="${state.width}"></label>
    <button id="exchange" title="交换宽高">⇄</button><label class="field"><span>高 px</span><input id="customHeight" type="number" min="64" max="8192" step="1" value="${state.height}"></label></div>
    <div class="row"><span>锁定宽高比</span><button class="switch" id="ratioLock" aria-pressed="${locked}"></button><div class="grow"></div><span class="mono" id="sizeInfo"></span></div>
    <div class="size-ratios">${[[1024,1024],[1536,1024],[1024,1536],[1920,1080],[1080,1920]].map(([w,h],i)=>`<button data-dims="${w},${h}" title="${w} × ${h}">${['1∶1','3∶2','2∶3','16∶9','9∶16'][i]}</button>`).join('')}</div>
    <p class="note" id="sizeLimits">单边 64–8192 px，最多 33,554,432 像素。预览、当前帧和帧序列共用画幅。大尺寸导出需要更多显存。</p>
    <div class="row buttons"><button data-act="close">取消</button><button class="primary" id="sizeApply">应用尺寸</button></div>
  </div>`);
  const w=$('#customWidth'),h=$('#customHeight'),save=$('#sizeApply'),lock=$('#ratioLock');
  let ratio=state.width/state.height;
  function refresh(){
    const a=w.valueAsNumber,b=h.valueAsNumber;
    save.disabled=!checkSize(a,b);
    $('#sizeLimits').classList.toggle('invalid',save.disabled);
    $('#sizeInfo').textContent=save.disabled?'请检查尺寸':(a*b/1e6).toFixed(2)+' MP';
    lock.disabled=save.disabled;$('#exchange').disabled=save.disabled;
  }
  function set(a,b){w.value=a;h.value=b;ratio=a/b;refresh()}
  $('#exchange').onclick=()=>set(+h.value,+w.value);
  lock.onclick=()=>{locked=!locked;ratio=+w.value/+h.value;lock.setAttribute('aria-pressed',locked)};
  $('#sizeEditor').querySelectorAll('[data-dims]').forEach(b=>b.onclick=()=>set(...b.dataset.dims.split(',').map(Number)));
  w.oninput=()=>{if(locked&&w.value)h.value=Math.round(+w.value/ratio);refresh()};
  h.oninput=()=>{if(locked&&h.value)w.value=Math.round(+h.value*ratio);refresh()};
  save.onclick=()=>{if(checkSize(+w.value,+h.value))commit(+w.value,+h.value,locked)};
  $('#sizeEditor').onkeydown=e=>{if(e.key==='Enter'&&e.target.matches('input')){e.preventDefault();save.click()}};
  refresh();w.focus();w.select();
}
export const shortcuts=[
  ['V / E 或 W / R / T','选择、移动、旋转、尺寸'],['1 / 2 / 3 / 4','物体、点、边、面'],
  ['F / G / L / M','适配、网格、标签、专注'],['[ / ] / P','折叠左栏、右栏、输出预览'],
  ['C / H / A','相机、灯光、动画'],['K / 空格','记录关键帧、播放或暂停动画'],
  ['U / O','自定义输出尺寸、查看输出'],['Ctrl + Enter','应用到节点'],['Ctrl + S / D','保存工程、复制所选'],
  ['Ctrl + Z / Y','撤销、重做'],['Esc / ?','退出专注、快捷键帮助']
];
export const helpKeys=()=>'<div class="key-list">'+shortcuts.map(([k,n])=>`<kbd>${k}</kbd><span>${n}</span>`).join('')+'</div>';

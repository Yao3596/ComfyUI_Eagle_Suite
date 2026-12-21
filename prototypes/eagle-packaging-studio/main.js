import {baseOptics,optics,cleanLamps,addLamp,lampsPanel,syncDirection,editDirection,checkSize,customSize,helpKeys} from './controls.js';
import {outputPlan,outputPixels,outputHTML} from './sizing.js';
import {assignIDs,restorePhysics,tagPanel,imageData} from './object-tags.js';
import {createSimulation} from './physics.js';
import {primitiveNames,primitiveDims,primitiveIcon,segmentsFor,MAX_SEGMENTS} from './primitives.js';
import {parts,center,deform,pickPart,resegment} from './submesh.js';
import {wrapAngle,panCamera,readPivot,followTransform} from './spatial.js';
import {slopeClearance} from './slope.js';
import {handles,startHandle} from './handles.js';
import {makeMotion,validMotion} from './motion.js';
import {readModel,prepareModel,releaseModel} from './import3d.js';
import {fromFile,fromShot,asImage} from './packaging-import.js';
import {embedded,rpc,connectNode} from './node-link.js';
import {setupSplitters} from './splitters.js';
import {openConnection,layoutPreference} from '../../web/packaging/connection.js';
import {texturesReady} from './textures.js';
import './collision.js';
import './artwork.js';
import {assetIcon} from './assets.js';
import {makeWorld} from './world.js';
import {cleanPlate,cleanPlastic,plasticNames} from './transparent.js';
import {validateCarton} from './clear-carton.js';
import {icon} from './icons.js';
import {makeZip} from './pack.js';
import {designShot,originalView} from './direct.js';
import {screenColor,paintScreen,screenPNG,screenPanel} from './chroma.js';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)],clamp=(x,min,max)=>Math.max(min,Math.min(max,x)),round=x=>Math.round(x*10)/10;
const esc=value=>String(value).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const action=(key,text,pic='',cls='')=>`<button data-act="${key}" class="${cls}">${pic?icon(pic):''}${text}</button>`;
const names={box:'插舌盒',lid:'天地盖',sleeve:'抽屉盒',cylinder:'圆筒罐',bottle:'瓶装',pouch:'自立袋',podium:'圆展台',block:'方展台',arch:'拱形背板',sphere:'圆球',orange:'柑橘',ring:'圆环',...primitiveNames,model:'外部模型',panel:'立牌插片'};
const dims={box:[90,148,54],lid:[110,70,85],sleeve:[108,80,56],cylinder:[65,102,65],bottle:[55,138,55],pouch:[98,145,50],podium:[300,19,300],block:[115,40,115],arch:[158,208,12],sphere:[50,50,50],orange:[53,48,53],ring:[128,128,23],...primitiveDims,model:[90,140,50],panel:[100,140,3]};
const passes={stage:'展台效果',product:'产品彩图',mask:'前景遮罩',depth:'深度图',clay:'白模图'};
const previews={...passes,chroma:'色幕图'};
const original=originalView(previews);
const lighting={
  '柔光棚拍':{az:-42,el:54,key:110,fill:50,rim:55,ambient:81,tint:'#fff2e0',background:'#eee0cf'},
  '窗边暖阳':{az:-61,el:30,key:151,fill:28,rim:65,ambient:71,tint:'#ffe2b8',background:'#f4d7ae'},
  '冷调轮廓':{az:48,el:38,key:67,fill:63,rim:144,ambient:70,tint:'#ebf3ff',background:'#99afc3'},
  '侧逆光':{az:-126,el:37,key:150,fill:55,rim:85,ambient:65,tint:'#fff2e3',background:'#dbbda2'}
};
let next=0;
function create(shape,patch={}){
  const [w,h,d]=dims[shape];
  return {id:'o'+(++next),name:names[shape],shape,product:Object.keys(dims).indexOf(shape)<6,visible:true,
    x:0,y:0,z:0,w,h,d,ry:0,paper:({arch:'#da7947',orange:'#fa8e1a',sphere:'#73897c',ring:'#e2ab65',block:'#c5b09e',podium:'#f7f2e7'})[shape]||'#f8edda',
    ink:'#a4461d',accent:'#f99832',brand:'YUZU',subtitle:'CITRUS TEA',finish:'哑光',open:0,rx:0,rz:0,craft:'none',cover:'brand',power:85,physics:'collider',bounce:.15,softness:.65,...patch};
}
function sample(mode=0){
  const objects=[
    create('box',{name:'柚子茶 · 主盒',x:-31,y:19,z:0,ry:-22}),
    create('cylinder',{name:'柚子茶 · 茶罐',x:64,y:19,z:19,ry:-9,ink:'#b9501e',paper:'#f9dfb8'}),
    create('orange',{name:'新鲜柚子',x:-87,y:19,z:70}),
    create('podium',{name:'米白圆台'}),
    create('arch',{name:'陶土拱门',x:81,z:-169,ry:-6,y:0,h:194,w:172,paper:'#dc8453'})
  ];
  if(mode===1){objects.splice(1,4);Object.assign(objects[0],{x:0,y:0,ry:-25,z:0})}
  if(mode===2){objects.splice(1,2);Object.assign(objects[0],{x:0,ry:-15,paper:'#d2e1db',ink:'#25483e'});Object.assign(objects[2],{paper:'#779480'})}
  return {schema:'eagle.packaging.v1',title:['柚子茶 · 双品陈列','单品白棚','青瓷 · 静物'][mode],
    objects,cam:{...baseOptics,yaw:0,pitch:14,focal:56,x:0,y:78,z:0,zoom:100},light:{extras:[],...lighting['柔光棚拍'],preset:'柔光棚拍',shadows:true,x:0,y:80,z:0,background:mode===1?'#ffffff':mode===2?'#d5e5e2':'#eee0cf'},width:1536,height:1024};
}
let state=sample(),selected=state.objects[0].id,tab='object',tool='select',assets=0,grid=false,tags=false,safe=true;
let collisions=[],history=[],future=[],pending=null,drag=null,refreshId,thumbId,world,toastId,shot=null,api={ok:false},busy=false;
let selection=new Set([selected]),partMode='object',chosen=[],motion,formatLock=false,measure='',handleDrag=null,localItems=[],pinned='';
let lampId='',lampDrag=false,simulation=null,folded=false,stripVisible=true,stripObserver,layout={};
const activeLamp=()=>state.light.extras?.find(l=>l.id===lampId);
const modelsInMemory=new Set();
function collectModels(){
  const keep=new Set([state,...history.map(x=>x.state),...future.map(x=>x.state)].flatMap(s=>s.objects.map(o=>o.source)));
  for(const key of modelsInMemory)if(!keep.has(key)){releaseModel(key);modelsInMemory.delete(key)}
}
const editable=o=>o&&!o.plate&&!o.drape&&(Object.hasOwn(primitiveNames,o.shape)||(o.shape==='block'&&!o.image));
const sizeMin=o=>['block','panel','model'].includes(o.shape)?.1:5;
const isPack=o=>o&&Object.keys(names).slice(0,6).includes(o.shape);
const modes={object:'物体',point:'点',edge:'边',face:'面'};
const craftNames={none:'无工艺',gold:'烫金',silver:'烫银',uv:'局部 UV',raise:'击凸',deboss:'压凹',holo:'镭射膜'};
const covers={brand:'品牌区域',ink:'印刷区域',full:'整面',mask:'自定义遮罩'};
const group=()=>state.objects.filter(o=>selection.has(o.id));
function setPrimary(id){selected=id;selection=new Set([id]);partMode='object';chosen=[]}
function chooseMode(k){
  if(k!=='object'&&!editable(current()))return toast('请先选择基础体或方展台');
  setPrimary(selected);partMode=k;tool='select';tab='object';redraw();
}
const current=()=>state.objects.find(o=>o.id===selected);
const query=k=>document.querySelector('[data-act="'+k+'"]');
const section=(t,b,p='')=>`<section><div class="heading"><h3>${t}</h3><div class="grow"></div>${p}</div>${b}</section>`;
const list=(obj,cb)=>Object.entries(obj).map(([key,val],i)=>cb(key,val,i)).join('');
const axes={x:'X',y:'Y',z:'Z'},pal=['#f8edda','#d7c3a5','#dc8453','#b94a30','#698877','#536f8f','#303540'];
function toast(text){$('#toast').textContent=text;$('#toast').hidden=false;clearTimeout(toastId);toastId=setTimeout(()=>$('#toast').hidden=true,3400)}
function snap(){return {state:structuredClone(state),selected,selection:new Set(selection),partMode,chosen:[...chosen]}}
function begin(){if(!pending)pending=snap()}
function commit(){
  if(!pending)return;
  needsApply();
  history.push(pending);if(history.length>35)history.shift();future=[];pending=null;buttons();collectModels();
}
function change(f){begin();f();commit();redraw()}
function travel(from,to){
  if(!from.length)return;
  motion?.stop();pending=null;to.push(snap());({state,selected,selection,partMode,chosen}=from.pop());redraw();needsApply();
}
function buttons(){
  query('undo').disabled=!history.length;query('redo').disabled=!future.length;
  for(let key of ['copy','delete','floor'])query(key).disabled=!current()||(key==='delete'&&state.objects.length===selection.size);
  $('#safe').setAttribute('aria-pressed',String(safe));
  query('grid').classList.toggle('on',grid);query('labels').classList.toggle('on',tags);
}
function needsApply(){
  if(!embedded)return;
  query('publish').classList.add('pending');
  refreshBound();
  $('#status').textContent='视图已修改 · 运行时自动同步';
}
let applied=null,restoreTarget='';
function refreshBound(){
  if(!embedded)return;
  const count=outputState().objects.filter(o=>o.visible&&o.product).length;
  const draft=state.width+'×'+state.height+' · '+count+'件';
  const dirty=!original.active&&(query('publish').classList.contains('pending')||!applied||draft!==applied);
  const el=$('#bound');
  el.hidden=false;el.classList.toggle('dirty',dirty);
  el.textContent=(dirty?'草稿 '+draft+'　':'')+(applied?(pinned?'已应用 ':'跟随 ')+applied:'未应用');
  el.title=query('publish').classList.contains('pending')?'下次运行自动同步当前视图。也可以按 Ctrl+Enter 立即应用。':'当前输出机位的画幅和产品数量';
}
function showApplied(w,h,n){
  applied=w&&h?w+'×'+h+' · '+n+'件':null;
  refreshBound();
}
function outputState(){
  if(!state.outputOnly?.length)return state;
  const ids=new Set(state.outputOnly);
  return {...state,objects:state.objects.map(o=>({...o,visible:o.visible&&ids.has(o.id),product:ids.has(o.id)}))};
}
function tree(){
  if(state.outputOnly&&!state.objects.some(o=>state.outputOnly.includes(o.id)))delete state.outputOnly;
  const solo=!!state.outputOnly?.length;
  query('solo').classList.toggle('on',solo);
  query('solo').textContent=solo?'恢复全部':'仅输出所选';
  query('solo').title=solo?'恢复按产品标签和眼睛图标输出':'只输出选中且可见的模型，可多选';
  $('#outputCount').textContent=(solo?'限定 ':'产品 ')+outputState().objects.filter(o=>o.product&&o.visible).length+' 件';
  refreshBound();
  $('#count').textContent=state.objects.length;
  $('#tree').innerHTML=[true,false].map(p=>{
    const os=state.objects.filter(o=>o.product===p);
    return os.length?`<div class="groupTitle" data-group="${p}">${icon('down')}${p?'产品':'布景与摆件'}<div class="grow"></div>${os.length}</div>`+
    os.map(o=>`<div draggable="true" title="拖动排序，跨组拖动会切换输出标签" class="obj ${state.outputOnly?.includes(o.id)?'soloed':''} ${selected===o.id?'primary':''} ${selection.has(o.id)?'sel':''} ${o.visible?'':'off'}" data-id="${o.id}" tabindex="0">${icon(o.shape==='orange'?'sphere':o.shape)}<i class="id-chip" style="background:${o.idColor}"></i><span>${esc(o.name)}</span><div class="grow"></div><i class="warn"></i><button title="${o.visible?'隐藏':'显示'}" class="bare icon" data-visible="${o.id}">${icon(o.visible?'eye':'hide')}</button></div>`).join(''):'';
  }).join('');
}
function check(){
  const byId=id=>state.objects.find(o=>o.id===id);
  collisions=EagleCollision.pairs(state.objects).filter(p=>!slopeClearance(byId(p.a),byId(p.b)));
  const lookup=id=>esc(state.objects.find(o=>o.id===id).name);
  $$('.obj').forEach(el=>el.querySelector('.warn').innerHTML=collisions.some(p=>[p.a,p.b].includes(el.dataset.id))?icon('alert'):'');
  $('#warnings').innerHTML=collisions.map(p=>`<button class="bare" data-id="${p.b}">${icon('alert')}${lookup(p.a)} / ${lookup(p.b)} · ${round(p.depth)} mm</button>`).join('')||`<span class="ok">${icon('check')}未发现碰撞</span>`;
  $('#safe').title='拖动后自动避让'+(safe?'已开启':'已关闭')+'。按旋转包围体估算，曲面边缘可能提前提示。';
  $('#info').textContent=state.objects.filter(o=>o.visible&&o.product).length+' 件产品  ·  '+state.objects.filter(o=>o.visible&&!o.product).length+' 件摆件  ·  mm';
}
function cameras(){
  const marks=state.views||[];
  query('storeCam').disabled=marks.length>=6;
  $('#bookmarks').innerHTML=marks.map((m,i)=>`<div class="row"><button class="bare" data-bookmark="${i}" title="恢复该机位和画幅">${icon('cam')}机位 ${i+1}<div class="grow"></div><span class="sm">${round(m.cam.focal)} mm · ${round(m.cam.pitch)}°</span></button><button class="icon bare" data-forget="${i}" title="删除机位">${icon('close')}</button></div>`).join('');
}
function library(){
  $('#asset-tabs').innerHTML=['包装','摆件','基础体'].map((s,i)=>`<button data-lib="${i}" class="${i===assets?'on':''}">${s}</button>`).join('');
  $('#assets').classList.toggle('basic',assets===2);$('#assets').scrollTop=0;
  $('#assets').innerHTML=(assets===2?Object.keys(primitiveNames):Object.keys(names).slice(assets*6,assets*6+6)).map(k=>`<button data-shape="${k}" title="添加${names[k]}">${assets===2?primitiveIcon(k):assetIcon(k)}${names[k]}</button>`).join('');
}
function toolbar(){
  $('#title').textContent=state.title;
  $('#tools').innerHTML=list({select:'选择',move:'移动',rotate:'旋转',size:'尺寸'},(k,n,i)=>`<button data-tool="${k}" title="${n} (${'VWRT'[i]})" class="${tool===k?'on':''}">${icon(k==='size'?'expand':k)}${n}</button>`);
  const {yaw,pitch}=state.cam;
  const active=yaw===0&&pitch===0?'正面':yaw===90&&pitch===0?'侧面':yaw===0&&pitch===60?'俯拍':'自由';
  $('#views').innerHTML=['自由','正面','侧面','俯拍'].map(n=>`<button data-view="${n}" class="${active===n?'on':''}">${n}</button>`).join('');
  $('#hints').textContent=tool==='select'?'拖动物体移动 · 拖动空白环绕 · 右键平移 · 滚轮缩放':tool==='move'?'拖动坐标轴移动 · 拖动空白环绕 · 滚轮缩放':'红 X · 绿 Y · 蓝 Z 旋转 · Alt 拖动环绕';
  const can=editable(current());
  const detail=partMode==='object'?(selection.size>1?'选中 '+selection.size+' 件 · 联动移动':can?'Ctrl 多选 · 拖动轴点改尺寸':'Ctrl 多选 · 基础体可编辑点边面'):'已选 '+chosen.length+' 个'+modes[partMode]+' · Ctrl 多选';
  $('#editbar').innerHTML=`<div class="segments">${list(modes,(k,n)=>`<button data-mode="${k}" class="${k===partMode?'on':''}" ${k!=='object'&&!can?'disabled':''} title="${k!=='object'&&!can?'选中基础体或方展台后可用':n+'模式'}">${n}</button>`)}</div><span class="sm">${detail}</span><div class="grow"></div>${action('all','全选','','bare')}`;
  if(partMode!=='object')$('#hints').textContent='点选后拖 XYZ 轴移动 · Ctrl 加选 · 1 返回物体';
  else if(tool==='size'||tool==='select')$('#hints').textContent='拖轴点改尺寸 · Shift 等比 · 空白环绕 · 右键平移';
  if(tab==='light')$('#hints').textContent=activeLamp()?'拖灯光移动 · XYZ 轴定位 · K 记录关键帧':'拖太阳调整角度 · XYZ 调方向 · K 记录关键帧';
  $('#pixels').textContent=state.width+' × '+state.height;
  $('#strip').querySelectorAll('button').forEach(b=>b.title=b.dataset.pass==='chroma'?'设置绿幕、蓝幕或自定义颜色':'查看'+passes[b.dataset.pass]);
}
function field(k){
  if(tab==='cam')return state.cam;
  if(tab==='light')return activeLamp()||state.light;
  if(current()?.plastic&&['type','light','haze','polish','ink'].includes(k))return current().plastic;
  return current();
}
const attrs=(k,min,max,step)=>`data-field="${k}" min="${min}" max="${max}" step="${step}" value="${round(field(k)[k])}"`;
const range=(n,k,min,max,unit='',step=1)=>`<div class="row"><label>${n}</label><input type="range" aria-label="${n}" ${attrs(k,min,max,step)}><input type="number" aria-label="${n}数值" ${attrs(k,min,max,step)}><small>${unit}</small></div>`;
const xyz=(fields,d=false,rot=false)=>`<div class="cols">${list(fields,(k,v)=>`<label class="field ${k}"><span>${v}</span><input aria-label="${v}" type="number" ${attrs(k,d?sizeMin(current()):rot?-180:k==='y'&&tab!=='cam'?0:-1200,d?1200:rot?180:1200,.1)} ${d&&k==='h'&&!current().h?'disabled title="平面为零厚度，可在点模式抬升顶点"':''}></label>`)}</div>`;
const line=(n,b)=>`<div class="row"><label>${n}</label>${b}</div>`;
const picker=(k,items)=>`<select data-field="${k}">${list(items,(v,t)=>`<option value="${v}" ${field(k)[k]===v?'selected':''}>${t}</option>`)}</select>`;
const segment=(k,items)=>`<div class="segments">${items.map(n=>`<button data-prop="${k}" data-val="${n}" class="${n===field(k)[k]?'on':''}">${n}</button>`).join('')}</div>`;
const colors=(k,cs)=>`<div class="palette">${cs.map(c=>`<button class="${field(k)[k]===c?'chosen':''}" data-prop="${k}" data-val="${c}" title="${c}" style="background:${c}"></button>`).join('')}<label class="custom" title="自定义颜色"><input type="color" data-field="${k}" value="${field(k)[k]}"></label></div>`;
const btns=(...btn)=>`<div class="row buttons">${btn.join('')}</div>`;
const hasGrid=o=>editable(o)&&['cube','block','plane'].includes(o.shape);
function setSegments(next){
  change(()=>{resegment(current(),next);chosen=[]});
}
function gridPanel(o){
  const segments=segmentsFor(o.shape,o.segments);
  const inputs=segments.map((n,i)=>{
    if(i===1&&o.shape==='plane')return '';
    const axis='XYZ'[i];
    return `<label class="field ${axis.toLowerCase()}"><span>${axis}</span><input aria-label="${axis} 分段" type="number" min="1" max="${MAX_SEGMENTS}" step="1" data-segment="${i}" value="${n}"></label>`;
  }).join('');
  const preset=o.shape==='plane'?'3 × 3':'3 × 2 × 3';
  return section('网格分段','<div class="cols">'+inputs+'</div>'+
    btns(action('gridTemplate',preset),action('singleGrid','单段'))+
    '<p class="note">切换点、边或面后拖动轴点。减少分段可能丢失局部变形。</p>',
    '<span class="sm">每轴 1–'+MAX_SEGMENTS+'</span>');
}
function substrate(o){
  const title=o.carton?.kind==='hangShowcase'?'透明外罩':o.carton?.window?'透明片材':'透明基材';
  const choices=Object.entries(plasticNames).map(([k,n])=>`<option value="${k}" ${k===o.plastic?.type?'selected':''}>${n}</option>`).join('');
  const options=o.plate||o.carton?.kind==='hangShowcase'||o.carton?.window||Object.keys(o.carton?.panels||{}).length?
    choices:'<option value="paper">纸板</option>'+choices;
  const control=line('基材',`<select id="substrate" aria-label="基材">${options}</select>`);
  if(!o.plastic)return section('材质与颜色',(o.shape==='box'?control:'')+segment('finish',['哑光','缎面','亮膜'])+colors('paper',pal));
  return section(title,control+colors('paper',pal)+range('透光率','light',0,100,'%')+
    range('雾度','haze',0,100,'%')+range('边缘抛光','polish',0,100,'%')+range('油墨浓度','ink',0,100,'%')+
    '<p class="note">透光效果随产品 Alpha 输出。前景遮罩、白模和深度保留实体与孔槽。</p>');
}
function switchSubstrate(o,type){
  if(type==='paper'){
    delete o.plastic;delete o.carton;return;
  }
  if(!Object.hasOwn(plasticNames,type))return;
  if(!o.plastic){
    o.carton=validateCarton({kind:'box',thickness:type==='pvc'?.4:.3});
  }
  const [light,haze,polish]={acrylic:[96,0,100],pet:[98,1,96],pvc:[92,6,83]}[type];
  o.plastic={type,light,haze,polish,ink:o.plastic?.ink??100};
}
function inspector(){
  $('#tabs').innerHTML=list({object:'属性',cam:'相机',light:'灯光',craft:'工艺',motion:'动画'},(k,n)=>`<button class="${tab===k?'on':''}" data-tab="${k}">${icon(k==='object'?'sliders':k==='craft'?'magic':k==='motion'?'rotate':k)}${n}</button>`);
  const o=current();
  let html='';
  if(tab==='object'&&o){
    const pack=isPack(o),basic=Object.hasOwn(primitiveNames,o.shape);
    const shapes=basic?primitiveNames:Object.fromEntries(Object.entries(names).slice(pack?0:6,pack?6:12));
    if(selection.size>1)html+=section('已选 '+selection.size+' 件','<p class="note">移动、旋转、复制和删除作用于所选组。尺寸和材质编辑当前主对象。</p>');
    if(partMode!=='object'){
      const point=chosen.length?center(o,partMode,chosen):[];
      html+=section(modes[partMode]+'编辑 · '+chosen.length+' / '+parts(o,partMode).length,
        (point.length?`<div class="cols">${point.map((n,i)=>`<label class="field ${'xyz'[i]}"><span>${'XYZ'[i]}</span><input data-part="${i}" type="number" step=".1" min="-2400" max="2400" value="${round(n)}"></label>`).join('')}</div>`:'<p class="note">点击模型上的'+modes[partMode]+'，按住 Ctrl 可多选。拖动彩色轴点或输入局部坐标。</p>')+
        btns(action('clearParts','取消选择'),action('resetParts','重置网格')),'<span class="sm">局部 mm</span>');
    }
    html+=`<section><div class="nameplate"><span>${icon(o.shape)}</span><input data-field="name" maxlength="48" value="${esc(o.name)}" aria-label="对象名称"></div>${o.plate?'<span class="note">切割板材 · '+o.plate.holes.length+' 个内孔或槽</span>':o.carton?'<span class="note">'+(o.carton.kind==='hangShowcase'?'吊挂展示盒 · 分件纸托与外罩':o.carton.window?'开窗盒 · 独立窗膜':'分面折盒')+'</span>':o.shape==='panel'?'<span class="note">旧版平面 · 请重新导入 .yqc 恢复刀线</span>':o.shape==='model'?'<span class="note">外部模型 · 材质随模型导入</span>':line(pack?'盒型结构':'摆件类型',picker('shape',shapes))}
      ${line('输出标签',picker('product',{true:'产品 · 参与遮罩',false:'摆件 · 仅展台可见'}))}</section>`.replace(/(<option value="(?:true|false)" )/g,m=>m.includes(String(o.product))?m+'selected ':m);
    html+=section(o.vertices?'基础尺寸':'尺寸与结构','<div class="measurements">'+xyz({w:'X',h:'Y',d:'Z'},true)+'</div>'+(['box','lid','sleeve','cylinder'].includes(o.shape)?range('开合度','open',0,100,'%'):''),'<span class="sm">长 · 高 · 深 / mm</span>');
    if(hasGrid(o))html+=gridPanel(o);
    html+=section('空间变换',xyz(axes)+'<div class="row compact"><label>旋转</label><span class="sm">°</span></div>'+xyz({rx:'X',ry:'Y',rz:'Z'},false,true)+btns(action('center','水平居中','focus'),action('resetObject','重置变换','undo')),'<span class="sm">mm</span>');
    if(o.shape!=='model')html+=substrate(o);
    if(o.plastic||o.shape==='panel'||(o.shape==='block'&&o.image))html+=section(o.carton?'正面图案':'板材图案',btns(action('image','更换贴图','image'),o.image?action('removeImage','移除','close'):''));
    if(pack&&!o.carton)html+=section('包装标签',line('品牌文字',`<input data-field="brand" maxlength="18" value="${esc(o.brand)}">`)+
      line('副标题',`<input data-field="subtitle" maxlength="38" value="${esc(o.subtitle)}">`)+
      `<div class="colors">${list({ink:'印刷色',accent:'图案色'},(k,n)=>`<label><input type="color" data-field="${k}" value="${o[k]}">${n}</label>`)}</div>`+
      btns(action('image','正面贴图','image'),o.image?action('removeImage','移除贴图','close'):''));
    html+=tagPanel(o,{section,line,picker,range,btns,action});
  }else if(tab==='motion'){
    html=motion.html();
  }else if(tab==='craft'){
    const swatches=[['#535865','#939bab'],['#9d5725','#ffe695'],['#737985','#eefaff'],['#546294','#d9f8ff'],['#9f836a','#fff2d7'],['#f5e0bc','#715036'],['#48cbbd','#ed88ff']];
    html=!isPack(o)&&!o?.plate?section('印刷工艺','<p class="note">请选择一个包装盒、罐、瓶或自立袋。基础体和外部模型保留各自的材质。</p>'):
    section('工艺预览',`<div class="crafts">${list(craftNames,(k,n,i)=>`<button data-prop="craft" data-val="${k}" class="${o.craft===k?'on':''}"><i style="--a:${swatches[i][0]};--b:${swatches[i][1]}"></i>${n}</button>`)}</div>`,`<span class="sm">${esc(names[o.shape])}</span>`)+
    section('作用区域',line('覆盖方式',picker('cover',covers))+range('强度','power',0,100,'%')+
      (o.cover==='mask'?btns(action('maskFile',o.craftMask?'替换遮罩':'载入黑白遮罩','image'),o.craftMask?action('clearMask','移除'):'')+'<p class="note">正面白色生效，黑色保留原材质。</p>':'<p class="note">品牌与油墨区域按图案估算。精确定位可上传黑白遮罩。</p>'))+
    section('检查反光',btns(action('leftLight','左侧光'),action('rightLight','右侧光'),action('aim','近看'))+segment('finish',['哑光','缎面','亮膜'])+'<p class="note">拖动空白处环绕查看反光。工艺随彩图和展台输出，屏幕效果仅供设计预览。</p>');
  }else if(tab==='cam'){
    html=section('镜头设置',range('水平环绕','yaw',-180,180,'°')+range('俯仰角度','pitch',-180,180,'°')+range('画面翻滚','roll',-180,180,'°')+range('镜头焦距','focal',24,110,'mm')+range('画面缩放','zoom',35,200,'%')+range('相机距离','distance',100,4000,'mm'))+
      section('镜头景深',`<div class="row"><span>视图与展台</span><div class="grow"></div><button class="switch" data-act="dof" aria-pressed="${state.cam.dof}"></button></div>`+
        (state.cam.dof?range('焦平面','focus',10,8000,'mm')+range('光圈 f/','aperture',1,22,'',.1)+btns(action('focusSelected','聚焦所选','focus'))+'<p class="note">光圈数值越小，虚化越强。产品图、白模和控制图保持清晰。</p>':''))+
      section('取景中心',xyz(axes)+btns(action('aim','对焦所选','focus'),action('defaultCam','重置机位','undo')),'<span class="sm">mm</span>')+
      section('输出画幅',line('预设',`<select id="format">${[[1536,1024],[1280,720],[1024,1024],[864,648],[1024,1280],[2048,1152],[2048,2048],[3072,2048],[3840,2160],[state.width,state.height]].filter(([w,h],i,a)=>a.findIndex(v=>v[0]===w&&v[1]===h)===i).map(([w,h])=>`<option value="${w},${h}" ${w===state.width&&h===state.height?'selected':''}>${w} × ${h}</option>`).join('')}</select>`)+
        `<div class="resolution"><label class="field"><span>宽</span><input type="number" aria-label="画幅宽度" data-pixel="width" min="64" max="8192" value="${state.width}"></label>${action('swap','⇄')}<label class="field"><span>高</span><input type="number" aria-label="画幅高度" data-pixel="height" min="64" max="8192" value="${state.height}"></label></div><div class="row compact"><span>锁定宽高比</span><button class="switch" aria-pressed="${formatLock}" data-act="lockRatio"></button></div>`+outputHTML(state)+btns(action('customSize','自定义'),action('export','导出 ZIP','download')), '<span class="sm">像素</span>')+motion.orbitControls();
  }else if(tab==='light'){
    const l=state.light;
    html=section('辅助打光',`<div class="presets">${Object.keys(lighting).map(n=>`<button class="${l.preset===n?'on':''}" data-light="${n}">${n}</button>`).join('')}</div>`+action('auto','根据所选物体打光','magic','primary'))+
      section('主光源',range('水平角度','az',-180,180,'°')+range('照射高度','el',5,90,'°')+range('主光强度','key',0,200,'%')+colors('tint',['#ffffff','#fff2e0','#ffddad','#fcb991','#e7f3ff','#c6dffe']))+
      section('环境与轮廓',range('补光强度','fill',0,180,'%')+range('轮廓光','rim',0,180,'%')+range('环境光','ambient',0,160,'%')+
        `<div class="row"><span>投射阴影</span><div class="grow"></div><button class="switch" aria-pressed="${l.shadows}" data-act="shadows" title="投射阴影"></button></div>`)+
      section('摄影棚底色',colors('background',['#eee0cf','#e3c29c','#d3dece','#b4c8db','#5b708e','#343645','#ffffff']));
    html=lampsPanel(l,activeLamp(),html,{section,action,btns,range,line});
  }
  if(tab!=='motion')html+=section('关键帧',action('keyframe','记录当前帧 · K','','keyframe'),'<span class="sm" data-current-frame>第 '+(state.motion?.frame||1)+' 帧</span>');
  $('#inspector').innerHTML=html;rangePaint();syncDirection(state.light);motion?.refresh();
  $$('[data-tab]').forEach(el=>{el.title=el.textContent + (({cam:' · C',light:' · H',motion:' · A'})[el.dataset.tab]||'')});

}
document.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.target.closest('#sizeEditor')&&e.target.matches('input[type=number],input[data-field]')){e.preventDefault();e.target.blur()}
});
function rangePaint(){
  $$('input[type=range]').forEach(el=>el.style.setProperty('--pct',100*(el.value-el.min)/(el.max-el.min)+'%'));
}
function syncFields(ignore=null){
  if(tab==='light')syncDirection(state.light);
  $$('[data-field]').forEach(el=>{if(ignore!==el&&el.type==='number'||el.type==='range')el.value=round(field(el.dataset.field)[el.dataset.field])});rangePaint();
}
function redraw(){
  assignIDs(state.objects);
  if(!selection.has(selected))setPrimary(selected);
  tree();toolbar();inspector();buttons();check();cameras();resize();queuePreview();
}

const canvas=$('#scene'),frame=$('#frame');
let liveW=0,liveH=0;
function resize(){
  const area=$('#canvas-area'),ratio=state.width/state.height;
  if(!area.clientWidth||!area.clientHeight)return;
  const w=Math.min(area.clientWidth,area.clientHeight*ratio),h=w/ratio;
  frame.style.width=w+'px';frame.style.height=h+'px';
  liveW=Math.max(1,Math.round(w*Math.min(1.6,window.devicePixelRatio*1.35)));
  liveH=Math.max(1,Math.round(liveW/ratio));
  repaint();
}
function repaint(){
  if(refreshId)return;
  refreshId=requestAnimationFrame(()=>{refreshId=null;renderLive()});
}
function renderLive(){
  world.setLightMode(tab==='light',activeLamp()?.id||'');
  world.sync(state,tool,selected,grid);
  world.components(current(),partMode,chosen);
  world.paintPass('edit',liveW,liveH);
  const c=state.cam;
  $('#zoomVal').textContent=Math.round(c.zoom)+'%';
  $('#cameraName').textContent='透视  ·  '+round(c.focal)+' mm';
  $('#frameInfo').textContent='环绕 '+round(c.yaw)+'°   俯仰 '+round(c.pitch)+'°';
  const coords=world.camera.matrixWorldInverse.elements;
  $('#axes').innerHTML=[0,1,2].sort((a,b)=>coords[a*4+2]-coords[b*4+2]).map(i=>{
    const x=coords[i*4]*27,y=-coords[i*4+1]*27,col=['#e65f58','#41b780','#408cec'][i];
    return `<path d="M0 0 L${x} ${y}" stroke="${col}" stroke-width="2"/><circle cx="${x}" cy="${y}" r="8" fill="${col}"/><text x="${x}" y="${y+3.5}" font-size="10" font-weight="bold" text-anchor="middle" fill="white">${'XYZ'[i]}</text>`;
  }).join('');
  let overlay='';
  for(const o of state.objects.filter(o=>o.visible)){
    let [a,b,c,d]=world.bounds(o),hit=collisions.some(p=>p.a===o.id||p.b===o.id);
    if(selection.has(o.id)&&partMode==='object'&&['select','size'].includes(tool)&&tab==='object')overlay+=`<div class="corner" style="left:${a-6}px;top:${b-6}px;width:${c-a+12}px;height:${d-b+12}px"><i></i><i></i><i></i><i></i></div>`;
    if(hit||tags)overlay+=`<span data-id="${o.id}" class="label ${hit?'hit':o.id===selected?'sel':''}" style="left:${(a+c)/2}px;top:${Math.max(28,b-12)}px">${hit?'碰撞 · ':''}${esc(o.name)}</span>`;
  }
  if(tab==='object')overlay+=handles(world,current(),partMode,chosen,tool);
  if(measure)overlay+='<div class="measurement">'+esc(measure)+'</div>';
  $('#overlays').innerHTML=overlay;
}
function rememberLayout(changes){
  layout={...layout,...changes};
  if(embedded)rpc('layout',{layout}).catch(()=>{});else layoutPreference(layout);
}
function foldPreview(value){
  folded=value;
  $('main').classList.toggle('foldPreview',value);
  const b=query('foldPreview');
  b.setAttribute('aria-expanded',String(!value));
  b.title=(value?'展开':'收起')+'输出预览 · P';
  clearTimeout(thumbId);
  if(!value)refreshStrip();
}
function refreshStrip(){
  // A transformed iframe may have been offscreen when first mounted.
  // Ask for a new visibility sample on expand/apply, never on every drag.
  if(!folded&&!stripVisible&&stripObserver){
    stripObserver.unobserve($('#strip'));
    stripObserver.observe($('#strip'));
  }
  queuePreview();
}
function previewAllowed(){
  return !original.active&&!folded&&stripVisible&&!document.hidden&&!busy&&!simulation&&!lampDrag&&!motion?.isPlaying();
}
function queuePreview(){
  clearTimeout(thumbId);
  if(!previewAllowed())return;
  thumbId=setTimeout(()=>{
    if(!previewAllowed()||drag||handleDrag||world.gizmo.dragging)return;
    const scale=Math.min(312/state.width,216/state.height);
    const w=Math.max(1,Math.round(state.width*scale)),h=Math.max(1,Math.round(state.height*scale));
    world.sync(outputState(),tool,selected,grid);
    try{
      for(const key of Object.keys(passes)){
        const c=$('#strip [data-pass="'+key+'"] canvas');
        if(c.width!==w||c.height!==h){c.width=w;c.height=h}
        world.paintPass(key,w,h);
        const ctx=c.getContext('2d');
        ctx.clearRect(0,0,w,h);ctx.drawImage(canvas,0,0);
      }
      const screen=$('#strip [data-pass=chroma] canvas');
      if(screen.width!==w||screen.height!==h){screen.width=w;screen.height=h}
      paintScreen(screen,$('#strip [data-pass=product] canvas'),state.chroma);
    }finally{renderLive()}
  },320);
}
document.addEventListener('visibilitychange',queuePreview);
function update(){
  const frame=$('[data-current-frame]');
  if(frame)frame.textContent='第 '+(state.motion?.frame||1)+' 帧';
  syncFields();check();repaint();queuePreview();
}
function avoid(){
  const list=state.objects.filter(o=>o.id!==selected);list.push(current());
  const adjusted=EagleCollision.resolve(list).at(-1);
  Object.assign(current(),{x:adjusted.x,y:adjusted.y,z:adjusted.z});
}
function followGroup(){
  if(selection.size<2||!pending)return;
  const initial=pending.state.objects;
  followTransform(initial.find(o=>o.id===selected),current(),group(),initial);
}
function onLightChange(values,phase){
  if(phase==='start'){
    if(busy||simulation)return false;
    motion.stop();begin();lampDrag=true;
  }
  if(!lampDrag)return;
  if(values){
    const target=activeLamp()||state.light;
    Object.assign(target,values);state.light.preset='';
    syncFields();repaint();
  }
  if(phase==='end'){lampDrag=false;commit();inspector();queuePreview()}
}
function transform(type,m){
  if(type==='start')begin();
  if(type==='move'&&m){
    if(tool==='rotate')readPivot(m,current());
    else Object.assign(current(),{x:round(m.position.x),y:Math.max(0,round(m.position.y)),z:round(m.position.z)});
    followGroup();update();
  }
  if(type==='end'){
    if(tool==='rotate'){
      const os=group();
      const lift=Math.max(0,...os.map(o=>EagleCollision.resolve([o])[0].y-o.y));
      for(const o of os)o.y+=lift;
    }else if(safe&&selection.size===1)avoid();
    commit();update();
  }
  if(type==='loaded')queuePreview();
  repaint();
}
function select(id,add=false){
  if(!state.objects.some(o=>o.id===id))return;
  if(!add)setPrimary(id);
  else{
    if(selection.has(id)&&selection.size>1)selection.delete(id);
    else selection.add(id);
    selected=selection.has(id)?id:[...selection].at(-1);partMode='object';chosen=[];
  }
  tree();toolbar();check();buttons();inspector();repaint();
}
function all(){
  if(partMode==='object')selection=new Set(state.objects.filter(o=>o.visible||o.id===selected).map(o=>o.id));
  else chosen=parts(current(),partMode).map((_,i)=>i);
  redraw();
}
let reorder=null;
const treeEl=$('#tree');
function clearOrder(){for(const el of treeEl.children)el.classList.remove('above','below','drop')}
treeEl.addEventListener('dragstart',e=>{
  const row=e.target.closest('.obj');if(!row)return;
  reorder=row.dataset.id;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',reorder);
});
treeEl.addEventListener('dragover',e=>{
  if(!reorder)return;
  e.preventDefault();clearOrder();
  const row=e.target.closest('.obj,.groupTitle');if(!row)return;
  const r=row.getBoundingClientRect();
  row.classList.add(row.dataset.group?'drop':e.clientY<r.top+r.height/2?'above':'below');
  const box=treeEl.getBoundingClientRect();
  if(e.clientY<box.top+18)treeEl.scrollTop-=10;
  if(e.clientY>box.bottom-18)treeEl.scrollTop+=10;
});
treeEl.addEventListener('dragend',()=>{clearOrder();reorder=null});
treeEl.addEventListener('drop',e=>{
  if(!reorder)return;
  e.preventDefault();
  const row=e.target.closest('.obj,.groupTitle'),id=reorder;reorder=null;
  if(!row||id===row.dataset.id)return clearOrder();
  const moving=selection.has(id)?group():state.objects.filter(o=>o.id===id);
  const target=state.objects.find(o=>o.id===row.dataset.id);
  if(moving.includes(target))return clearOrder();
  change(()=>{
    const product=target?target.product:row.dataset.group==='true';
    const old=moving.some(o=>o.product!==product);
    for(const o of moving)o.product=product;
    const others=state.objects.filter(o=>!moving.includes(o));
    let to=target?others.indexOf(target)+Number(row.classList.contains('below')):others.findIndex(o=>o.product===product);
    if(to<0)to=others.length;
    others.splice(to,0,...moving);state.objects=others;
    setPrimary(id);selection=new Set(moving.map(o=>o.id));
    if(old)toast(product?'已加入产品组，将参与遮罩':'已转为摆件，仅进入展台效果');
  });
});
$('#overlays').addEventListener('pointerdown',e=>{
  const el=e.target.closest('[data-handle]');if(!el||e.button!==0||busy)return;
  e.preventDefault();e.stopPropagation();
  handleDrag={id:e.pointerId,x:e.clientX,y:e.clientY,apply:startHandle(world,current(),partMode,chosen,el.dataset.handle)};
  frame.setPointerCapture(e.pointerId);
});
frame.addEventListener('pointermove',e=>{
  if(!handleDrag||handleDrag.id!==e.pointerId)return;
  begin();delete current().drape;measure=handleDrag.apply(e.clientX-handleDrag.x,e.clientY-handleDrag.y,e.shiftKey,e.altKey);
  syncFields();check();repaint();
});
frame.addEventListener('lostpointercapture',e=>{
  if(!handleDrag||handleDrag.id!==e.pointerId)return;
  handleDrag=null;measure='';commit();redraw();
});
function copyGroup(){
  const os=group();if(state.objects.length+os.length>24)return toast('最多放置 24 个物体');
  change(()=>{
    const move=Math.max(...os.map(o=>o.x+o.w/2))-Math.min(...os.map(o=>o.x-o.w/2))+8;
    const clones=os.map(o=>({...structuredClone(o),id:'o'+(++next),name:o.name.slice(0,42)+' 副本',x:o.x+move,visible:true}));
    state.objects.push(...clones);setPrimary(clones.at(-1).id);selection=new Set(clones.map(o=>o.id));
    if(safe&&clones.length===1)avoid();
  });
}
function newObject(type){
  if(state.objects.length>=24)return toast('最多放置 24 个物体');
  const o=create(type);
  o.x=state.cam.x;o.z=state.cam.z+55;
  o.y=['podium','block','arch','plane','disc'].includes(o.shape)?0:state.objects.filter(a=>a.shape==='podium'&&a.visible).reduce((n,a)=>Math.max(n,a.y+a.h),0);
  state.objects.push(o);setPrimary(o.id);tab='object';if(safe&&o.h)avoid();
}
function getXY(e){const r=canvas.getBoundingClientRect();return [(e.clientX-r.x)/r.width,(e.clientY-r.y)/r.height]}
canvas.addEventListener('contextmenu',e=>e.preventDefault());
canvas.addEventListener('pointerdown',e=>{
  if(world.gizmo.dragging||busy)return;
  // Give explicit navigation gestures priority over TransformControls, even
  // when its active ring or free-rotation sphere fills the whole viewport.
  if(e.altKey||e.button!==0){
    e.stopImmediatePropagation();
    world.gizmo.axis=null;
  }else if(world.gizmo.axis)return;
  canvas.setPointerCapture(e.pointerId);
  const hit=e.button===0&&!e.altKey?world.pick(...getXY(e)):null;
  if(partMode!=='object'&&e.button===0&&!e.altKey&&current().visible){
    const r=canvas.getBoundingClientRect();
    const index=pickPart(current(),partMode,world.model(selected),world.camera,e.clientX-r.x,e.clientY-r.y,r.width,r.height);
    if(index!=null){
      chosen=e.ctrlKey||e.metaKey||e.shiftKey?(chosen.includes(index)?chosen.filter(i=>i!==index):[...chosen,index]):[index];
      inspector();toolbar();repaint();return;
    }
    if(!e.ctrlKey&&!e.shiftKey){chosen=[];inspector();toolbar();repaint()}
  }
  if(hit&&partMode==='object'){
    if(e.ctrlKey||e.metaKey||e.shiftKey){select(hit,true);return}
    if(!selection.has(hit))select(hit);
  }
  const c=state.cam;
  drag={mode:e.button!==0||e.shiftKey?'pan':hit&&partMode==='object'?'move':'orbit',id:e.pointerId,sx:e.clientX,sy:e.clientY,c:{...c},o:{...current()},moved:false};
  canvas.style.cursor='grabbing';
});
canvas.addEventListener('pointermove',e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const dx=e.clientX-drag.sx,dy=e.clientY-drag.sy;
  if(!drag.moved&&Math.hypot(dx,dy)<2)return;
  if(!drag.moved)begin();drag.moved=true;
  const {c,o,mode}=drag,r=c.yaw*Math.PI/180,k=(c.distance||688)*24/c.focal*100/c.zoom/canvas.clientHeight;
  if(mode==='orbit'){
    state.cam.yaw=round(wrapAngle(c.yaw-dx*.32));
    state.cam.pitch=round(wrapAngle(c.pitch+dy*.24));
  }else if(mode==='pan'){
    Object.assign(state.cam,panCamera(world.camera,c,dx*k,dy*k));
  }else{
    current().x=round(o.x+k*(dx*Math.cos(r)+dy*Math.sin(r)));
    current().z=round(o.z+k*(-dx*Math.sin(r)+dy*Math.cos(r)));followGroup();
  }
  syncFields();check();repaint();
});
canvas.addEventListener('lostpointercapture',()=>{
  if(!drag)return;
  if(drag.moved){if(drag.mode==='move'&&safe&&selection.size===1)avoid();commit()}
  drag=null;canvas.style.cursor='grab';toolbar();update();
});
function zoom(d){change(()=>state.cam.zoom=clamp(Math.round(state.cam.zoom+d),35,200))}
canvas.addEventListener('wheel',e=>{e.preventDefault();zoom(-Math.sign(e.deltaY)*5)},{passive:false});
document.addEventListener('input',e=>{
  const el=e.target,k=el.dataset.field;if(!k||el.tagName==='SELECT')return;
  if(el.type==='number'&&(!Number.isFinite(el.valueAsNumber)||el.valueAsNumber<+el.min||el.valueAsNumber>+el.max))return;
  begin();const target=field(k);
  target[k]=['range','number'].includes(el.type)?el.valueAsNumber:el.value;
  if(tab==='light')state.light.preset='';
  if(tab==='object'&&['w','d','h'].includes(k))delete current().drape;
  if(tab==='object'&&['x','y','z','rx','ry','rz'].includes(k))followGroup();
  if(k==='name')tree();
  syncFields(el);check();repaint();queuePreview();
});
document.addEventListener('change',e=>{
  const el=e.target,k=el.dataset.field;
  if(el.id==='substrate'){change(()=>switchSubstrate(current(),el.value));return}
  if(el.dataset.lampAxis){change(()=>editDirection(state.light,el));return}
  if(el.id==='activeLight'){lampId=el.value;inspector();toolbar();repaint();return}
  if(el.id==='idColor'){
    const color=el.value.toLowerCase();
    if(color==='#000000'||state.objects.some(o=>o!==current()&&o.idColor===color)){el.value=current().idColor;toast('请选用其他颜色，黑色保留给背景');return}
    change(()=>current().idColor=color);return;
  }
  if(el.dataset.sizing){
    const key=el.dataset.sizing,v=key==='mode'?el.value:el.valueAsNumber;
    if(key!=='mode'&&(!Number.isFinite(v)||v<+el.min||v>+el.max||(key!=='mp'&&!Number.isInteger(v)))){inspector();toast('请检查输入范围');return}
    setPlan({[key]:v,...(key==='mp'?{mode:'area'}:{})});return;
  }
  if(el.dataset.pixel){
    const key=el.dataset.pixel,other=key==='width'?'height':'width';
    const n=Math.round(el.valueAsNumber),linked=formatLock?Math.round(n*state[other]/state[key]):state[other];
    if(![n,linked].every(v=>Number.isFinite(v)&&v>=64&&v<=8192)||n*linked>33554432){
      toast('画幅边长 64–8192 px，总计不超过 33,554,432 像素');el.value=state[key];return;
    }
    if(n!==state[key])setCustom(key==='width'?n:linked,key==='width'?linked:n);
    return;
  }
  if(el.dataset.segment!=null){
    const o=current(),v=el.valueAsNumber;
    if(!hasGrid(o)||!Number.isInteger(v)||v<1||v>MAX_SEGMENTS)return inspector();
    const next=segmentsFor(o.shape,o.segments);
    next[Number(el.dataset.segment)]=v;setSegments(next);return;
  }
  if(el.dataset.part!=null&&chosen.length){
    const i=+el.dataset.part,v=el.valueAsNumber;
    if(!Number.isFinite(v)||Math.abs(v)>2400)return inspector();
    const origin=center(current(),partMode,chosen);
    change(()=>current().vertices=deform(current(),partMode,chosen,[0,1,2].map(j=>i===j?v-origin[j]:0)));
    return;
  }
  if(el.id==='format'){setCustom(...el.value.split(',').map(Number));return}
  if(!k)return;
  if(el.tagName==='SELECT'){
    change(()=>{
      if(k==='shape'){
        const o=current();delete o.drape;if(o.physics==='cloth')o.physics='collider';if(o.name===names[o.shape])o.name=names[el.value];
        [o.w,o.h,o.d]=dims[el.value];o.open=0;delete o.vertices;delete o.segments;chosen=[];if(!editable({shape:el.value}))partMode='object';
      }
      if(k==='physics'&&el.value!=='cloth')delete current().drape;
      field()[k]=k==='product'?el.value==='true':el.value;
    });
  }else{
    if(el.type==='number')el.value=round(field(k)[k]);
    commit();buttons();toolbar();update();
  }
});
function setPlan(changes){
  const plan=outputPlan(state.width,state.height,{...outputPlan(state.width,state.height,state.output),...changes});
  try{
    const size=outputPixels(plan);
    change(()=>Object.assign(state,size,{output:plan}));
  }catch(e){toast(e.message);inspector()}
}
function setCustom(w,h){setPlan({mode:'custom',srcW:w,srcH:h,mp:Number((w*h/1e6).toFixed(3)),edge:Math.max(w,h)})}
function switchTab(name){
  motion.stop();tab=name;
  if(tab!=='object'){partMode='object';chosen=[];tool='select'}
  $('main').classList.remove('foldRight','full');
  toolbar();inspector();repaint();$('#inspector').scrollTop=0;
}
function popup(name,content,wide=false){
  $('#modal-title').textContent=name;$('#modal-content').innerHTML=content;$('#modal').style.width=wide?'920px':'450px';
  if(!$('#modal').open)$('#modal').showModal();
}
const close=()=>$('#modal').close();
function download(blob,file){
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=file;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),20000)
}
function validState(input){
  if(input?.schema!=='eagle.packaging.v1'||!Array.isArray(input.objects)||!input.objects.length||input.objects.length>24)throw Error('请打开本工作台保存的 JSON 工程。');
  const p=sample(1),name=s=>typeof s==='string'?s.slice(0,64):'';
  p.title=name(input.title)||'未命名工程';
  p.chroma=screenColor(input.chroma);
  const num=(x,a,b,d)=>Number.isFinite(x)?clamp(x,a,b):d;
  const col=(x,d)=>/^#[a-f0-9]{6}$/i.test(String(x))?String(x):d;
  p.width=Math.floor(num(input.width,64,8192,1536));p.height=Math.floor(num(input.height,64,8192,1024));if(p.width*p.height>33554432)throw Error('输出画幅过大');
  if(input.output){
    const plan=outputPlan(p.width,p.height,input.output);
    const size=outputPixels(plan);
    if(size.width===p.width&&size.height===p.height)p.output=plan;
  }
  for(const [k,v] of Object.entries(p.cam))p.cam[k]=num(input.cam?.[k],-1200,1200,v);
  for(const [k,a,b] of [['focal',24,110],['pitch',-180,180],['zoom',35,200]])p.cam[k]=clamp(p.cam[k],a,b);
  Object.assign(p.cam,optics(input.cam));
  p.views=(Array.isArray(input.views)?input.views:[]).slice(0,6).map(m=>{
    const cam={...p.cam};
    for(const k in cam)cam[k]=num(m.cam?.[k],-1200,1200,cam[k]);
    cam.zoom=clamp(cam.zoom,35,200);cam.focal=clamp(cam.focal,24,110);cam.pitch=clamp(cam.pitch,-180,180);
    Object.assign(cam,optics(m.cam));
    const width=Math.floor(num(m.width,64,8192,p.width)),height=Math.floor(num(m.height,64,8192,p.height));
    if(!checkSize(width,height))throw Error('机位画幅超出上限。');
    return {cam,width,height};
  });
  for(const [k,v] of Object.entries(p.light)){
    const n=input.light?.[k];
    if(typeof v==='number')p.light[k]=num(n,-1200,1200,v);
    else if(k==='preset')p.light[k]=name(n);
    else if(k==='shadows')p.light[k]=n!==false;
    else p.light[k]=col(n,v);
  }
  p.light.extras=cleanLamps(input.light?.extras);
  p.lampSerial=Math.floor(num(input.lampSerial,0,9999999,0));
  p.objects=input.objects.map(raw=>{
    if(!Object.hasOwn(names,raw.shape))throw Error('工程含未支持的盒型。');
    const o=create(raw.shape);
    for(const k of ['name','brand','subtitle'])o[k]=name(raw[k]);
    for(const k of ['x','y','z','rx','ry','rz','w','h','d','open'])o[k]=num(raw[k],['w','h','d'].includes(k)?sizeMin(o):['y','open'].includes(k)?0:-1200,k==='open'?100:1200,o[k]);
    for(const k of ['paper','ink','accent'])o[k]=col(raw[k],o[k]);
    o.product=!!raw.product;o.visible=raw.visible!==false;
    if(['哑光','缎面','亮膜'].includes(raw.finish))o.finish=raw.finish;
    if(typeof raw.image==='string'&&/^data:image\/(png|jpeg|webp);base64,/.test(raw.image))o.image=raw.image;
    if(['plane','disc'].includes(o.shape))o.h=0;
    if(Object.hasOwn(craftNames,raw.craft))o.craft=raw.craft;
    if(Object.hasOwn(covers,raw.cover))o.cover=raw.cover;
    o.power=num(raw.power,0,100,85);
    if(typeof raw.craftMask==='string'&&/^data:image\/png;base64,/.test(raw.craftMask))o.craftMask=raw.craftMask;
    if(raw.plate&&['panel','block'].includes(o.shape))o.plate=cleanPlate(raw.plate);
    if(raw.carton&&o.shape==='box')o.carton=validateCarton(raw.carton);
    if(o.plate||o.carton)o.plastic=cleanPlastic(raw.plastic);
    if(raw.faces){o.faces={};for(const face of ['side','back','top','left','bottom','liner','cover','coverLeft','coverRight','coverTop','coverRear'])if(typeof raw.faces[face]==='string'&&/^data:image\/(png|jpeg|webp);base64,/.test(raw.faces[face]))o.faces[face]=raw.faces[face]}
    if(o.shape==='model'){
      if(typeof raw.source!=='string')throw Error('此机位缺少模型数据，请载入包含模型的原始 Eagle 工程。');
      o.source=raw.source;
    }
    if(hasGrid(o)&&raw.segments)o.segments=segmentsFor(o.shape,raw.segments);
    if(editable(o)&&raw.vertices){
      if(!Array.isArray(raw.vertices)||raw.vertices.length!==parts(o,'point').length||!raw.vertices.every(v=>Array.isArray(v)&&v.length===3&&v.every(n=>Number.isFinite(n)&&Math.abs(n)<=4800)))throw Error('工程中网格坐标无效。');
      o.vertices=raw.vertices;
    }
    return o;
  });
  p.objects.forEach((o,i)=>restorePhysics(o,input.objects[i]));
  assignIDs(p.objects);
  if(Array.isArray(input.outputOnly)){
    const ids=new Set(input.outputOnly);
    p.outputOnly=p.objects.filter((o,i)=>ids.has(input.objects[i].id)).map(o=>o.id);
  }
  if(input.motion)p.motion=validMotion(input.motion,input.objects,p.objects,p.light.extras);
  return p;
}
function loadProject(project){motion?.stop();change(()=>{state=project;lampId="";setPrimary(state.objects[0].id);tab='object';tool='select'});close()}
async function validateProject(data){
  const p=validState(data);
  for(const source of new Set(p.objects.map(o=>o.source).filter(Boolean))){await prepareModel(source);modelsInMemory.add(source)}
  return p;
}
$('#file').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';if(!file)return;
  try{if(file.size>48*1024*1024)throw Error('工程超过 48 MB。');loadProject(await validateProject(JSON.parse(await file.text())));toast('已打开可编辑工程')}catch(err){toast(err.message)}
};
$('#image').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';if(!file)return;
  const o=current();
  try{
    const url=await asImage(file);change(()=>o.image=url);
  }catch{toast('无法读取贴图，请换一张 PNG 或 JPEG。')}
};


let previewUrl='',previewKey='stage';
function releasePreview(){if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=''}
$('#modal').addEventListener('close',releasePreview);
async function capture(key){
  world.sync(outputState(),tool,selected,grid);await texturesReady();
  if(key==='chroma'){
    world.paintPass('product',state.width,state.height);
    return screenPNG(canvas,state.chroma);
  }
  world.paintPass(key,state.width,state.height);
  return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('渲染失败，请降低分辨率')),'image/png'));
}
async function keyPreview(){
  motion.stop();
  const target=original.active?pinned:'';
  const product=target?await rpc('file',{id:target,role:'product'}):await capture('product');
  if(!target)renderLive();
  releasePreview();previewUrl=URL.createObjectURL(product);
  const initial=target?original.color:state.chroma;
  screenPanel(previewUrl,initial,popup,async color=>{
    if(target){
      if(target!==pinned||!original.active)throw Error('机位已切换，请重新打开色幕图。');
      if(color!==screenColor(initial)){
        busy=true;document.body.inert=true;
        try{
          const result=await original.recolor(color,product);
          await showOriginal(result.id,result.scene,result.stage);
        }finally{busy=false;document.body.inert=false}
      }
    }else if(color!==screenColor(initial))change(()=>state.chroma=color);
    close();toast('色幕图 · '+color.toUpperCase());
  },download);
}
async function preview(key){
  if(key==='chroma')return keyPreview();
  releasePreview();previewKey=key;
  world.sync(state,tool,selected,grid);
  const blob=await capture(key);renderLive();
  previewUrl=URL.createObjectURL(blob);
  popup('输出预览  ·  '+state.width+' × '+state.height,`<div class="segments">${list(previews,(k,n)=>`<button class="${k===key?'on':''}" data-pass="${k}">${n}</button>`)}</div><img src="${previewUrl}" alt="${passes[key]}">`+btns(action('downloadPNG','下载 PNG','download'),action('export','导出全部 ZIP','layers','primary')),true);
}
let applyingShot;
function applyToNode(automatic=false){
  if(applyingShot)return applyingShot;
  if(busy||simulation||drag||lampDrag||handleDrag||world.gizmo.dragging)
    throw Error('请先结束拖动、模拟或导出，再运行工作流。');
  motion?.stop();
  document.activeElement?.blur();
  if(pending)commit();
  document.body.inert=true;
  applyingShot=send(true,automatic).catch(err=>{
    $('#status').textContent='机位同步失败 · '+err.message;
    toast('机位同步失败 · '+err.message);
    throw err;
  }).finally(()=>{applyingShot=null;document.body.inert=false});
  return applyingShot;
}
async function prepareExecution(){
  if(applyingShot)return applyingShot;
  if(busy)throw Error('正在处理包装，请稍后运行。');
  if(original.active)return pinned;
  if(motion?.isPlaying())motion.stop();
  // Importing an original shot or explicitly following the API must keep the
  // original pixels until the user actually edits the 3D scene.
  if(!query('publish').classList.contains('pending')&&!pending&&!simulation&&!busy)return;
  return applyToNode(true);
}
async function send(publish,automatic=false){
  if(!outputState().objects.some(o=>o.product&&o.visible))throw Error('输出范围内需要至少一个可见的产品。');
  if(publish&&!embedded&&!api.canPublish)throw Error('请打开隔离演示服务，或下载 ZIP。');
  close();busy=true;document.body.style.cursor='progress';$('#status').textContent='正在生成同机位素材…';
  try{
    world.sync(state,tool,selected,grid);
    await texturesReady();
    const imgs=[];for(const k of Object.keys(passes))imgs.push(await capture(k));
    const meta=world.manifest(state.width,state.height);
    renderLive();

    const zip=await makeZip(meta,Object.fromEntries(Object.keys(passes).map((k,i)=>[k,imgs[i]])));
    if(publish&&embedded){
      const idMap=await imageData(await capture('ids'));
      const project=new Blob([JSON.stringify({...state,idMap})],{type:'application/json'});
      if(project.size>48*1024**2)throw Error('工程超过 48 MB，请缩小模型或贴图。');
      const result=await rpc('apply',{zip,project});
      query('publish').classList.remove('pending');
      pinned=restoreTarget=result.id;
      showApplied(meta.width,meta.height,meta.products.length);
      $('#status').textContent='已应用到节点 · '+pinned.slice(0,8);
      toast(automatic?'已同步当前视图 · '+meta.width+' × '+meta.height:'已固定当前机位，可以运行工作流');return pinned;
    }
    if(!publish){
      download(zip,'包装工作台-ComfyUI.zip');$('#status').textContent='已导出 5 张图像与场景 JSON';return;
    }
    const res=await fetch('/api/publish',{method:'POST',headers:{'X-Eagle-Packaging':'1','Content-Type':'application/zip'},body:zip});
    const data=await res.json();
    if(!res.ok)throw Error(data.error||'发布失败');
    api.latest=data.id;$('#status').textContent='已发布机位  '+data.id.slice(0,8)+'  ·  '+data.width+' × '+data.height;
    toast('已发布到测试 API，可在左下角读取并检查。');
  }finally{busy=false;document.body.style.cursor='';renderLive();refreshStrip()}
}

let splitters;
async function settings(){
  close();
  if(embedded)await rpc('settings');
  else await openConnection(async(path,body)=>{
    if(location.protocol==='file:'||api.mode==='demo')
      throw Error('离线和演示模式不保存设置。请在 ComfyUI 的包装工作台内配置连接。');
    const response=await fetch('/api'+path,{method:body?'POST':'GET',body,cache:'no-store',
      headers:{'X-Eagle-Packaging':'1','Content-Type':'application/json'}});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(data.error||'请在 ComfyUI 的包装工作台内配置连接。');
    return data;
  });
  await status();
}
async function boot(){
  if(embedded){
    query('designer').hidden=false;
    query('publish').innerHTML=icon('send')+'应用到节点';
    query('publish').title='立即固定当前机位 · Ctrl+Enter。视图有修改时，运行工作流会自动同步。';
    connectNode(async id=>{
      if(id===pinned&&id)return;
      restoreTarget=id;
      if(original.active)original.hide();
      if(!id)pinned='';
      rpc('values',{id}).then(info=>{
        if(restoreTarget===id)showApplied(info[11],info[12],info[13]);
      }).catch(()=>{if(restoreTarget===id)showApplied()});
      if(!id)return;
      try{
        const saved=await rpc('project',{id});
        if(id!==restoreTarget)return;
        if(saved){
          const project=await validateProject(saved);if(history.length&&pinned==='')return;
          loadProject(project);history=[];future=[];buttons();
        }else{
          const scene=await rpc('file',{id,role:'scene'});
          if(id!==restoreTarget)return;
          if(scene.source==='eagle.designer.v1')return showOriginal(id,scene);
          const data=await fromShot(scene,await rpc('file',{id,role:'product'}));
          if(history.length&&pinned==='')return;
          await applyImport(data,true);
          if(checkSize(scene.width,scene.height)){state.width=scene.width;state.height=scene.height;delete state.output;redraw()}
          history=[];future=[];buttons();
        }
        query('publish').classList.remove('pending');
        pinned=id;$('#status').textContent=(saved?'已恢复工程 · ':'固定原机位 · ')+id.slice(0,8);
        refreshBound();
      }catch(err){
        query('publish').classList.remove('pending');
        $('#status').textContent='无法恢复机位，当前视图为草稿 · '+err.message;
        toast('工程恢复失败 · '+err.message);
      }
    },prepareExecution);
    rpc('layout').then(v=>{layout=v.layout||{};splitters.refresh(layout);foldPreview(!!layout.foldPreview);query('channels').hidden=!v.channels}).catch(()=>{});
  }
  await status();
  if(embedded&&!pinned)$('#status').textContent=api.latest?'工作流跟随最新机位 · 点击「读取本机包装」载入视图':'示例场景 · 编辑后运行时自动同步';
}
async function status(){
  try{
    if(location.protocol==='file:'&&!embedded)throw Error('离线模式可导入本地文件并导出 ZIP。');
    if(embedded){
      const data=await rpc('status');api={ok:true,port:data.port,latest:data.shot?.id,mode:'read'};
    }else{
      const res=await fetch('/api/status',{cache:'no-store'});api=await res.json();
    }
  }catch(e){api={ok:false,error:e.message||'未连接本机印前尺。'}}
  $('#api span').textContent=api.ok?(api.mode==='demo'?'测试 API':'只读 API')+' · '+api.port:'离线模式';
  $('#api .dot').classList.toggle('ok',api.ok);
  if(!embedded)query('publish').innerHTML=api.canPublish?icon('send')+'发布机位':icon('download')+'导出素材';
}
async function apiPanel(){
  await status();
  const body=api.ok?`<p class="mono">127.0.0.1:${api.port}　<span class="ok">连接正常</span></p><p>${api.canPublish?'隔离测试环境只替换测试快照。':'只读连接印前尺。编辑结果仅保存在本机。'}</p><p>${api.latest?'最新机位  '+esc(api.latest):'还没有发布机位'}</p>`:`<p>${esc(api.error||'未连接')}</p>`;
  popup('印前尺 · 本机连接',body+btns(action('settings','API 设置','sliders'),action('api','刷新','rotate'),embedded&&!api.ok?action('connect','连接本机 API','send'):'',api.latest?action('latest','读取最新机位','download','primary'):'',embedded&&api.latest&&pinned?action('follow','跟随最新'):''));
}
async function readShot(){
  await status();
  if(!api.latest)return null;
  let info=embedded?(await rpc('status')).shot:await (await fetch('/api/latest')).json();
  if(!/^[a-f0-9]{32}$/.test(info?.id))throw Error('未找到机位，请重新发布');
  const scene=embedded?await rpc('file',{id:info.id,role:'scene'}):await (await fetch('/api/shots/'+info.id+'/scene.json')).json();
  if(scene.schema!=='yqc.scene.v1')throw Error('机位已更新，请重新读取');
  return {...info,scene};
}
async function shotFile(role){
  if(embedded)return rpc('file',{id:shot.id,role});
  const r=await fetch('/api/shots/'+shot.id+'/'+role+'.png');
  if(!r.ok)throw Error('机位已更新，请重新读取');
  return r.blob();
}
async function latest(role){
  if(!role){
    shot=await readShot();if(!shot)return importPanel();
    role=shot.files.stage?'stage':'product';
  }
  if(!Object.hasOwn(passes,role)||!shot.files[role])return;
  const img=await shotFile(role);
  releasePreview();previewUrl=URL.createObjectURL(img);
  popup('印前尺  ·  '+shot.width+' × '+shot.height+'  ·  '+(shot.scene.products?.length||0)+' 件产品',
    `<div class="segments">${list(passes,(k,n)=>shot.files[k]?`<button data-remote="${k}" class="${role===k?'on':''}">${n}</button>`:'')}</div><img src="${previewUrl}" alt="机位预览">`+
    '<p class="note">'+(shot.scene.eagle?'可恢复场景参数。外部模型和贴图请使用原工程。':'保留透明材质与印刷效果，请选「原机位接入节点」。v1 快照仅能近似重建，编辑刀线和透明件请打开「本机工程库」。')+'</p>'+
    btns(action('appendLatest','加入当前场景','add'),action('importLatest','载入三维视图','box'),embedded?action('library','本机工程库','layers'):'',embedded?action('pinLatest','原机位接入节点','send','primary'):'')+
    (embedded?'':btns(action('originalZip','下载原机位 ZIP','download'))),true);
}
async function applyImport(data,replace=false){
  const project=data.project?await validateProject(data.project):await validateProject({...state,objects:data.objects.map(raw=>{
    if(!Object.hasOwn(names,raw.shape))throw Error('包装类型暂不支持。');
    return create(raw.shape,Object.fromEntries(Object.entries(raw).filter(([k,v])=>k!=='id'&&v!==undefined)));
  }),cam:data.cam||state.cam,motion:undefined});
  if(replace){
    if(!data.project){
      project.title='印前尺 · 包装场景';project.views=[];
      if(data.format&&checkSize(data.format.width,data.format.height)){project.width=data.format.width;project.height=data.format.height;delete project.output}
    }
    loadProject(project);
    if(!data.project&&!data.cam){aim(false);redraw()}
  }else{
    if(state.objects.length+project.objects.length>24)throw Error('当前场景最多 24 件，请减少数量后再试。');
    change(()=>{
      const os=project.objects;
      state.objects.push(...os);setPrimary(os[0].id);selection=new Set(os.map(o=>o.id));tab='object';tool='select';
      if(os.length===1&&safe)avoid();
      if(os.length>1&&safe){
        const others=state.objects.filter(o=>!selection.has(o.id)&&o.visible);
        const overlaps=EagleCollision.pairs(state.objects).some(p=>selection.has(p.a)!==selection.has(p.b));
        if(overlaps&&others.length){
          const shift=Math.max(...others.map(o=>o.z+Math.hypot(o.w,o.d)/2))-Math.min(...os.map(o=>o.z-Math.hypot(o.w,o.d)/2))+5;
          for(const obj of os)obj.z+=shift;
        }
      }
      aim(true);
    });
    close();
  }
  $('#status').textContent='已载入 '+project.objects.length+' 件 · 可编辑'+(embedded?' · 运行时自动同步':'');
  toast(data.note||'已载入视图，可在属性中调整尺寸和材质');
}
async function importPanel(){
  const list=embedded||api.mode==='live'?action('library','本机工程库','layers'):'';
  popup('导入包装',`<p class="note">${embedded?(api.ok?'API 已连接 · 请在印前尺发布当前机位。':esc(api.error||'API 未连接。')+' '+action('settings','API 设置','sliders')):''}</p><p class="note">编辑亚克力、PVC 或 PET，优先导入 .yqc 或 .yqcs。也可将工程拖入视图。</p><div class="import-choices">${embedded?action('designer','打开印前尺直连','box'):''}${action('latestOrMessage','读取印前尺已发布机位','download','on')}${list}${action('chooseFile','从文件添加','folder','primary')}</div>
  <label class="import-replace"><input id="replaceScene" type="checkbox">用导入内容替换当前场景（可撤销）</label>
  <p class="note">印前尺　.yqc 产品、.yqcs 场景、机位 ZIP<br>三维模型　自包含 GLB、OBJ<br>工程与贴图　Eagle JSON、PNG、JPG、WebP<br>单张图片作为新盒子的正面贴图。</p>`);
}
async function libraryPanel(){
  const replace=$('#replaceScene')?.checked;
  const result=embedded?await rpc('library'):await (await fetch('/api/library',{headers:{'X-Eagle-Packaging':'1'}})).json();
  if(!Array.isArray(result.items))return popup('本机工程库','<p>当前页面服务尚未提供目录读取。请选择本地 .yqc 或 .yqcs 文件直接导入。</p>'+btns(action('chooseFile','选择工程文件','folder','primary')));
  localItems=result.items;
  popup('本机工程库',`<p class="note">从印前尺「我的资料」读取产品与场景，点击即可加入当前视图。文件保持原样。</p><div class="localList">${localItems.map((f,i)=>`<button data-local="${i}">${icon('box')}${esc(f.name)}<span class="grow"></span><span class="sm">${round(f.size/1024/1024)} MB</span></button>`).join('')||'<p>没有找到可读取的 .yqc 或 .yqcs 文件。</p>'}</div>`+btns(action('chooseFile','从其他位置添加','folder')));
  $('#modal-content').insertAdjacentHTML('beforeend',`<label class="import-replace"><input type="checkbox" id="replaceScene" ${replace?'checked':''}>用导入内容替换当前场景（可撤销）</label>`);
}
async function openLocal(i){
  const item=localItems[i],blob=embedded?await rpc('libraryFile',{id:item.id}):await (await fetch('/api/library/'+item.id,{headers:{'X-Eagle-Packaging':'1'}})).blob();
  await importFiles([new File([blob],item.name)]);
}
async function importFiles(files){
  if(!files.length||busy)return;
  busy=true;
  try{
    const objects=[],notes=[];
    const replace=$('#modal').open&&$('#replaceScene')?.checked;
    let camera,project;
    for(const file of files){
      if(file.size>48*1024**2)throw Error('单个文件超过 48 MB。');
      const name=file.name.replace(/\.[^.]+$/,'').slice(0,44);
      if(/\.(glb|obj)$/i.test(file.name)){
        const model=await readModel(file);modelsInMemory.add(model.source);
        objects.push({shape:'model',product:true,name,...model});
      }else if(/\.(jpg|jpeg|webp|png)$/i.test(file.name)){
        objects.push({shape:'box',product:true,name,image:await asImage(file)});
      }else{
        let data=/\.json$/i.test(file.name)?JSON.parse(await file.text()):await fromFile(file);
        if(data.schema==='eagle.packaging.v1')data={project:data};
        if(data.schema==='yqc.scene.v1')data=await fromShot(data);
        if(files.length===1){camera=data.cam;project=data.project}
        const many=data.project?.objects||data.objects;
        if(!Array.isArray(many)||!many.length)throw Error('未找到可编辑的产品。');
        objects.push(...many);if(data.note)notes.push(data.note);
      }
    }
    await applyImport({objects,project,cam:camera,note:notes.join(' ')},replace);

  }catch(err){popup('导入未完成','<p>'+esc(err.message)+'</p>'+btns(action('chooseFile','重新选择文件')))}
  finally{busy=false;collectModels()}
}
$('#assetsFile').onchange=e=>{const files=[...e.target.files];e.target.value='';importFiles(files)};
$('#maskFile').onchange=async e=>{
  const file=e.target.files[0],o=current();e.target.value='';if(!file)return;
  try{const data=await asImage(file);change(()=>{o.craftMask=data;o.cover='mask'})}catch(err){toast(err.message)}
};
const area=$('#canvas-area');
for(const k of ['dragenter','dragover','dragleave','drop'])document.addEventListener(k,e=>{
  if(!e.dataTransfer?.types.includes('Files'))return;
  e.preventDefault();area.classList.toggle('dragfile',k==='dragenter'||k==='dragover');
  if(k==='drop'&&!original.active)importFiles([...e.dataTransfer.files]);
});
function aim(one){
  const a=one?group():state.objects.filter(o=>o.visible);
  if(!a.length)return;
  const bounds=['x','y','z'].map((k,i)=>{
    const size=['w','h','d'][i];
    const lo=Math.min(...a.map(o=>o[k]-(i===1?0:o[size]/2))),hi=Math.max(...a.map(o=>o[k]+o[size]*(i===1?1:.5)));
    return {mid:(lo+hi)/2,span:hi-lo};
  });
  const [x,y,z]=bounds;
  Object.assign(state.cam,{x:x.mid,y:y.mid,z:z.mid,zoom:clamp(Math.round((state.cam.distance||688)*24/state.cam.focal*74/Math.max(y.span,x.span*state.height/state.width,z.span*.5)),35,200)});
}
function runPhysics(){
  if(!state.objects.some(o=>o.visible&&['rigid','cloth'].includes(o.physics)))return toast('请先给物体选择「刚体」或给平面选择「柔软布料」');
  motion.stop();world.sync(state,tool,selected,grid);
  const solver=createSimulation(state.objects,world);
  begin();busy=true;
  const stop=document.createElement('button');
  stop.id='physics-stop';stop.className='primary';stop.textContent='停止并保留 · Esc 取消';
  $('#canvas-area').appendChild(stop);
  let previous=performance.now(),tick;
  function finish(cancel){
    cancelAnimationFrame(tick);stop.remove();simulation=null;busy=false;
    if(cancel){state=pending.state;pending=null}
    else commit();
    redraw();toast(cancel?'已取消物理模拟':'物理造型已保留 · 可撤销');
  }
  simulation={cancel:()=>finish(true)};
  stop.onclick=()=>finish(false);
  function frameStep(now){
    try{
      const done=solver.step((now-previous)/1000);previous=now;
      renderLive();
      if(done)finish(false);else tick=requestAnimationFrame(frameStep);
    }catch(e){finish(true);toast(e.message)}
  }
  tick=requestAnimationFrame(frameStep);
}
function objectDepth(){
  const o=current(),c=state.cam,a=c.yaw*Math.PI/180,b=c.pitch*Math.PI/180;
  return clamp(Math.round(c.distance-((o.x-c.x)*Math.sin(a)+(o.z-c.z)*Math.cos(a))*Math.cos(b)-
    (o.y+o.h/2-c.y)*Math.sin(b)),10,8000);
}
async function showOriginal(id,scene,stage){
  pinned=restoreTarget=id;
  query('publish').classList.remove('pending');
  const ready=original.show(id,scene,stage);
  showApplied(scene.width,scene.height,1);
  $('#status').textContent='已接收原效果 · 可运行工作流';
  await ready;
}
async function designer(){
  if(!embedded||busy||simulation)return;
  close();motion.stop();
  const result=await rpc('designer');
  if(!result)return;
  busy=true;document.body.inert=true;
  $('#status').textContent='正在接收印前尺设计…';
  try{
    if(result.mode==='effect'){
      const {id,scene}=await designShot(result,screenColor(original.active?original.color:state.chroma));
      await showOriginal(id,scene,result.stage);
      return;
    }
    const data=await fromFile(result.file);
    await applyImport(data,true);
    original.hide();resize();
  }finally{busy=false;document.body.inert=false}
  await applyToNode();
}
const actions={
  designer,
  draft:()=>{original.hide();resize();refreshBound();refreshStrip();$('#status').textContent='已保留原效果 · 修改草稿后运行会替换输出'},
  saveOriginal:()=>original.save(download),
  solo:()=>{
    if(state.outputOnly?.length)return change(()=>delete state.outputOnly);
    const os=group().filter(o=>o.visible);
    if(!os.length)return toast('请先打开所选物体的眼睛');
    change(()=>state.outputOnly=os.map(o=>o.id));
    toast('已限定输出 '+os.length+' 件 · 其他物体仍在编辑视图中');
  },
  foldPreview:()=>{foldPreview(!folded);rememberLayout({foldPreview:folded})},
  customSize:()=>customSize(state,formatLock,popup,(w,h,locked)=>{
    formatLock=locked;close();setCustom(w,h);
    toast('实际输出 '+state.width+' × '+state.height+' px · 对齐 '+state.output.multiple);
  }),
  keyframe:()=>motion.key(),
  dof:()=>change(()=>{state.cam.dof=!state.cam.dof;if(state.cam.dof)state.cam.focus=objectDepth()}),
  focusSelected:()=>change(()=>state.cam.focus=objectDepth()),
  toggleLamp:()=>change(()=>activeLamp().enabled=!activeLamp().enabled),
  removeLamp:()=>change(()=>{state.light.extras=state.light.extras.filter(l=>l.id!==lampId);lampId=''}),
  aimLamp:()=>change(()=>{const o=current();Object.assign(activeLamp(),{tx:o.x,ty:clamp(o.y+o.h/2,-2000,2000),tz:o.z})}),
  liftCloth:()=>change(()=>{const o=current();delete o.drape;o.y=Math.min(1200,60+Math.max(0,...state.objects.filter(a=>a!==o&&a.visible&&a.physics!=='off').map(a=>a.y+a.h)))}),
  flatten:()=>change(()=>delete current().drape),simulate:runPhysics,
  showIDs:()=>preview('ids'),
  saveLegend:()=>download(new Blob([JSON.stringify(outputState().objects.filter(o=>o.visible).map(({id,name,idColor,shape,product})=>({id,name,idColor,shape,product})),null,2)],{type:'application/json'}),'包装工作台-颜色表.json'),
  storeCam:()=>change(()=>{(state.views||=[]).push({cam:{...state.cam},width:state.width,height:state.height});toast('已保存到机位 '+state.views.length+'，随工程一起保存')}),
  undo:()=>travel(history,future),redo:()=>travel(future,history),close,
  copy:copyGroup,all,
  swap:()=>setCustom(state.height,state.width),
  lockRatio:()=>{formatLock=!formatLock;inspector()},
  clearParts:()=>{chosen=[];toolbar();inspector();repaint()},
  gridTemplate:()=>setSegments([3,2,3]),
  singleGrid:()=>setSegments([1,1,1]),
  resetParts:()=>change(()=>{delete current().vertices;chosen=[]}),
  maskFile:()=>$('#maskFile').click(),clearMask:()=>change(()=>delete current().craftMask),
  leftLight:()=>change(()=>Object.assign(state.light,{az:state.cam.yaw-53,el:33,preset:''})),
  rightLight:()=>change(()=>Object.assign(state.light,{az:state.cam.yaw+53,el:33,preset:''})),
  delete:()=>{if(state.objects.length>selection.size)change(()=>{state.objects=state.objects.filter(o=>!selection.has(o.id));setPrimary(state.objects[0].id)})},
  settle:()=>change(()=>{state.objects=EagleCollision.resolve(state.objects)}),
  floor:()=>change(()=>state.objects=EagleCollision.floor(state.objects,selected)),
  safe:()=>{safe=!safe;buttons();toast('拖动后自动避让已'+(safe?'开启':'关闭')+'，碰撞提示持续显示')},
  center:()=>change(()=>current().x=0),
  resetObject:()=>change(()=>{Object.assign(current(),{x:0,z:0,rx:0,ry:0,rz:0});state.objects=EagleCollision.floor(state.objects,selected)}),
  fit:()=>change(()=>aim(false)),aim:()=>change(()=>aim(true)),defaultCam:()=>change(()=>state.cam=sample().cam),
  project:()=>popup('选择初始场景','<p>切换后可撤销。可编辑工程请单独保存。</p>'+['柚子茶 · 双品陈列','单品白棚','青瓷 · 静物'].map((s,i)=>`<button data-sample="${i}">${s}</button>`).join('')),
  settings,channels:async()=>toast(await rpc('channels')),
  left:()=>splitters.toggle('left'),right:()=>splitters.toggle('right'),
  full:()=>{$('main').classList.toggle('full');query('full').classList.toggle('on')},
  labels:()=>{tags=!tags;buttons();repaint()},grid:()=>{grid=!grid;buttons();repaint()},
  image:()=>$('#image').click(),removeImage:()=>change(()=>delete current().image),
  zoom:()=>change(()=>state.cam.zoom=100),plus:()=>zoom(10),minus:()=>zoom(-10),
  save:()=>{download(new Blob([JSON.stringify(state,null,2)],{type:'application/json'}),'包装工作台-工程.json');$('#status').textContent='已保存可编辑工程'},
  load:()=>$('#file').click(),api:apiPanel,latest:()=>latest(),readLocal:()=>latest(),import:importPanel,library:libraryPanel,
  connect:async()=>{await rpc('connect');await apiPanel()},
  follow:async()=>{await rpc('follow');pinned=restoreTarget='';close();query('publish').classList.remove('pending');showApplied();
    const v=await rpc('values',{id:''});showApplied(v[11],v[12],v[13]);$('#status').textContent='跟随印前尺最新机位 · 视图草稿未应用'},
  chooseFile:()=>$('#assetsFile').click(),
  latestOrMessage:async()=>{await status();if(!api.latest)throw Error('印前尺尚未发布机位。请先发布，或从文件导入产品。');await latest()},
  importLatest:async()=>applyImport({...await fromShot(shot.scene,await shotFile('product')),format:shot},true),
  appendLatest:async()=>applyImport(await fromShot(shot.scene,await shotFile('product'))),
  originalZip:async()=>{const result={};for(const role of Object.keys(passes))if(shot.files[role])result[role]=await shotFile(role);download(await makeZip(shot.scene,result),'印前尺-原机位.zip')},
  pinLatest:async()=>{const r=await rpc('pin',{id:shot.id});pinned=restoreTarget=r.id;close();query('publish').classList.remove('pending');
    showApplied(shot.width,shot.height,shot.scene.products?.length||0);
    $('#status').textContent='使用印前尺原机位 · '+pinned.slice(0,8);toast('原始图像已固定到节点，当前视图未替换')},

  auto:()=>change(()=>{
    const o=current(),cam=state.cam;
    Object.assign(state.light,{x:o.x,y:o.y+o.h*.56,z:o.z,az:((cam.yaw-43+540)%360)-180,el:clamp(round(55-8*o.h/o.w),24,60),
      key:o.finish==='亮膜'?82:110,fill:o.finish==='哑光'?59:44,rim:77,ambient:74,shadows:true,preset:''});
    toast('已对准「'+o.name+'」，根据高度和材质调整主光、补光与轮廓光。');
  }),
  shadows:()=>change(()=>state.light.shadows=!state.light.shadows),
  resize:()=>{switchTab('cam');$('#format').focus()},
  output:()=>preview('stage'),downloadPNG:async()=>download(await (await fetch(previewUrl)).blob(),previewKey+'.png'),
  export:()=>send(false),
  publish:()=>embedded?applyToNode():api.canPublish?popup('发布到测试工作台',`<p>将 ${state.width} × ${state.height} 的产品、遮罩、深度、白模和展台发布到独立端口 ${api.port}。测试服务仅保留最后一次发布。</p>${collisions.length?'<p class="warn">当前场景有碰撞，请确认构图。</p>':''}`+btns(action('close','取消'),action('confirmPublish','确认发布','send','primary'))):send(false),
  confirmPublish:()=>send(true),
  help:()=>popup('操作说明',helpKeys()+'<p>左键拖动物体，拖动空白处或按 Alt 拖动可连续翻转视角。R 显示 X 红、Y 绿、Z 蓝旋转环。滚轮调整缩放，右键或 Shift 拖动平移。选择移动工具后拖动 Y 轴可调高度。</p><p>V 选择　W 移动　R 旋转　T 尺寸　1–4 物体/点/边/面　Ctrl 单击多选　Shift 等比调整　Alt 居中缩放　F 适配　G 网格　L 标签　M 最大化　Ctrl+D 复制　Ctrl+Z 撤销</p><p>圆柱和球使用圆形足迹，盒子和拱门使用旋转矩形。碰撞与落地按包围体估算，曲面、开盖和异形边缘可能有偏差。</p><p>产品参与所有输出，摆件只进入展台。保存 JSON 工程可保留图片和参数。修改后运行工作流会自动同步视图，也可点「应用到节点」立即固定机位。动画在动画面板导出独立 ZIP。</p>'),
};
document.addEventListener('click',async e=>{
  const b=e.target.closest('button,[data-id]');
  if(!b||busy)return;
  const d=b.dataset;
  try{
    if(d.original==='chroma')await keyPreview();
    else if(d.original)await original.display(d.original);
    else if(d.act)await actions[d.act]?.();
    else if(d.addLight){if((state.light.extras||[]).length>=6)return toast('最多可添加 6 盏辅助灯');change(()=>lampId=addLamp(state,current(),d.addLight))}
    else if(d.align)setPlan({multiple:+d.align});
    else if(d.bookmark!==undefined)change(()=>{const m=state.views[+d.bookmark];state.cam={...m.cam};state.width=m.width;state.height=m.height;delete state.output});
    else if(d.forget!==undefined)change(()=>state.views.splice(+d.forget,1));
    else if(d.visible)change(()=>{const o=state.objects.find(o=>o.id===d.visible);o.visible=!o.visible});
    else if(d.id)select(d.id,e.ctrlKey||e.metaKey||e.shiftKey);
    else if(d.mode)chooseMode(d.mode);
    else if(d.local!==undefined)await openLocal(+d.local);
    else if(d.lib!==undefined){assets=+d.lib;library()}
    else if(d.shape)change(()=>newObject(d.shape));
    else if(d.sample!==undefined)loadProject(sample(+d.sample));
    else if(d.light)change(()=>Object.assign(state.light,lighting[d.light],{preset:d.light}));
    else if(d.tool){if(partMode!=='object'||tab!=='object')chooseMode('object');tool=d.tool;toolbar();repaint()}
    else if(d.view)change(()=>Object.assign(state.cam,{roll:0,yaw:d.view==='侧面'?90:0,pitch:d.view==='俯拍'?60:d.view==='自由'?14:0}));
    else if(d.tab)switchTab(d.tab);
    else if(d.prop)change(()=>field()[d.prop]=d.val);
    else if(d.pass)await preview(d.pass);
    else if(d.remote)await latest(d.remote);
  }catch(err){
    $('#status').textContent='操作失败';popup('未能完成操作','<p>'+esc(err.message)+'</p>'+action('close','关闭'));
  }
});
document.addEventListener('keydown',e=>{
  if(simulation&&e.key==='Escape'){e.preventDefault();simulation.cancel();return}
  if(original.active||e.defaultPrevented||e.isComposing||e.altKey||e.target.isContentEditable||busy||$('#modal').open)return;
  if(e.target.matches('input:not([type=range]),select,textarea')||e.target.closest('[data-splitter]'))return;
  const k=e.key.toLowerCase(),cmd=e.ctrlKey||e.metaKey;
  if(e.repeat||lampDrag||drag||handleDrag||world.gizmo.dragging)return;
  if(!cmd&&k==='escape'&&$('main').classList.contains('full'))return actions.full();
  if(!cmd&&['a','h','c'].includes(k)){e.preventDefault();switchTab({a:'motion',h:'light',c:'cam'}[k]);return}
  if(!cmd&&k===' '){
    if(tab!=='motion'&&tab!=='cam')switchTab('motion');
    e.preventDefault();$('[data-motion=play]')?.click();return;
  }
  if(k==='enter'&&e.target.dataset.id)return select(e.target.dataset.id);
  if(!cmd&&['1','2','3','4'].includes(k))return chooseMode(Object.keys(modes)[Number(k)-1]);
  const a=cmd?{a:'all',z:e.shiftKey?'redo':'undo',y:'redo',s:'save',d:'copy',enter:embedded?'publish':null}[k]:
    {g:'grid',l:'labels',m:'full',f:'fit',delete:'delete',p:'foldPreview',u:'customSize',o:'output',k:'keyframe','[':'left',']':'right','?':'help'}[k];
  if(a){e.preventDefault();Promise.resolve(actions[a]()).catch(err=>toast(err.message));return}
  if(!cmd&&['v','e','w','r','t'].includes(k)){if(partMode!=='object'||tab!=='object')chooseMode('object');tool={v:'select',e:'move',w:'move',r:'rotate',t:'size'}[k];toolbar();repaint()}
});
document.addEventListener('change',e=>{
  if(e.target.matches('[data-motion-field=frame],#motion-scrub'))needsApply();
});
for(const [key,label] of Object.entries({customSize:'U',help:'?',output:'O',left:'[',right:']'})){
  const el=query(key);el.title=(el.title||el.textContent)+' · '+label;
}
$$('[data-icon]').forEach(el=>el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon)));
$('#strip').innerHTML=list(previews,(k,n)=>`<button data-pass="${k}"><canvas></canvas><span>${n}</span></button>`);
$('#status').textContent='本地工程 · 未发布';
try{
  world=makeWorld(canvas,transform,onLightChange);
  new ResizeObserver(resize).observe($('#canvas-area'));
  if(window.IntersectionObserver)new IntersectionObserver(entries=>{if(entries.at(-1).isIntersecting)resize()}).observe($('#canvas-area'));
  motion=makeMotion({getState:()=>state,change,paint:renderLive,capture,download,toast,setBusy:v=>busy=v,settled:(edited=true)=>{update();if(edited)needsApply()}});
  layout=embedded?{}:layoutPreference();
  splitters=setupSplitters({initial:layout,save:rememberLayout});
  foldPreview(!!layout.foldPreview);
  if(window.IntersectionObserver){
    stripObserver=new IntersectionObserver(entries=>{
      // Comfy can hide and restore a widget in the same frame.
      stripVisible=entries.at(-1).isIntersecting;
      if(stripVisible)resize();
      queuePreview();
    });
    stripObserver.observe($('#strip'));
  }
  library();redraw();boot();
}catch(err){popup('无法启动三维视图','<p>请启用浏览器 WebGL 2 或硬件加速。</p><p>'+esc(err.message)+'</p>');console.error(err)}

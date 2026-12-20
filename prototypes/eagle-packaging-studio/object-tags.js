const palette=['#f44740','#238aff','#29c474','#ffac22','#a35bff','#00c5ce','#fc5694','#acdb27',
  '#8a634f','#3769bb','#38e6ac','#e57942','#ffdc42','#823595','#057e89','#c13b76',
  '#479448','#9ed3fc','#af3028','#786ffb','#acb346','#517a8a','#dfbc91','#f0eafa'];
export function assignIDs(objects){
  const used=new Set(['#000000']);
  for(const o of objects){
    let color=typeof o.idColor==='string'?o.idColor.toLowerCase():'';
    if(!/^#[0-9a-f]{6}$/.test(color)||used.has(color))color=palette.find(c=>!used.has(c));
    used.add(color);o.idColor=color;
  }
}
export function restorePhysics(o,raw){
  o.physics=['rigid','off','collider',...(o.shape==='plane'?['cloth']:[])].includes(raw.physics)?raw.physics:'collider';
  for(const [key,value] of [['bounce',.15],['softness',.65]]){
    o[key]=Number.isFinite(raw[key])?Math.min(1,Math.max(0,raw[key])):value;
  }
  if(o.physics==='cloth'&&Array.isArray(raw.drape)&&raw.drape.length===289&&
    raw.drape.every(v=>Array.isArray(v)&&v.length===3&&v.every(n=>Number.isFinite(n)&&Math.abs(n)<=10000)))
    o.drape=raw.drape;
  if(typeof raw.idColor==='string')o.idColor=raw.idColor;
}
export function tagPanel(o,{section,line,picker,range,btns,action}){
  return section('物理标签',line('参与方式',picker('physics',{
    collider:'碰撞体 · 固定',rigid:'刚体 · 掉落',...(o.shape==='plane'?{cloth:'柔软布料'}:{}),off:'不参与模拟'
  }))+(o.physics==='rigid'?range('弹性','bounce',0,1,'',.05):o.physics==='cloth'?range('柔软度','softness',0,1,'',.05):'')+
  (o.physics==='cloth'?btns(action('liftCloth','抬到上方'),action('flatten','恢复平面')):'')+
  action('simulate','模拟掉落','down','on')+
  '<p class="note">先将刚体或布料置于碰撞体上方。模拟结束后保留造型，可撤销。Esc 取消。</p>')+
  section('物体分区',`<div class="row"><label>识别色</label><input class="tag-color" type="color" id="idColor" aria-label="物体识别色" value="${o.idColor}"><span class="color-code">${o.idColor.toUpperCase()}</span></div>`+
    btns(action('showIDs','查看分区图','layers'),action('saveLegend','颜色表','download'))+
    '<p class="note">颜色只用于识别物体，不改变材质。应用后从包装通道取分区图和对应的颜色提示词。</p>');
}
export function imageData(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(Error('分区图编码失败。'));
    reader.readAsDataURL(blob);
  });
}

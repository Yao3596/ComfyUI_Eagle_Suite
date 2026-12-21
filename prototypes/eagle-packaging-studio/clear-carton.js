import * as T from '../eagle-pose-studio/vendor/three.module.js';

// The YQC stock belongs to the sheet. A single box can have both opaque
// paper and clear panels, including an entirely separate PET cover.
const regular=['front','back','left','right','top','bottom'];
const cover=['cover','coverLeft','coverRight','coverTop','coverRear'];
const hanging=['front','back','left','right','bottom','liner',...cover];
const paperColors={kraft:'#c99d6c',corrugated:'#d1aa78',coated:'#ffffff',grey:'#dfdbd0',
  white:'#fff6e9',linen:'#f7f0df',pearl:'#f7f5f2',hologram:'#e4e1ec',filmStock:'#fffefd'};
const isClear=v=>v==='pet'||v==='pvc';
const hex=v=>typeof v==='string'&&/^#[a-f\d]{6}$/i.test(v);
const limit=(n,min,max,fallback)=>Number.isFinite(n)?Math.min(max,Math.max(min,n)):fallback;
const percent=(n,fallback)=>limit(n,0,100,fallback);
const face=id=>id==='right'?'side':id;

function optical(stock,local,s){
  const pvc=stock==='pvc';
  const base=local?.surface?.color||(stock===s.stock?s.surface?.color:null);
  const c={...s.clearCarton,...local?.clearCarton},dye=percent(c.dye,0)/100;
  const from=hex(base)?base:pvc?'#d2e7ed':'#e0f3ff';
  const to=hex(c.color)?c.color:pvc?'#12986f':'#147de3';
  const channel=(color,i)=>parseInt(color.slice(i,i+2),16);
  const paper='#'+[1,3,5].map(i=>Math.round(T.MathUtils.lerp(channel(from,i),channel(to,i),
    1-(1-dye)**2)).toString(16).padStart(2,'0')).join('');
  return {paper,plastic:{type:stock,light:percent(c.light,pvc?92:98)*(1-.72*dye),
    haze:percent(c.haze,pvc?6:1),polish:pvc?83:96,ink:percent(c.ink,100)}};
}

function glazing(film){
  const frost=film==='frost';
  return {paper:'#e7f5ff',plastic:{type:'pet',light:frost?72:96,haze:frost?85:1,polish:96,ink:100}};
}

// Keep a fixed list of fields. Imported scenes never provide mesh data,
// material programs, texture URLs or arbitrary panel names here.
export function validateCarton(value){
  if(!value||!['box','hangShowcase'].includes(value.kind))return null;
  const hang=value.kind==='hangShowcase';
  const c={kind:value.kind,thickness:limit(value.thickness,.05,20,.4),
    inside:['jade','amber'].includes(value.inside)?value.inside:'none',panels:{}};
  if(hang)Object.assign(c,{
    header:limit(value.header,8,180,29),lip:limit(value.lip,0,5000,24),
    slotW:limit(value.slotW,4,130,32),slotH:limit(value.slotH,1,50,9),
    gauge:limit(value.gauge,.1,1,.3),edge:limit(value.edge,0,5000,13)
  });
  const win=value.window;
  if(!hang&&['oval','diamond','rect','round'].includes(win?.shape)){
    c.window={shape:win.shape,film:['clear','frost'].includes(win.film)?win.film:'open',
      w:limit(win.w,.01,.9,.65),h:limit(win.h,.01,.9,.57),r:limit(win.r,0,5000,10),
      x:limit(win.x,-5000,5000,0),y:limit(win.y,-5000,5000,0)};
  }
  for(const id of hang?hanging:regular){
    const entry=value.panels?.[id];
    if(!hex(entry?.paper))continue;
    const mat=c.panels[id]={paper:entry.paper},p=entry.plastic;
    if(isClear(p?.type))mat.plastic={type:p.type,light:percent(p.light,98),
      haze:percent(p.haze,1),polish:percent(p.polish,96),ink:percent(p.ink,100)};
  }
  return c;
}

function dimensions(o){
  const {w,h,d,carton:c}=o,hang=c.kind==='hangShowcase';
  const header=hang?Math.min(c.header,h*.98):0,H=h-header;
  const t=Math.min(c.thickness,w*.045,d*.055,H*.055);
  if(!hang)return {t,sizes:{front:[w,h],back:[w,h],left:[d,h],right:[d,h],top:[w,d],bottom:[w,d]}};
  const lip=limit(c.lip,Math.min(5,H*.22),H*.5,24);
  const film=Math.min(c.gauge,Math.min(w,d,H)*.02);
  const pad=Math.max(.15*t,.33*film),slot=2*t+pad;
  const span=w-2*(t+pad),depth=d-2*slot,rise=H-t-pad,edge=Math.min(c.edge||12,H*.22,header*.6);
  return {t,H,header,lip,film,slot,span,depth,rise,edge,sizes:{
    front:[w,lip],back:[w,h],liner:[w,h-t],bottom:[w,d],left:[H-t,d-3.22*t],right:[H-t,d-3.22*t],
    cover:[span,rise],coverLeft:[depth,rise],coverRight:[depth,rise],coverTop:[span,depth],coverRear:[span-2*film,edge]
  }};
}

function configuration(s){
  const p=s.params||{},d=p.detail||{},closure=d.closure||{},hang=s.id==='hangShowcase';
  const ids=hang?hanging:regular;
  const stock=id=>s.partMaterials?.[id]?.stock||
    (hang&&!s.partMaterials&&cover.includes(id)?'pet':s.stock);
  const first=ids.find(id=>isClear(stock(id)));
  const window=closure.window??(s.id==='window0005'?'round':'none');
  const glazed=window!=='none'&&['clear','frost'].includes(s.clearCarton?.film);
  if(!first&&!hang&&!glazed)return null;
  return {p,d,closure,hang,ids,stock,first,window,glazed};
}

export const isClearCarton=s=>!!s&&!!configuration(s);

export async function clearCarton(s,o,paint){
  const config=configuration(s);
  if(!config)return null;
  const {p,d,closure,hang,ids,stock,first,window,glazed}=config;
  const main=isClear(s.stock)?optical(s.stock,null,s):
    first?optical(stock(first),s.partMaterials?.[first],s):glazing(s.clearCarton?.film);
  const panels={};
  for(const id of ids){
    const local=s.partMaterials?.[id],type=stock(id);
    if(!isClear(type)){
      const color=local?.surface?.color||(type===s.stock?o.paper:null);
      panels[id]={paper:hex(color)?color:Object.hasOwn(paperColors,type)?paperColors[type]:paperColors.white};
    }else{
      const mat=optical(type,local,s);
      if(JSON.stringify(mat)!==JSON.stringify(main))panels[id]=mat;
    }
  }
  const frame={shape:window,film:s.clearCarton?.film,
    w:Number.isFinite(d.winW)?d.winW/o.w:closure.winWidth/100,
    h:Number.isFinite(d.winH)?d.winH/o.h:closure.winHeight/100,
    r:d.winR??closure.radius,x:d.shiftX,y:d.shiftY};
  const carton=validateCarton({kind:hang?'hangShowcase':'box',panels,window:frame,
    thickness:p.thickness??(hang?.65:main.plastic.type==='pet'?.3:.4),
    lip:p.tuck,edge:p.glue,header:d.header,gauge:d.gauge,slotW:d.slotW,slotH:d.slotH,
    inside:s.clearCarton?.inside??(hang||window!=='none'?'jade':'none')});
  const title=hang?'吊挂展示盒':glazed?'开窗盒':main.plastic.type.toUpperCase()+' 透明盒';
  Object.assign(o,main,{carton,shape:'box',name:title+(o.name?.match(/ · \d+$/)?.[0]||''),
    h:o.h+(hang?carton.header:0),image:'',faces:{}});
  for(const [id,[w,h]] of Object.entries(dimensions(o).sizes)){
    const image=await paint(id,w,h);
    if(!image)continue;
    if(id==='front')o.image=image;
    else o.faces[face(id)]=image;
  }
  return o;
}

const points=ring=>ring.map(([x,y])=>new T.Vector2(x,y));
const polygon=ring=>new T.Shape(points(ring));
const rect=(w,h)=>polygon([[0,0],[w,0],[w,h],[0,h]]);
const half=Math.PI/2;

function hanger(w,h,header,c){
  const r=Math.min(header*.23,w*.085),shape=new T.Shape();
  shape.moveTo(0,0);shape.lineTo(w,0);shape.lineTo(w,h-r);
  shape.absarc(w-r,h-r,r,0,half);shape.absarc(r,h-r,r,half,Math.PI);shape.closePath();
  const a=Math.min(c.slotW/2,w*.34),b=Math.min(c.slotH/2,a*.46,header*.28);
  const end=Math.min(b*.6,a*.24),neck=Math.min(b,a*.5),ring=[];
  // Three half ellipses form the Euro slot. Cut both layers of the card.
  const arc=(x,y,rx,ry,start)=>{
    for(let i=0;i<=12;i++){
      const angle=(start+i/12)*Math.PI;
      ring.push([w/2+x+rx*Math.cos(angle),h-header/2-y-ry*Math.sin(angle)]);
    }
  };
  arc(-a+end,b-end,end,end,.5);
  arc(0,b-2*end,neck,2*(b-end),1);
  arc(a-end,b-end,end,end,-.5);
  shape.holes.push(new T.Path(points(ring)));
  return shape;
}

function aperture(w,h,win){
  const a=w*win.w/2,b=h*win.h/2,r=Math.min(a,b,win.r);
  const x=w/2+T.MathUtils.clamp(win.x,-.9*(w/2-a),.9*(w/2-a));
  const y=h/2-T.MathUtils.clamp(win.y,-.9*(h/2-b),.9*(h/2-b));
  if(win.shape==='diamond')return polygon([[x,y+b],[x+a,y],[x,y-b],[x-a,y]]);
  const shape=new T.Shape();
  if(win.shape==='oval')shape.absellipse(x,y,a,b,0,2*Math.PI);
  else if(win.shape==='round'&&r>0){
    for(const [u,v,n] of [[1,-1,-1],[1,1,0],[-1,1,1],[-1,-1,2]])
      shape.absarc(x+u*(a-r),y+v*(b-r),r,n*half,(n+1)*half);
  }else return polygon([[x-a,y-b],[x+a,y-b],[x+a,y+b],[x-a,y+b]]);
  shape.closePath();
  return shape;
}

// The optional contents in YQC are a procedural ceramic jar, separate
// from the artwork. Keep the lid, foot and gold bands on the same profile.
function jar(root,mesh,inside,w,h,d,y,z){
  if(inside==='none')return;
  const glaze=new T.MeshStandardMaterial({color:inside==='amber'?'#b04c1c':'#258c82',roughness:.21});
  const gold=new T.MeshStandardMaterial({color:'#deaf63',roughness:.3,metalness:.46});
  const profile=[[0,0],[.9,0],[.96,.012],[.99,.04],[1,.08],[1,.139],[1,.151],
    [1,.718],[1,.73],[.99,.75],[.955,.774],[.93,.78],[.93,.792],[.993,.798],
    [1,.81],[1,.966],[.97,.992],[.93,1],[0,1]];
  const g=new T.LatheGeometry(points(profile),72),stride=profile.length-1;
  const material=i=>i===5||i===7||i>=12?1:0;
  // LatheGeometry indexes strips by meridian. Group triangles by finish
  // so all the disconnected metallic bands use a single draw call.
  const sorted=[[],[]],indices=g.index.array;
  for(let j=0;j<indices.length;j+=6)sorted[material(j/6%stride)].push(...indices.subarray(j,j+6));
  g.setIndex(sorted.flat());g.addGroup(0,sorted[0].length,0);g.addGroup(sorted[0].length,sorted[1].length,1);
  const m=mesh(root,g,[glaze,gold],0,y,z);
  m.name='contents';m.scale.set(.4*w,.83*h,.39*d);
}

export function buildClearCarton(root,o,{mesh,art,plastic}){
  const {w,h,d,carton:c}=o,dim=dimensions(o),{t}=dim;
  const open=percent(o.open,0)/100;
  // Each part owns a closed extrusion. The ink is a separate thin layer
  // cut from the same path, so blank pixels never punch out the substrate.
  function panel(parent,id,W,H,gauge,x,y,z,rx=0,ry=0,shape=rect(W,H)){
    const surface=c.panels[id]||o,clear=surface.plastic;
    const material=clear?[plastic(surface),plastic(surface,true)]:
      new T.MeshStandardMaterial({color:surface.paper,roughness:.76});
    const geometry=new T.ExtrudeGeometry(shape,{depth:gauge,bevelEnabled:false,curveSegments:12});
    geometry.translate(-W/2,-H/2,-gauge/2);
    const m=mesh(parent,geometry,material,x,y,z);
    m.name=id;m.rotation.set(rx,ry,0);m.castShadow=!clear;
    const key=face(id),image=id==='front'?o.image:o.faces?.[key];
    if(!image||clear?.ink===0)return m;
    const label=art(key,...dim.sizes[id]);
    Object.assign(label,{transparent:true,opacity:(clear?.ink??100)/100,depthWrite:false,
      side:clear?T.DoubleSide:T.FrontSide,forceSinglePass:true,polygonOffset:true,
      polygonOffsetFactor:-1,polygonOffsetUnits:-1});
    const layer=new T.ShapeGeometry(shape,12);
    const {position,uv}=layer.attributes;
    for(let i=0;i<uv.count;i++){
      let u=position.getX(i)/W,v=position.getY(i)/H;
      // The tray sides fold up from the bottom sheet. The two rear panels
      // fold over their horizontal hinge, reversing both print axes.
      if(c.kind==='hangShowcase'){
        if(id==='right')[u,v]=[v,1-u];
        if(id==='left')[u,v]=[1-v,u];
        if(id==='back'||id==='coverRear')[u,v]=[1-u,1-v];
      }
      uv.setXY(i,u,v);
    }
    layer.translate(-W/2,-H/2,0);
    const print=mesh(m,layer,label,0,0,gauge/2);
    print.name=id+'-ink';print.castShadow=false;
    return m;
  }
  if(c.kind==='hangShowcase'){
    const {H,header,lip,film:f,slot,span,depth,rise,edge}=dim;
    panel(root,'front',w,lip,t,0,lip/2,(d-t)/2);
    panel(root,'bottom',w,d-2*t,t,0,t/2,0,half);
    panel(root,'back',w,h,t,0,h/2,-(d-t)/2,0,Math.PI,hanger(w,h,header,c));
    panel(root,'liner',w,h-t,t,0,(h+t)/2,-d/2+1.5*t,0,0,hanger(w,h-t,header,c));
    for(const sign of [-1,1]){
      const length=d-3*t,height=H-2*t,ledge=Math.min(.22*length,.6*lip);
      const rim=[[0,0],[0,lip-t],[ledge,lip-t],[length*.88,height],[length,height],[length,0]];
      const wall=polygon(rim.map(([u,v])=>[sign>0?u:length-u,v]));
      panel(root,sign>0?'right':'left',length,height,t,sign*(w-t)/2,H/2,t/2,0,sign*half,wall);
    }
    const box=new T.Group();root.add(box);box.position.y=open*(rise+header+4);
    const near=d/2-slot,far=near-depth,bottom=H-rise;
    panel(box,'cover',span,rise,f,0,H-rise/2,near-f/2);
    panel(box,'coverTop',span,depth-f,f,0,H-f/2,-f/2,-half);
    for(const sign of [-1,1]){
      const length=depth-f,height=rise-f,cut=Math.min(edge*.24,length*.33);
      const side=[[0,0],[length-cut,0],[length,cut],[length,height],[0,height]];
      const shape=polygon(side.map(([u,v])=>[sign>0?u:length-u,v]));
      panel(box,sign>0?'coverRight':'coverLeft',length,height,f,
        sign*(span-f)/2,bottom+height/2,-f/2,0,sign*half,shape);
    }
    const width=span-2*f,bevel=Math.min(edge*.33,width*.15);
    const tab=polygon([[bevel,0],[width-bevel,0],[width,edge],[0,edge]]);
    panel(box,'coverRear',width,edge,f,0,H-f-edge/2,far+f/2,0,Math.PI,tab);
    jar(root,mesh,c.inside,span,rise,depth,t,0);
    return;
  }

  const wall=h-t,shape=rect(w,wall);
  const cut=c.window&&aperture(w,wall,c.window);
  if(cut)shape.holes.push(cut);
  const front=panel(root,'front',w,wall,t,0,wall/2,(d-t)/2,0,0,shape);
  if(cut&&c.window.film!=='open'){
    const film=new T.ShapeGeometry(cut,12).translate(-w/2,-wall/2,0);
    const onlyWindow=regular.every(id=>c.panels[id]&&!c.panels[id].plastic);
    const pane=plastic(onlyWindow?o:glazing(c.window.film));
    pane.side=T.DoubleSide;pane.forceSinglePass=true;
    const window=mesh(front,film,pane,0,0,-t/2);
    window.name='window';window.castShadow=false;
  }
  panel(root,'back',w,wall,t,0,wall/2,-(d-t)/2,0,Math.PI);
  for(const sign of [-1,1])panel(root,sign>0?'right':'left',d-2*t,wall,t,
    sign*(w-t)/2,wall/2,0,0,sign*half);
  panel(root,'bottom',w-2*t,d-2*t,t,0,t/2,0,half);
  const hinge=new T.Group();root.add(hinge);
  hinge.position.set(0,wall,-d/2);hinge.rotation.x=-T.MathUtils.degToRad(115*open*(2-open));
  panel(hinge,'top',w,d,t,0,t/2,d/2,-half);
  jar(root,mesh,c.inside,w-2*t,h-2*t,d-2*t,t,0);
}

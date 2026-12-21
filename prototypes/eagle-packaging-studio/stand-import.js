// YQC contours are measured from the top left. Work in millimetres until
// all machining is complete, then normalize once for UVs and later resizing.
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const num=(x,fallback=0,lo=-3000,hi=3000)=>Number.isFinite(x)?clamp(x,lo,hi):fallback;
const pct=(x,defaultValue)=>num(x,defaultValue,0,100);
const mm=x=>Math.round(x*1000)/1000;
const valid=ok=>{if(!ok)throw Error('板材尺寸、刀线或插槽数据无效。')};
const turn=(x,z,deg)=>{
  const a=deg*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
  return [x*c+z*s,z*c-x*s];
};
const points=(n,f)=>Array.from({length:n},(_,i)=>f(i));
const next=(p,i)=>p[(i+1)%p.length];
const clean=p=>p.filter(([x,y],i)=>Math.hypot(x-next(p,i)[0],y-next(p,i)[1])>1e-8);
const translate=(p,x,y)=>p.map(([u,v])=>[u+x,v+y]);
const area=p=>p.reduce((a,[x,y],i)=>a+x*next(p,i)[1]-y*next(p,i)[0],0)/2;
const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(c[0]-a[0])*(b[1]-a[1]);
function bounds(p){
  const xs=p.map(a=>a[0]),ys=p.map(a=>a[1]);
  const x=Math.min(...xs),y=Math.min(...ys);
  return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
}
function contains(r,[x,y]){
  let inside=false;
  for(let i=0;i<r.length;i++){
    const [u,v]=r[i],[a,b]=next(r,i);
    if((v>y)!==(b>y)&&x<u+(a-u)*(y-v)/(b-v))inside=!inside;
  }
  return inside;
}
function crosses(p,q){
  for(let i=0;i<p.length;i++){
    const a=p[i],b=next(p,i);
    const left=Math.min(a[0],b[0]),right=Math.max(a[0],b[0]),top=Math.min(a[1],b[1]),bottom=Math.max(a[1],b[1]);
    for(let j=p===q?i+2:0;j<q.length;j++){
      if(p===q&&!i&&j===q.length-1)continue;
      const c=q[j],d=next(q,j);
      if(left>Math.max(c[0],d[0])||right<Math.min(c[0],d[0])||
        top>Math.max(c[1],d[1])||bottom<Math.min(c[1],d[1]))continue;
      if(cross(a,b,c)*cross(a,b,d)<=0&&cross(c,d,a)*cross(c,d,b)<=0)return true;
    }
  }
  return false;
}
function cut(plate,hole){
  if(!contains(plate.outer,hole[0])||crosses(plate.outer,hole))return false;
  if(plate.holes.some(r=>contains(r,hole[0])||contains(hole,r[0])||crosses(r,hole)))return false;
  plate.holes.push(hole);
  return true;
}
function contour(raw,w,h,preset){
  if(!raw)return preset();
  const holes=raw.holes??[];
  valid(Array.isArray(holes)&&holes.length<=96);
  let budget=4096;
  function read(r){
    valid(Array.isArray(r)&&r.length>=3&&(budget-=r.length)>=0);
    const ring=clean(r.map(p=>{
      valid(Array.isArray(p)&&p.length===2&&p.every(v=>Number.isFinite(v)&&v>=0&&v<=1));
      return [p[0]*w,p[1]*h];
    }));
    valid(ring.length>=3&&Math.abs(area(ring))>1e-9*w*h&&!crosses(ring,ring));
    return ring;
  }
  const outer=read(raw.outer);
  if(area(outer)<0)outer.reverse();
  const plate={outer,holes:[]};
  for(const hole of holes)valid(cut(plate,read(hole)));
  return plate;
}
function ellipse(x,y,rx,ry,n=96){
  return points(n,i=>[x+rx*Math.cos(i*2*Math.PI/n),y+ry*Math.sin(i*2*Math.PI/n)]);
}
function arc(x,y,r,q){
  const n=clamp(Math.ceil(5*Math.sqrt(r)),8,96);
  return points(n+1,i=>{
    const a=(q+i/n)*Math.PI/2;
    return [x+r*Math.cos(a),y+r*Math.sin(a)];
  });
}
function rect(w,h,r=0){
  r=Math.min(r,w/2,h/2);
  if(!r)return [[0,0],[w,0],[w,h],[0,h]];
  return clean([...arc(w-r,r,r,-1),...arc(w-r,h-r,r,0),...arc(r,h-r,r,1),...arc(r,r,r,2)]);
}
// The default cloud is symmetric. Sample its left side and crown, reflect
// the side, and fit the actual curve bounds to the requested print size.
function cloud(w,h){
  const p=[[.13,1],[.13,.955],[.06,.955]];
  function curve(x1,y1,x2,y2,x3,y3){
    const [x,y]=p.at(-1);
    for(let i=1;i<=14;i++){
      const t=i/14,u=1-t;
      const evalAt=(a,b,c,d)=>a*u**3+3*t*u*u*b+3*t*t*u*c+t**3*d;
      p.push([evalAt(x,x1,x2,x3),evalAt(y,y1,y2,y3)]);
    }
  }
  curve(-.02,.955,0,.82,.045,.77);
  curve(-.02,.69,-.014,.57,.074,.5);
  curve(-.011,.36,.06,.245,.18,.23);
  curve(.15,.135,.225,.063,.345,.098);
  const reflected=p.slice(0,-1).reverse().map(([x,y])=>[1-x,y]);
  curve(.36,-.032,.64,-.032,.655,.098);
  p.push(...reflected);
  const b=bounds(p);
  return p.map(([x,y])=>[(x-b.x)*w/b.w,(y-b.y)*h/b.h]);
}
function upright(d,w,h){
  let outer;
  if(d.shape==='arch'){
    const top=ellipse(w/2,h*.375,w/2,h*.375).slice(48);
    outer=[...top,[w,h*.375],[w,h],[0,h]];
  }else if(d.shape==='rect')outer=rect(w,h,num(d.frontRadius,mm(.06*Math.min(w,h)),0,1500));
  else outer=cloud(w,h);
  return {outer,holes:d.hole===false?[]:[ellipse(w*.5,h*.083,w*.041,h*.031,40)]};
}
function deck(d,w,h){
  const radius=num(d.baseRadius,mm(.18*Math.min(w,h)),0,1500);
  const outer=d.baseShape==='rect'?rect(w,h):d.baseShape==='round'?rect(w,h,radius):ellipse(w/2,h/2,w/2,h/2);
  return {outer,holes:[]};
}
function feetFor(d,w,gap,r){
  const count=d.pendingFeet?0:Number.isInteger(d.legs)?clamp(d.legs,0,8):2;
  if(!count)return [];
  const leg=num(d.legWidth,13,.5,300);
  if(Array.isArray(d.feet)&&d.feet.length===count){
    const feet=d.feet.map(f=>({x:num(f?.x,0,-1500,1500),width:num(f?.width,leg,.1,3000),tip:f?.tip}));
    for(const [i,f] of feet.entries()){
      if(Math.abs(f.x)+f.width/2>=w/2-1e-6||
        feet.slice(0,i).some(other=>Math.abs(f.x-other.x)<=(f.width+other.width)/2+1e-6))return [];
    }
    return feet;
  }
  // Uniform feet reserve room for both end caps and the cutting clearance.
  const space=gap+2*r+(count>2?.45:.01);
  const limit=Math.max(.1,Math.min((w*.98-(count-1)*space)/count,w*(count===1?.96:.88/count)));
  const width=Math.min(leg,limit),span=(w*.98-width)/Math.max(1,count-1);
  const pitch=clamp(num(d.pitch,35,1,2000),Math.min(span,width+space),span);
  return points(count,i=>({x:(i-(count-1)/2)*pitch,width}));
}
// Find the bottommost leftward edge at either side of the foot, then
// replace the short run between them. Keep concave shoulders intact.
function appendTab(ring,foot,w,bottom,depth,r){
  const left=w/2+foot.x-foot.width/2,right=left+foot.width;
  function hit(x){
    let y=-Infinity,index=-1;
    for(let i=0;i<ring.length;i++){
      const [u,v]=ring[i],[a,b]=next(ring,i);
      if(u<=x||a>x)continue;
      const height=v+(x-u)*(b-v)/(a-u);
      if(height>y){y=height;index=i}
    }
    valid(index>=0);
    return {index,y};
  }
  const l=hit(left),t=hit(right),path=[[right,t.y]],profile=foot.tip;
  if(r)path.push(...arc(right-r,bottom-r,r,0),...arc(left+r,bottom-r,r,1));
  else if(Array.isArray(profile)&&profile.length>=2&&profile.length<=32&&
    profile.every((p,i)=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&
      p[0]>=0&&p[0]<=1&&p[1]>=0&&p[1]<=.25&&(!i||p[0]<profile[i-1][0]))&&profile.some(p=>p[1]===0)){
    for(const [x,y] of profile)path.push([left+x*foot.width,bottom-y*depth]);
  }else path.push([right,bottom],[left,bottom]);
  path.push([left,l.y]);
  const n=ring.length;
  const keep=(t.index-l.index+n)%n||n;
  for(let k=1;k<=keep;k++)path.push(ring[(l.index+k)%n]);
  return clean(path);
}

// With existing slots the referenced holes already belong to the deck.
// Derive their common seat from oriented bounding rectangles. Off-centre
// feet shift the board relative to the mean of the slot centres.
function seat(d,feet,base){
  const fallback=[num(d.slotX,0,-1500,1500),num(d.slotZ,0,-1500,1500)];
  const refs=d.slotRefs;
  if(d.slotMethod!=='existing'||!Array.isArray(refs)||!refs.length||refs.length>8)return fallback;
  const slots=[];
  for(const index of refs){
    if(!Number.isInteger(index)||index<0||index>=base.innerCount)return fallback;
    const ring=base.plate.holes[index];
    const edges=ring.map(([u,v],i)=>{
      const [a,b]=next(ring,i);
      return {len:Math.hypot(a-u,b-v),deg:Math.atan2(v-b,a-u)*180/Math.PI};
    }).sort((a,b)=>b.len-a.len);
    let best;
    for(const {deg} of edges.slice(0,16)){
      const b=bounds(ring.map(([u,v])=>turn(u,v,-deg)));
      if(!best||b.w*b.h<best.w*best.h-1e-8)best={...b,deg};
    }
    const width=Math.min(best.w,best.h),length=Math.max(best.w,best.h);
    if(width<.15||length<1.25*width||Math.abs(area(ring))<.8*width*length)return fallback;
    const [u,v]=turn(best.x+best.w/2,best.y+best.h/2,best.deg);
    const angle=mm((best.deg+(best.h>best.w?90:0)+270)%180-90);
    slots.push({x:mm(u-base.w/2),z:mm(v-base.h/2),angle});
  }
  const angle=slots[0].angle,x=slots.reduce((a,s)=>a+s.x,0)/slots.length,z=slots.reduce((a,s)=>a+s.z,0)/slots.length;
  if(slots.some(s=>Math.abs(turn(s.x-x,s.z-z,-angle)[1])>.2||
    Math.abs(Math.sin((s.angle-angle)*Math.PI/180))>.045))return fallback;
  const mid=feet.reduce((sum,f)=>sum+f.x,0)/(feet.length||1);
  const [dx,dz]=turn(mid,0,angle);
  return [x-dx,z-dz];
}
function assemble(d,w,h,thickness,base){
  const plate=contour(d.outline,w,h,()=>upright(d,w,h));
  const gap=num(d.clearance,.15,0,4);
  const slotW=d.autoSlot===false?num(d.slotWidth,3.15,.05,40):thickness+gap;
  const generate=d.slotMethod!=='pending'&&d.slotMethod!=='existing';
  const round=d.roundEnds===true||(d.roundEnds==null&&num(d.slotRadius)>0);
  const radius=round&&generate?Math.min(slotW/2,num(d.slotRadius,slotW/2,0,20)):0;
  const feet=feetFor(d,w,gap,radius);
  const tab=feet.length?(d.autoDepth===false?num(d.tabLength,4,.1,80):base.t):0;
  const tipRadius=Math.min(tab,num(d.tabRadius,0,0,80),...feet.map(f=>f.width/2));
  const [sx,sz]=seat(d,feet,base);
  const original=base.plate.holes.length;
  let cutting=generate;
  for(const foot of feet){
    plate.outer=appendTab(plate.outer,foot,w,h+tab,tab,tipRadius);
    if(!cutting)continue;
    const length=d.autoLength===false?num(d.slotLength,13.15,.05,360):foot.width+gap;
    const slot=rect(length+2*radius,slotW,radius).map(([u,v])=>{
      const [x,z]=turn(u+foot.x-length/2-radius,v-slotW/2,num(d.slotAngle,0,-180,180));
      return [base.w/2+sx+x,base.h/2+sz+z];
    });
    // As in the cutter, a conflicting group is skipped as a unit.
    if(!cut(base.plate,slot)){
      base.plate.holes.length=original;
      cutting=false;
    }
  }
  const [x,z]=turn(sx+num(d.x),sz+num(d.z),base.yaw);
  if(tab)plate.tab=tab/(h+tab);
  return {plate,w,h:h+tab,t:thickness,x,y:Math.max(0,base.t+num(d.y)-tab),z,ry:base.yaw+num(d.yaw,0,-360,360)};
}
function finish(d,stock=['#ffffff',100,0,100,100]){
  const [tint,light,haze,polish,ink]=stock;
  const paper=typeof d.tint==='string'&&/^#[0-9a-f]{6}$/i.test(d.tint)?d.tint:tint;
  return {paper,plastic:{type:'acrylic',light:pct(d.transmission,light),haze:pct(d.frost,haze),
    polish:pct(d.edgePolish??d.polish,polish),ink:pct(d.inkCoverage,ink)}};
}
const singles={
  clearCard:{name:'收藏透卡',clear:['#d1e9f9',94,1,55,86],milk:['#e0edf4',63,35,40,86],frosted:['#f6faff',85,78,10,86]},
  acrylicBlock:{name:'亚克力卡砖',clear:['#e3f7fb',96,4,100,100],frosted:['#eaf7fc',80,72,28,100],amber:['#edb973',78,7,90,100]},
  coaster:{name:'亚克力杯垫',clear:['#e2f8ff',92,8,85,100]},
  shikishi:{name:'亚克力色纸',clear:['#ffffff',88,0,94,100]}
};
export function isStand(s){
  const d=s?.params?.detail;
  return s?.id==='stand'||s?.id==='clearCard'||s?.id==='acrylicBlock'||
    (s?.id==='coaster'&&d?.collectStock==='clear')||(s?.id==='shikishi'&&d?.substrate==='acrylic');
}
function single(id,p,d){
  const board=id==='shikishi',coaster=id==='coaster';
  const shape=board?'rect':d.shape??(coaster?'circle':'round');
  const w=p.l,h=!d.outline&&['circle','square'].includes(shape)?w:p.h;
  const plate=contour(d.outline,w,h,()=>{
    let outer;
    if(['circle','oval'].includes(shape))outer=ellipse(w/2,h/2,w/2,h/2,128);
    else if(shape==='diamond')outer=[[w/2,0],[w,h/2],[w/2,h],[0,h/2]];
    else outer=rect(w,h,shape==='round'?num(d.radius,coaster?9:3,0,1500):0);
    return {outer,holes:[]};
  });
  const count=board?0:Math.floor(num(d.count,0,0,6));
  for(let i=0;i<count;i++){
    const pos=d.positions?.[i],a=num(d.holeW,4,.2,500);
    const b=d.holeShape==='circle'||!d.holeShape?a:num(d.holeH,3,.2,500);
    const x=num(pos?.[0],w/2+(i-(count-1)/2)*num(d.pitch,12,.2,1000)),y=num(pos?.[1],num(d.top,8));
    const hole=['slot','rect'].includes(d.holeShape)?translate(rect(a,b,d.holeShape==='slot'?Math.min(a,b)/2:0),x-a/2,y-b/2):
      ellipse(x,y,a/2,b/2);
    cut(plate,hole);
  }
  const spec=singles[id],stock=typeof d.collectStock==='string'&&Object.hasOwn(spec,d.collectStock)?spec[d.collectStock]:null;
  return {id:'front',name:spec.name,w,h,t:p.thickness,plate,horizontal:coaster,
    ...finish(d,Array.isArray(stock)?stock:spec.clear)};
}
function dimensions(...sizes){
  valid(sizes.every(v=>Number.isFinite(v)&&v>0&&v<=3000));
}
function stand(p,d){
  const w=num(d.baseW,108,5,3000),h=!d.baseOutline&&d.baseShape==='circle'?w:num(d.baseD,48,5,3000);
  const t=num(d.baseT,4,.1,30),yaw=num(d.baseYaw,0,-180,180);
  const plate=contour(d.baseOutline,w,h,()=>deck(d,w,h));
  const label=(id,def)=>{
    const name=d.layerNames?.[id];
    return '立牌 · '+(typeof name==='string'&&name.trim()?name.trim().slice(0,32):def);
  };
  const base={id:'base',name:label('base','底座'),horizontal:true,plate,w,h,t,yaw,ry:yaw,innerCount:plate.holes.length,
    ...finish(d.linkMaterial===false?{tint:d.baseTint,transmission:d.baseTransmission,
      frost:d.baseFrost,edgePolish:d.baseEdgePolish}:d)};
  const inserts=d.inserts??[];
  valid(Array.isArray(inserts)&&inserts.length<=5);
  const ids=new Set();
  const parts=[d,...inserts].map((piece,i)=>{
    const id=i?piece?.id:'front';
    valid(typeof id==='string'&&(!i||/^insert[1-5]$/.test(id))&&!ids.has(id));
    ids.add(id);
    const width=i?piece.width:p.l,height=i?piece.height:p.h,depth=i?piece.thickness:p.thickness;
    dimensions(width,height,depth);
    return {id,name:label(id,i?'插板 '+i:'主板'),...assemble(piece,width,height,depth,base),...finish(piece)};
  });
  return [...parts,base];
}
export async function standObjects(s,paint){
  valid(isStand(s)&&s.params);
  const p=s.params,d=p.detail??{};
  dimensions(p.l,p.h,p.thickness);
  const parts=s.id==='stand'?stand(p,d):[single(s.id,p,d)];
  const objects=[];
  for(const {id,name,w,h,t,plate,horizontal,paper,plastic,x=0,y=0,z=0,ry=0} of parts){
    const unit=ring=>ring.map(([u,v])=>[clamp(u/w,0,1),clamp(v/h,0,1)]);
    const image=await paint(id,w,h),back=await paint(id,w,h,true);
    const o={shape:horizontal?'block':'panel',name,product:true,w,h:horizontal?t:h,d:horizontal?h:t,
      x,y,z,rx:0,ry,rz:0,paper,plastic,brand:'',subtitle:'',finish:'亮膜',image,
      plate:{outer:unit(plate.outer),holes:plate.holes.map(unit)}};
    if(plate.tab)o.plate.tab=plate.tab;
    if(back)o.faces={back};
    objects.push(o);
  }
  return objects;
}

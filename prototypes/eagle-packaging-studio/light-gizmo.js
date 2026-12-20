const rad=Math.PI/180,clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const axes=['x','y','z'],colors=['#ed5a56','#29af7b','#348cf7'];
const low=Math.sin(5*rad)*100,limit=Math.cos(5*rad)*100;

// The three fields describe the unit vector from the target towards the
// directional light, in percent. The target itself stays in millimetres.
export function lightVector({az,el}){
  const horizontal=100*Math.cos(el*rad);
  return {x:horizontal*Math.sin(az*rad),y:100*Math.sin(el*rad),z:horizontal*Math.cos(az*rad)};
}

export function setLightAxis(light,axis,value){
  if(!Number.isFinite(value)||!axes.includes(axis))return {az:light.az,el:light.el};
  let az=light.az;
  const p=lightVector(light);
  if(axis==='y')p.y=clamp(value,low,100);
  else{
    // Preserve the requested component while rescaling the other two in
    // their original plane. The lamp always stays at least 5° above ground.
    const other=axis==='x'?'z':'x';
    p[axis]=clamp(value,-limit,limit);
    const rest=Math.max(0,10000-p[axis]**2);
    p.y=clamp(p.y*Math.sqrt(rest)/Math.hypot(p.y,p[other]),low,100);
    p[other]=Math.sign(p[other])*Math.sqrt(Math.max(0,rest-p.y**2));
    if(Math.hypot(p.x,p.z)>1e-5)az=Math.atan2(p.x,p.z)/rad;
  }
  return {az:((az+540)%360)-180,el:clamp(Math.asin(p.y/100)/rad,5,90)};
}

function screenAxes(m){
  const projected=axes.map((_,i)=>[m[i*4],-m[i*4+1]]);
  const lengths=projected.map(([x,y])=>Math.hypot(x,y));
  const used=[],directions=[];
  // When one axis points into the camera or two overlap, fan the handles
  // apart without changing the actual light direction or the camera.
  for(const i of [1,...[0,2].sort((a,b)=>lengths[b]-lengths[a])]){
    const [x,y]=projected[i];
    const base=lengths[i]<.035?(i===1?-1:1)*Math.PI/2:Math.atan2(y,x);
    for(let n=0;n<72;n++){
      const a=base+Math.ceil(n/2)*(n%2?1:-1)*5*rad;
      if(used.every(prev=>Math.cos(prev-a)<.64)){
        directions[i]=[Math.cos(a),Math.sin(a)];used.push(a);break;
      }
    }
  }
  return {projected,directions};
}

function moveLight({initial,handle,dir,span,extra},dx,dy){
  if(!extra){
    if(handle==='sun')return {az:((initial.az+dx*.7)%360+540)%360-180,el:clamp(initial.el-dy*.45,5,90)};
    return setLightAxis(initial,handle,lightVector(initial)[handle]+(dx*dir[0]+dy*dir[1])*100/span);
  }
  const next={...initial};
  for(const [i,axis] of axes.entries()){
    if(handle!=='sun'&&handle!==axis)continue;
    const basis=extra.projected[i];
    const delta=handle==='sun'?dx*basis[0]+dy*basis[1]:(dx*dir[0]+dy*dir[1])/Math.max(.45,Math.hypot(...basis));
    next[axis]=clamp(Math.round((initial[axis]+delta*extra.mmPerPixel)*10)/10,-2000,2000);
  }
  return next;
}

// A sibling of the WebGL canvas can never appear in a PNG, thumbnail or
// animation frame. Keep pointer capture on this root while redrawing handles.
export function makeLightGizmo(canvas,onChange){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.id='light-gizmo';
  svg.setAttribute('aria-label','主光方向');
  svg.style.cssText='position:absolute;inset:0;width:100%;height:100%;z-index:2;pointer-events:none;touch-action:none;user-select:none;overflow:hidden';
  let drag,light,directions,span,extra;
  function finish(e){
    if(!drag||e&&drag.id!==e.pointerId)return;
    const {id,started,current}=drag;drag=null;
    if(svg.hasPointerCapture(id))svg.releasePointerCapture(id);
    if(started)onChange(current,'end');
  }
  svg.addEventListener('pointerdown',e=>{
    const handle=e.target.closest('[data-light-handle]')?.dataset.lightHandle;
    if(e.button!==0||!handle||drag||!e.isPrimary)return;
    e.preventDefault();e.stopPropagation();
    svg.setPointerCapture(e.pointerId);
    const rect=canvas.getBoundingClientRect(),initial=extra?{x:light.x,y:light.y,z:light.z}:{az:light.az,el:light.el};
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,sx:canvas.clientWidth/rect.width,sy:canvas.clientHeight/rect.height,
      handle,dir:directions[axes.indexOf(handle)],initial,current:initial,span,extra};
  });
  svg.addEventListener('pointermove',e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const {x,y,sx,sy,initial,current}=drag;
    const dx=(e.clientX-x)*sx,dy=(e.clientY-y)*sy;
    if(!drag.started&&Math.hypot(dx,dy)<1.5)return;
    const next=moveLight(drag,dx,dy);
    if(Object.keys(next).every(key=>Math.abs(next[key]-current[key])<1e-6))return;
    if(!drag.started){
      if(onChange(initial,'start')===false){finish(e);return}
      drag.started=true;
    }
    drag.current=next;onChange(next,'change');
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture'])svg.addEventListener(name,finish);
  function show(enabled){
    if(enabled){if(!svg.parentNode)canvas.parentNode.append(svg)}
    else{finish();svg.remove()}
  }
  function draw(settings,matrix,target,position=null){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    light=settings;
    const basis=screenAxes(matrix),vector=position?null:lightVector(light);
    extra=position?{projected:basis.projected,mmPerPixel:position.mmPerPixel}:null;
    directions=basis.directions;
    const size=Math.min(w,h),scale=Math.min(1,size/148),arm=clamp(size*.16,29,44)*scale;
    span=Math.max(68,size*.36);
    const anchor=target[2]>=-1&&target[2]<=1?target:[w/2,h/2];
    const padding=arm+14*scale;
    const tip=[w,h].map((edge,k)=>{
      if(position){
        // Lights outside the crop keep a usable handle at the nearest edge.
        const px=position.source[k];
        return clamp(position.source[2]>1?edge-px:px,padding,edge-padding);
      }
      const d=axes.reduce((sum,axis,i)=>sum+vector[axis]*basis.projected[i][k],0);
      return clamp(anchor[k]+size*.0036*d,padding,edge-padding);
    });
    if(tip[0]<120+padding&&h>2*padding+48)tip[1]=Math.max(tip[1],padding+45);
    if(tip[0]>w-112-padding&&h>2*padding+95)tip[1]=Math.min(tip[1],h-padding-46);
    const [cx,cy]=tip;
    const dx=clamp(anchor[0],0,w)-cx,dy=clamp(anchor[1],0,h)-cy;
    let markup=`<line x1="${cx}" y1="${cy}" x2="${cx+dx}" y2="${cy+dy}" stroke="#594528" stroke-width="1.8" opacity=".55" stroke-dasharray="4 4"/>
      <g transform="translate(${cx} ${cy}) scale(${scale})" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="700" font-size="11">`;
    for(const [i,axis] of axes.entries()){
      const [x,y]=directions[i].map(t=>t*arm/scale),color=colors[i];
      markup+=`<g data-light-handle="${axis}" style="cursor:grab;pointer-events:all;touch-action:none">
        <title>沿 ${axis.toUpperCase()} 轴拖动${extra?'灯光':'主光'}</title>
        <line x2="${x}" y2="${y}" stroke="#171e2d" stroke-opacity=".55" stroke-width="4"/>
        <line x2="${x}" y2="${y}" stroke="${color}" stroke-width="2.5"/>
        <circle cx="${x}" cy="${y}" r="13" fill="transparent"/>
        <circle cx="${x}" cy="${y}" r="10" fill="${color}" stroke="white" stroke-width="${drag?.handle===axis?2.5:1}"/>
        <text x="${x}" y="${y+4}" fill="white">${axis.toUpperCase()}</text></g>`;
    }
    svg.setAttribute('viewBox',`0 0 ${w} ${h}`);
    svg.innerHTML=markup+`<g data-light-handle="sun" style="cursor:move;pointer-events:all;touch-action:none">
      <title>${extra?'在镜头平面移动灯光':'拖动主光调整方位和高度'}</title>
      <circle r="12" fill="#283140" stroke="#ffe6a0" stroke-width="1.5"/>
      <circle r="4.5" fill="#ffce65"/>
      <path d="M0 -7v-2M0 7v2M-7 0h-2M7 0h2M5 -5l1.4 -1.4M-5 5l-1.4 1.4M5 5l1.4 1.4M-5 -5l-1.4 -1.4" stroke="#ffce65" stroke-width="1.5" stroke-linecap="round"/>
      </g></g>`;
  }
  return {draw,show};
}

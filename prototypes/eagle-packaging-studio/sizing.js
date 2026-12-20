const options=['custom','area','edge'];
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
export function outputPlan(w,h,value={}){
  const mode=options.includes(value?.mode)?value.mode:'custom';
  const multiple=clamp(Math.round(Number(value?.multiple)||1),1,256);
  const mp=clamp(Number(value?.mp)||Number((w*h/1e6).toFixed(3)),.01,33.55);
  const edge=clamp(Math.round(Number(value?.edge)||Math.max(w,h)),64,8192);
  const srcW=clamp(Math.round(Number(value?.srcW)||w),64,8192);
  const srcH=clamp(Math.round(Number(value?.srcH)||h),64,8192);
  return {mode,multiple,mp,edge,srcW,srcH};
}
export function outputPixels(plan){
  const {mode,multiple:m,mp,edge,srcW:w,srcH:h}=plan;
  const scale=mode==='area'?Math.sqrt(mp*1e6/(w*h)):mode==='edge'?Math.min(1,edge/Math.max(w,h)):1;
  const low=Math.ceil(64/m),limit=Math.floor((mode==='edge'?edge:8192)/m);
  if(limit<low)throw Error('最长边小于可用对齐尺寸。');
  const adjust=n=>clamp(Math.round(n*scale/m),low,limit)*m;
  const width=adjust(w),height=adjust(h);
  if(!Number.isFinite(width*height)||width*height>33554432||Math.max(w,h)*scale>8192+m/2)
    throw Error('对齐后超过 8192 px 或 33,554,432 像素，请降低尺寸。');
  return {width,height};
}
export function outputHTML(state){
  const {mode,mp,edge,multiple}=outputPlan(state.width,state.height,state.output);
  return `<div class="row"><label for="sizingMode">尺寸模式</label><select id="sizingMode" data-sizing="mode">${options.map((m,i)=>`<option value="${m}" ${m===mode?'selected':''}>${['自定义宽高','按百万像素','限制长边'][i]}</option>`).join('')}</select></div>
    ${mode==='edge'?`<div class="row"><label for="longEdge">最长边</label><div class="grow"></div><input id="longEdge" type="number" min="64" max="8192" step="1" data-sizing="edge" value="${edge}"></div>`:''}
    <div class="row"><label for="mp">百万像素</label><div class="grow"></div><input id="mp" type="number" min=".01" max="33.55" step=".01" data-sizing="mp" value="${mode==='area'?mp:(state.width*state.height/1e6).toFixed(3)}" title="输入目标百万像素后自动切换尺寸模式"></div>
    <div class="row"><label for="mult">对齐倍数</label><div class="grow"></div><input id="mult" type="number" min="1" max="256" step="1" data-sizing="multiple" value="${multiple}"></div>
    <div class="size-ratios">${[1,8,16,32,64].map(n=>`<button data-align="${n}" class="${n===multiple?'on':''}">${n===1?'原值':n}</button>`).join('')}</div>
    <div class="row compact"><span class="sm">实际输出</span><div class="grow"></div><b>${state.width} × ${state.height} px</b></div>`;
}

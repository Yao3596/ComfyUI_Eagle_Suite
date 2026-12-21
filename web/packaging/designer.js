// Keep each node's live editor in its own opaque origin, including between sends.
const sessions=new WeakMap();

// This function runs inside the copy of P9 in srcdoc. All editor bindings are
// supplied by the studio closure after its first successful display().
function installDesigner(studio,channel,hostOrigin) {
  const {viewer,editor,motion,stopPlay,spin,toast}=studio;
  const $=id=>document.getElementById(id);
  const post=(type,data={})=>parent.postMessage({channel,type,...data},hostOrigin==='null'?'*':hostOrigin);
  const button=document.createElement('button');
  button.type='button';
  button.id='eagleSendComfy';
  button.className='p-btn';
  button.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M21 3 3 10l7 4 4 7 7-18ZM10 14 21 3"/></svg><span>发送到 ComfyUI</span>';
  button.setAttribute('aria-label','发送到 ComfyUI');
  button.title='发送到 ComfyUI';
  $('pExport').after(button);
  const css=document.createElement('style');
  css.textContent=`
    #packApp #eagleSendComfy{background:#1764ce;color:white;border-color:#1764ce;font-weight:600;gap:.4em}
    #packApp #eagleSendComfy:hover{background:#1255b4}
    #packApp #eagleSendComfy svg{stroke:currentColor;fill:none;width:1.15em;height:1.15em}
    @media(min-width:961px) and (max-width:1580px){
      #packApp .p-head{padding-inline:1.5vw}
      #packApp .p-head nav{gap:1.4vw;font-size:1em}
      #packApp .p-head .p-btn{padding-inline:.62em}
    }
    @media(min-width:961px) and (max-width:1260px),(max-width:845px){
      #packApp .p-head :is(#pLoadProject,#pShareProject){padding:0;width:2.25em}
      #packApp .p-head :is(#pLoadProject,#pShareProject) span{display:none}
      #packApp .p-head .p-actions{gap:5px}
    }
    @media(min-width:961px) and (max-width:1080px),(max-width:680px){
      #packApp #homeBtn b,#packApp #eagleSendComfy svg{display:none}
      #packApp .p-head .p-btn{padding-inline:.45em}
    }
    @media(max-width:530px){
      #packApp .p-head .p-actions{flex:1 1 200px;min-width:0;overflow-x:auto;justify-content:space-between}
      #packApp #eagleSendComfy{order:-1}
      #packApp #mbOpen,#packApp #pReset{padding:0;font-size:0;width:30px}
      #packApp #mbOpen svg{display:block;width:17px;height:17px}
    }
    @media(max-width:435px){
      #packApp #homeBtn{display:none}
      #packApp .p-head{padding-inline:8px}
      #packApp #pExport svg{display:none}
    }`;
  document.head.append(css);

  function pause(){
    stopPlay();
    motion.pause();
    spin(false);
  }
  // Called synchronously between FoldView.render() and the snapshot's resize
  // back to the editor. The scene, projection and fold are the exact PNG pose.
  function readGeometry(){
    const {renderer:r,scene,camera,canvas}=viewer;
    const {width:w,height:h}=canvas;
    if(!r)return viewer.depth?.length===w*h?{w,h,depth:viewer.depth.slice()}:null;
    if(r.getContext().isContextLost()||Math.max(w,h)>r.capabilities.maxTextureSize)return null;
    const T=window.THREE,previous=r.getRenderTarget(),override=scene.overrideMaterial;
    const color=r.getClearColor(new T.Color()),alpha=r.getClearAlpha();
    const target=new T.WebGLRenderTarget(w,h);
    // RGB holds 24-bit linear eye distance. Alpha holds lit clay intensity
    // with zero reserved for the clear color. This also works in ortho.
    const material=new T.ShaderMaterial({
      side:T.DoubleSide,
      uniforms:{
        planes:{value:new T.Vector2(camera.near,camera.far)},
        sun:{value:viewer.sun.clone().transformDirection(camera.matrixWorldInverse)}
      },
      vertexShader:`
        varying float eyeZ;
        varying vec3 eyeNormal;
        void main(){
          vec4 point=vec4(position,1.);
          vec3 n=normal;
          #ifdef USE_INSTANCING
            point=instanceMatrix*point;
            n=mat3(instanceMatrix)*n;
          #endif
          vec4 eye=modelViewMatrix*point;
          eyeZ=-eye.z;
          eyeNormal=normalMatrix*n;
          gl_Position=projectionMatrix*eye;
        }`,
      fragmentShader:`
        varying float eyeZ;
        varying vec3 eyeNormal;
        uniform vec2 planes;
        uniform vec3 sun;
        void main(){
          float t=clamp((eyeZ-planes.x)/(planes.y-planes.x),0.,1.);
          float z=floor(t*16777215.+.5);
          vec3 bytes=vec3(floor(z/65536.),mod(floor(z/256.),256.),mod(z,256.));
          vec3 n=normalize(eyeNormal)*(gl_FrontFacing?1.:-1.);
          float clay=.50+.1*n.y+.37*max(dot(n,sun),0.)+.06*(1.-abs(n.z));
          gl_FragColor=vec4(bytes/255.,clay);
        }`
    });
    try{
      scene.overrideMaterial=material;
      r.setRenderTarget(target);
      r.setClearColor(0,0);
      r.clear();
      r.render(scene,camera);
      const raw=new Uint8Array(w*h*4);
      r.readRenderTargetPixels(target,0,0,w,h,raw);
      const lens=viewer.post?.params;
      return {w,h,raw,near:camera.near,far:camera.far,
        warp:lens?.lens.value.clone(),center:lens?.center.value.clone()};
    }finally{
      scene.overrideMaterial=override;
      r.setRenderTarget(previous);
      r.setClearColor(color,alpha);
      target.dispose();
      material.dispose();
    }
  }
  const png=canvas=>new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  async function encodeGeometry(product,geometry,ctx){
    if(!geometry)return {};
    const {w,h,raw,depth,warp,center}=geometry;
    if(w!==ctx.canvas.width||h!==ctx.canvas.height)return {};
    const bitmap=await createImageBitmap(product);
    ctx.clearRect(0,0,w,h);
    try{ctx.drawImage(bitmap,0,0)}finally{bitmap.close()}
    const frame=ctx.getImageData(0,0,w,h),pixels=frame.data;
    // Match P9's lens UV map before reading a geometric sample. Never blur
    // packed depth bytes, or assign an invented depth to antialiased edges.
    function sample(i){
      const x=i%w,y=h-1-Math.floor(i/w);
      if(!warp?.y)return (x+y*w)*4;
      const u=(2*x+1)/w-1-center.x,v=(2*y+1)/h-1-center.y;
      const a=warp.x*warp.x,k=warp.y*(a*u*u+v*v)/(a+1);
      const sx=Math.floor(x+.5+u*k*w/2),sy=Math.floor(y+.5+v*k*h/2);
      return sx<0||sx>=w||sy<0||sy>=h?-4:4*(sx+sy*w);
    }
    function distance(i,j){
      if(!raw)return depth[i];
      if(!raw[j+3])return 0;
      const code=raw[j]*65536+raw[j+1]*256+raw[j+2];
      return geometry.near+code*(geometry.far-geometry.near)/16777215;
    }
    let near=Infinity,far=0;
    for(let i=0,j=0;i<w*h;i++,j+=4){
      if(!pixels[j+3])continue;
      const offset=raw?sample(i):0,z=distance(i,offset);
      if(!Number.isFinite(z)||z<=0){pixels[j+3]=0;continue}
      near=Math.min(near,z);far=Math.max(far,z);
      if(raw){
        pixels[j]=pixels[j+1]=pixels[j+2]=raw[offset+3];
        pixels[j+3]=255;
      }
    }
    if(!Number.isFinite(near))return {};
    const assets={};
    if(raw){
      ctx.putImageData(frame,0,0);
      const clay=await png(ctx.canvas);
      if(clay)assets.clay=clay;
    }
    // Preserve continuous alpha in product.png. The object mask describes the
    // silhouette even where the substrate is only partially opaque.
    for(let j=0;j<pixels.length;j+=4){
      pixels[j]=pixels[j+1]=pixels[j+2]=pixels[j+3]?255:0;
    }
    ctx.putImageData(frame,0,0);
    assets.mask=await png(ctx.canvas);
    for(let i=0,j=0;i<w*h;i++,j+=4){
      const z=pixels[j+3]?distance(i,raw?sample(i):0):0;
      pixels[j]=pixels[j+1]=pixels[j+2]=z?255-254*(z-near)/(far-near||1):0;
      pixels[j+3]=255;
    }
    ctx.putImageData(frame,0,0);
    const map=await png(ctx.canvas);
    if(map){
      assets.depth=map;
      assets.depthRange={near,far,encoding:'linear view distance, near=255, far=1, background=0'};
    }
    return assets;
  }
  async function capture(mode){
    if(!studio.commitDims())throw Error('请先修正尺寸。');
    pause();
    studio.flush();
    const state=studio.getState(),name=studio.designName(state);
    if(mode==='edit'){
      const project=await window.PackProject.encode({...state,camera:viewer.cameraState()});
      return {mode,file:new File([project],name+'.yqc',{type:project.type})};
    }
    const camera=viewer.cameraState(),{l:length,w:width,h:height}=studio.nominal(state);
    const dimensions={length,width,height};
    const framed=$('pImageFrame').checked;
    const opts={fit:framed&&$('pImageFit').checked,size:framed?window.PackMotion.output(state.motion):null};
    const {hideShadow,fitImage}=viewer;
    let product,effect,geometry;
    try{
      viewer.hideShadow=true;
      product=await viewer.snapshot({...opts,eaglePass:()=>{
        // P9 orbits the model in front of a stationary lens. Express the
        // inverse transform in the same Y-up frame as the node channels.
        const lens=viewer.camera,T=window.THREE;
        if(lens?.isCamera&&Number.isFinite(viewer.eagleYaw)){
          const q=new T.Quaternion().setFromEuler(new T.Euler(-viewer.angle,viewer.eagleYaw,camera.roll*Math.PI/180,'YXZ'));
          const eye=lens.position.clone().applyQuaternion(q);
          Object.assign(camera,{position:eye.toArray(),target:[0,0,0],up:new T.Vector3(0,1,0).applyQuaternion(q).toArray(),
            zoom:lens.zoom,type:camera.ortho?'orthographic':'perspective',focalLength:12/Math.tan(camera.fov*Math.PI/360),
            projectionMatrix:lens.projectionMatrix.toArray(),near:lens.near,far:lens.far});
        }
        try{geometry=readGeometry()}catch(e){console.warn('印前尺几何通道未能渲染',e)}
      }});
      viewer.hideShadow=hideShadow;
      effect=hideShadow||viewer.settings.shadow===false?product:await viewer.snapshot(opts);
    }finally{
      Object.assign(viewer,{hideShadow,fitImage});
      viewer.invalidate();
    }
    if(!product||!effect)throw Error('渲染失败，请调低画幅尺寸后重试。');
    const image=await createImageBitmap(effect),canvas=document.createElement('canvas');
    try{
      canvas.width=image.width;canvas.height=image.height;
      const ctx=canvas.getContext('2d');
      await motion.paintBackground(ctx);
      ctx.drawImage(image,0,0);
      const stage=await png(canvas);
      if(!stage)throw Error('效果图编码失败，请调低画幅尺寸后重试。');
      const result={mode,product,stage,name,camera,dimensions,fold:viewer.f,kind:state.id};
      Object.assign(result,await encodeGeometry(product,geometry,ctx));
      if(!result.depth||!result.clay||!result.mask)
        throw Error('无法生成完整几何通道。请确认产品在画面内，启用 WebGL 或降低输出尺寸，也可勾选「作为可编辑模型」。');
      return result;
    }finally{
      image.close();
      canvas.width=canvas.height=0;
    }
  }
  let busy=false;
  button.onclick=()=>{if(!busy)post('send')};
  window.addEventListener('message',async e=>{
    if(e.source!==parent||e.origin!==hostOrigin||e.data?.channel!==channel||busy)return;
    const {type,mode,id}=e.data;
    if(type==='hide'){pause();return}
    if(type!=='capture'||!['edit','effect'].includes(mode))return;
    busy=true;
    editor.inert=true;
    try{post('result',{id,result:await capture(mode)})}
    catch(err){
      const error=err.message||'发送失败，请重试。';
      toast(error);
      post('error',{id,error});
    }finally{editor.inert=false;busy=false}
  });
  window.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!e.defaultPrevented&&!e.isComposing&&!document.querySelector('dialog[open]')){
      e.preventDefault();
      post('back');
    }
  });
  post('ready');
}

function instrument(html,channel){
  const ready="finishedArt=true;display(incoming?pilotState(incoming):state);editor.inert=false;$('pExport').disabled=$('pShareProject').disabled=false;";
  const controls='return {sync,stop,refreshColors:()=>showSwatches(opts,getState().bg)};';
  if(!html.includes(ready)||!html.includes(controls)||!/<head>/i.test(html))
    throw Error('未识别到印前尺 P9 设计页，请选择完整的离线 HTML 文件。');
  // Reuse the native still-image compositor, including custom photo backgrounds.
  const backdrop=`return {sync,stop,pause,refreshColors:()=>showSwatches(opts,getState().bg),
    async paintBackground(ctx){
      if(opts.mode==='image')await picture.decode();
      if(opts.mode!=='alpha')drawBackground(ctx,opts,getState().bg,picture);
    }};`;
  const bridge=`(${installDesigner.toString()})({
    viewer,editor,motion,stopPlay,spin,toast,commitDims,designName,nominal,
    getState:()=>state,flush:()=>{if(renderTicket)repaint()}
  },${JSON.stringify(channel)},${JSON.stringify(location.origin)});`;
  const policy="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; worker-src blob:; connect-src blob: data:; base-uri 'none'; form-action 'none'";
  const snapshot='async snapshot({fit=true,size}={}) {';
  const encode="return await new Promise(resolve=>this.canvas.toBlob(resolve,'image/png'));";
  if(html.includes(snapshot)&&html.includes(encode)){
    html=html.replace(snapshot,'async snapshot({fit=true,size,eaglePass}={}) {')
      .replace(encode,()=>`eaglePass?.();${encode}`);
  }
  const yaw='const rotate=new M().makeRotationY(-this.restYaw*pose+this.yaw);';
  return html.replace(yaw,'this.eagleYaw=this.restYaw*pose-this.yaw;'+yaw)
    .replace(/<head>/i,`<head><meta http-equiv="Content-Security-Policy" content="${policy}">`)
    .replace(controls,()=>backdrop).replace(ready,()=>ready+'\n'+bridge);
}

function createSession(){
  const host=document.createElement('div');
  host.className='eagle-pack-designer';
  const root=host.attachShadow({mode:'open'});
  root.innerHTML=`<style>
    :host{all:initial}*{box-sizing:border-box}[hidden]{display:none!important}
    dialog{inset:0;margin:0;padding:0;border:none;width:100%;height:100%;max-width:none;max-height:none;
      font:14px/1.5 "Segoe UI","Microsoft YaHei",sans-serif;color:#eef4ff;background:#181c25}
    dialog[open]{display:flex;flex-direction:column}dialog::backdrop{background:#111620}
    header{display:flex;gap:16px;align-items:center;flex-wrap:wrap;padding:8px 16px;border-bottom:1px solid #353e51}
    button,input{font:inherit;cursor:pointer;color:inherit;accent-color:#478fff}
    button{border:1px solid #414d64;background:#262e3e;border-radius:7px;padding:6px 13px}
    button:hover{background:#323f58}label{display:flex;align-items:center;gap:6px;cursor:pointer}
    input[type=checkbox]{width:16px;height:16px;margin:0}
    output{margin-left:auto;color:#b5c6e3;font-size:13px}output.error{color:#ffbc91}
    iframe{flex:1;width:100%;min-height:0;border:0;background:#fff}
    section{margin:auto;padding:26px;width:min(92%,480px);background:#232a38;border:1px solid #384358;border-radius:14px}
    h2{font-size:19px;margin:0}p{color:#bfcee4}input[type=file]{width:100%}
    @media(max-width:780px){header{gap:6px 12px;padding:7px 10px;justify-content:space-between}output{order:3;margin:0;width:100%}}
  </style><dialog aria-label="印前尺包装设计">
    <header><button id="designerBack" title="返回并保留本次编辑（Esc）">← 返回节点</button>
      <output role="status"></output>
      <label><input type="checkbox" id="designerEdit">作为可编辑模型</label>
    </header>
    <section><h2>选择印前尺设计页</h2>
      <p>请选择印前尺目录里的 releases/P9.html 或兼容的 index.html。文件只在此窗口中打开，原文件保持不变。</p>
      <input type="file" id="designerFile" aria-label="选择印前尺 HTML" accept=".html,.htm">
    </section>
    <iframe hidden title="印前尺设计页" sandbox="allow-scripts allow-downloads allow-modals" referrerpolicy="no-referrer"></iframe>
  </dialog>`;
  const find=s=>root.querySelector(s);
  const dialog=find('dialog'),frame=find('iframe'),picker=find('section'),status=find('output');
  const toggle=find('#designerEdit'),file=find('#designerFile');
  document.body.append(host);
  const channel=crypto.getRandomValues(new Uint32Array(4)).join('-');
  let active,resolve,loaded=false,ready=false,busy=false,request=0,timer;
  const tell=data=>frame.contentWindow?.postMessage({channel,...data},'*');
  function message(text,error=false){
    status.className=error?'error':'';
    status.textContent=text;
  }
  function explain(){
    message(toggle.checked?'发送 YQC 工程，节点将重新渲染材质和灯光。':'发送当前 3D 视角的透明产品图和效果图，保留印前尺的材质和灯光。');
  }
  function finish(value){
    if(!active)return;
    if(ready&&!value)tell({type:'hide'});
    request++;
    busy=toggle.disabled=false;
    dialog.close();
    resolve(value);
    active=resolve=null;
  }
  function fallback(error){
    clearTimeout(timer);
    loaded=ready=false;
    picker.hidden=false;frame.hidden=true;
    file.value='';
    message(error,true);
  }
  function load(source){
    try{
      const html=instrument(source,channel);
      picker.hidden=true;frame.hidden=false;
      loaded=true;
      message('正在打开印前尺…');
      timer=setTimeout(()=>fallback('设计页未能启动，请重新选择完整的 P9 离线版。'),45000);
      frame.srcdoc=html;
    }catch(e){fallback(e.message)}
  }
  function receive(e){
    if(e.source!==frame.contentWindow||e.origin!=='null'||e.data?.channel!==channel||!loaded)return;
    const {type,id,result,error}=e.data;
    if(type==='ready'){
      clearTimeout(timer);
      ready=true;
      explain();
      return;
    }
    if(!active||!ready)return;
    if(type==='back')return finish(null);
    if(type==='send'&&!busy){
      busy=toggle.disabled=true;
      message(toggle.checked?'正在打包可编辑工程…':'正在渲染透明产品图和效果图…');
      tell({type:'capture',mode:toggle.checked?'edit':'effect',id:++request});
    }else if(busy&&id===request){
      busy=toggle.disabled=false;
      if(type==='error')return message(String(error),true);
      if(type==='result'&&(
        toggle.checked&&result?.mode==='edit'&&result.file instanceof File&&/\.yqc$/i.test(result.file.name)||
        !toggle.checked&&result?.mode==='effect'&&result.product instanceof Blob&&result.stage instanceof Blob&&typeof result.name==='string'
      ))return finish(result);
      message('设计页返回的数据不完整，请重试。',true);
    }
  }
  window.addEventListener('message',receive);
  for(const ev of ['keydown','keyup','pointerdown','wheel'])dialog.addEventListener(ev,e=>e.stopPropagation());
  dialog.oncancel=e=>{e.preventDefault();finish(null)};
  find('#designerBack').onclick=()=>finish(null);
  toggle.onchange=explain;
  file.onchange=async()=>{
    const page=file.files[0];
    if(!page)return;
    try{load(await page.text())}catch{fallback('读取失败，请重新选择印前尺 HTML 文件。')}
  };
  return {
    open(source){
      if(active)return active;
      active=new Promise(done=>{resolve=done});
      dialog.showModal();
      if(!loaded&&source)load(source);
      else if(ready)explain();
      return active;
    },
    dispose(){
      finish(null);
      clearTimeout(timer);
      window.removeEventListener('message',receive);
      host.remove();
    }
  };
}

export async function openDesigner(owner,source){
  if(!sessions.has(owner))sessions.set(owner,createSession());
  return sessions.get(owner).open(source);
}

export function disposeDesigner(owner){
  sessions.get(owner)?.dispose();
  sessions.delete(owner);
}

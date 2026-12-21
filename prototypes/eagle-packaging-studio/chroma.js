const hex=/^#[a-f0-9]{6}$/i;
export const screenColor=value=>typeof value==='string'&&hex.test(value)?value.toLowerCase():'#00ff00';

// Use the existing transparent pass. A lit plane or the geometric mask would
// tint the product, cast shadows on the key, or fill in transparent plastic.
export function paintScreen(canvas,image,color){
  const ctx=canvas.getContext('2d');
  ctx.fillStyle=screenColor(color);
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
}

export function screenPNG(image,color){
  const canvas=document.createElement('canvas');
  canvas.width=image.naturalWidth||image.width;
  canvas.height=image.naturalHeight||image.height;
  paintScreen(canvas,image,color);
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
    canvas.width=canvas.height=0;
    if(blob)resolve(blob);else reject(Error('色幕图编码失败，请缩小画幅'));
  },'image/png'));
}

export function screenPanel(url,initial,popup,apply,download){
  popup('色幕图 · 产品抠像',`<div class="key-image"><img id="keyImage" alt="色幕预览" src="${url}"></div>
    <div class="key-settings row">
      <button data-key="#00ff00"><i style="background:#00ff00"></i>绿幕</button>
      <button data-key="#0000ff"><i style="background:#0000ff"></i>蓝幕</button>
      <label>自定义 <input id="keyPicker" type="color" aria-label="自定义幕色"></label>
      <input id="keyHex" aria-label="色幕 HEX 色值" maxlength="7" spellcheck="false">
      <div class="grow"></div>
      <button id="saveKey">下载 PNG</button>
      <button id="confirmKey" class="primary">应用幕色</button>
    </div>
    <p class="note">按产品原始透明度合成。幕色用于「包装通道 → 色幕图」和色幕帧序列。透明产品图和展台图保持原样。</p>`,true);
  const get=id=>document.getElementById(id);
  const picker=get('keyPicker'),input=get('keyHex'),img=get('keyImage');
  const save=get('saveKey'),confirm=get('confirmKey');
  function select(value){
    if(!value.startsWith('#'))value='#'+value;
    const valid=hex.test(value);
    input.setAttribute('aria-invalid',String(!valid));
    save.disabled=confirm.disabled=!valid;
    if(!valid)return;
    picker.value=value.toLowerCase();
    if(document.activeElement!==input)input.value=value.toUpperCase();
    img.style.background=value;
    for(const btn of document.querySelectorAll('[data-key]'))
      btn.setAttribute('aria-pressed',String(btn.dataset.key===picker.value));
  }
  for(const btn of document.querySelectorAll('[data-key]'))btn.onclick=()=>select(btn.dataset.key);
  input.oninput=()=>select(input.value.trim());
  input.onblur=()=>{if(!confirm.disabled)input.value=picker.value.toUpperCase()};
  picker.oninput=()=>select(picker.value);
  select(screenColor(initial));
  const task=fn=>async()=>{
    const color=picker.value;
    save.disabled=confirm.disabled=true;
    try{await fn(color)}
    catch(err){document.querySelector('#modal-content .note').textContent=err.message}
    finally{save.disabled=confirm.disabled=false}
  };
  confirm.onclick=task(apply);
  save.onclick=task(async color=>{
    await img.decode();
    download(await screenPNG(img,color),'色幕-'+color.slice(1).toUpperCase()+'.png');
  });
}

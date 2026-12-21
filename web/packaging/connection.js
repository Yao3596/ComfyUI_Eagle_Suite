// The host owns the form. Credentials stay outside the sandbox and the graph.
export function layoutPreference(layout) {
  const name='eagle.packaging.panels.v1';
  try {
    if(!layout) return JSON.parse(localStorage.getItem(name)||'{}');
    const width=n=>Number.isFinite(n)?Math.max(0,Math.min(540,n)):null;
    localStorage.setItem(name,JSON.stringify({
      left:width(layout.left),right:width(layout.right),
      foldLeft:layout.foldLeft===true,foldRight:layout.foldRight===true,foldPreview:layout.foldPreview===true
    }));
  }catch{/* Browsers may disable storage. */}
  return {};
}

let active;
export function openConnection(request) {
  if(active)return active;
  const host=document.createElement('div');
  host.className='eagle-pack-settings';
  const root=host.attachShadow({mode:'open'});
  root.innerHTML=`<style>
    :host{all:initial}*{box-sizing:border-box}
    dialog{color-scheme:dark;background:#191c24;color:#eef4ff;font:14px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;
      width:min(470px,95vw);padding:22px 24px;border:1px solid #394155;border-radius:14px;box-shadow:0 18px 80px #0008}
    dialog::backdrop{background:#050813a6}h2{font-size:18px;margin:0}small{font:600 10px Arial;letter-spacing:1.6px;color:#80baff}
    p{font-size:13px;color:#b4c1d6;margin:14px 0}section,nav{display:flex;align-items:center;gap:10px}section{justify-content:space-between}
    nav{justify-content:flex-end;border-top:1px solid #303644;padding-top:16px;margin-top:16px}
    label{display:block;margin:12px 0 5px;font-weight:600}input,button,code{font:inherit;border-radius:6px;border:1px solid #363d50;color:#edf3fe;padding:7px 13px}
    input,code{background:#101219;min-width:0;width:100%;font-family:Consolas,monospace}code{color:#a4b4cf;flex:2}#port{flex:1}
    button{cursor:pointer;background:#262b37}button:hover{border-color:#699ff8}#save{background:#287cea;border-color:#287cea}
    button:disabled,input:disabled{opacity:.58;cursor:default}#close{background:transparent;border:none;font-size:20px;color:#bbcae0}
    #status{padding:10px 12px;border-radius:6px;background:#101925;color:#9dcbff;display:block;margin-top:15px;font-size:13px}
    #status.error{color:#ffb888}#status.ok{color:#64e3bd}#source{font-weight:400;font-size:12px;color:#9cb4d8;margin-left:10px}
    :focus-visible{outline:2px solid #599eff;outline-offset:2px}
  </style><dialog aria-labelledby="heading">
    <section><div><small>EAGLE SUITE　/　LOCAL API</small><h2 id="heading">印前尺 · API 设置</h2></div><button id="close" aria-label="关闭">×</button></section>
    <p>① 双击印前尺 comfy 目录里的「启动工作台API.cmd」，保持终端开启。<br>② 在「展示 → 本地 API · 节点读取」测试连接。首次显示「待配对」时，把终端配对码填到印前尺，点「启用本页密钥」。</p>
    <label for="port">本机地址与端口</label>
    <section><code>127.0.0.1</code><input id="port" type="number" min="1024" max="65535" required disabled></section>
    <label for="key">API Key<span id="source"></span></label>
    <input id="key" type="password" autocomplete="new-password" spellcheck="false" maxlength="96" placeholder="留空使用本机配置" disabled>
    <output id="status" role="status">正在读取本机设置…</output>
    <p>③ 同一台电脑的默认端口可留空密钥测试。其他端口请从印前尺复制完整 API 密钥。密钥仅保存在本机。<br>④ 印前尺「发布当前机位」后，点「读取本机包装」。要编辑透明板和刀线，请用「导入包装 → 本机工程库」。</p>
    <nav><button id="test" disabled>测试连接</button><button id="save" disabled>测试并保存</button></nav>
  </dialog>`;
  const $=id=>root.getElementById(id);
  const dlg=root.querySelector('dialog');
  document.body.appendChild(host);
  dlg.showModal();
  active=new Promise(resolve=>dlg.onclose=()=>{
    $('key').value='';
    host.remove();
    active=null;
    resolve(true);
  });
  $('close').onclick=()=>dlg.close();
  for(const ev of ['keydown','keyup','pointerdown','wheel'])dlg.addEventListener(ev,e=>e.stopPropagation());
  let config;
  function message(text,cls=''){$('status').className=cls;$('status').textContent=text}
  function update(busy){
    $('test').disabled=busy;
    $('save').disabled=$('key').disabled=$('port').disabled=busy||config.locked;
    $('source').textContent=Number($('port').value)===config.port?
      ({environment:'由启动环境提供',platform:'已识别印前尺密钥',saved:'已保存 · 留空沿用',none:'尚未配置'})[config.source]||'':'已切换端口';
  }
  $('port').oninput=()=>{update(false);message('请核对新端口并重新测试。')};
  $('key').oninput=()=>message('填写完成后请测试连接。');
  async function send(save){
    const port=$('port').valueAsNumber;
    if(!$('port').reportValidity())return;
    update(true);message('正在连接本机服务…');
    try{
      const data=await request('/settings',JSON.stringify({port,key:$('key').value.trim(),save}));
      if(data.saved){config=data;$('key').value=''}
      const unsaved=!data.saved&&(port!==config.port||$('key').value.trim());
      message((data.saved?'已保存':'测试成功')+' · 印前尺 v1 · '+(data.latest?'已发布机位':'等待发布')+
        (unsaved?'。点「测试并保存」启用此配置。':''),'ok');
    }catch(e){message(e.message,'error')}
    finally{update(false)}
  }
  $('test').onclick=()=>send(false);
  $('save').onclick=()=>send(true);
  request('/settings').then(data=>{
    config=data;
    $('port').value=data.port;
    update(false);
    message(data.locked?'当前由启动环境指定连接，可直接测试。':'此处只填 API 密钥，不能使用终端配对码。');
  }).catch(e=>message(e.message,'error'));
  return active;
}

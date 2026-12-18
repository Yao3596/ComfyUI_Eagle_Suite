import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { createApp, h, reactive, ref, onBeforeUnmount } from "../lib/vue.esm-browser.js";
import { isComfyDefaultTheme } from "./eagle_vue_theme.js";
import { createManifest, editManifest, naturalSortItems, moveItem, gridVertices, moveVertex,
  acceptExecution, createPreviewQueue, SPACING_LIMITS } from "./collage_model.js";

const NODE = 'EagleImageCollage', TITLE = '🦅 图像拼贴工作台';
const sessions = new WeakMap();
const HIDDEN = { hidden:true, vueNode:"never", hideInPanel:true };
const MIN_HEIGHT=350, MAX_HEIGHT=4096;
let nextWidgetId=0;
const CSS=`
.ec-root{box-sizing:border-box;width:100%;height:100%;min-width:0;min-height:0;contain:size;display:flex;flex-direction:column;overflow:hidden;background:var(--eagle-vue-bg,var(--comfy-menu-bg,#101116));color:var(--eagle-vue-text,var(--input-text,#e4e7ee));font:12px/1.4 system-ui,sans-serif;--ec-border:var(--eagle-vue-border,var(--border-color,#303441));--ec-panel:var(--eagle-vue-panel,var(--comfy-input-bg,#181b23));--ec-accent:var(--eagle-vue-primary,#2f82db)}
.ec-root *{box-sizing:border-box}.ec-root button,.ec-root input,.ec-root select{font:inherit;color:inherit;accent-color:var(--ec-accent)}
.ec-toolbar,.ec-footer{display:flex;align-items:center;gap:6px;padding:8px 10px;flex:none;background:var(--ec-panel);border-bottom:1px solid var(--ec-border)}
.ec-toolbar{flex-wrap:wrap}.ec-toolbar strong{margin-right:6px;font-size:12px}.ec-spacer{flex:1}.ec-btn,.ec-root select{border:1px solid var(--ec-border);background:var(--eagle-vue-surface-alt,var(--comfy-input-bg,#232733));border-radius:5px;padding:5px 9px;cursor:pointer;white-space:nowrap;min-height:28px}
.ec-btn:hover,.ec-btn:focus-visible{border-color:var(--ec-accent)}.ec-btn.active,.ec-btn.primary{border-color:var(--ec-accent);background:var(--eagle-vue-primary-deep,#294f8f)}.ec-btn:disabled{opacity:.4;cursor:default}
.ec-workspace{flex:1;min-height:0;min-width:0;display:grid;grid-template-columns:166px minmax(0,1fr) 176px;overflow:hidden}.ec-sources,.ec-inspector{min-height:0;overflow:auto;padding:8px;scrollbar-width:thin;overscroll-behavior:contain;background:var(--ec-panel)}.ec-sources{border-right:1px solid var(--ec-border)}.ec-inspector{border-left:1px solid var(--ec-border)}
.ec-section-title{font-size:10px;color:var(--eagle-vue-muted,#949db0);font-weight:700;letter-spacing:.06em;margin:4px 0 8px}.ec-list{display:flex;flex-direction:column;gap:6px}.ec-card{position:relative;display:grid;grid-template-columns:48px minmax(0,1fr) 21px;align-items:center;gap:6px;min-height:54px;padding:4px;border:1px solid var(--ec-border);border-radius:6px;cursor:pointer;background:var(--eagle-vue-surface,#191b23)}
.ec-card.active{border-color:var(--ec-accent);background:var(--eagle-vue-selected,#243451)}.ec-card.drag-over{box-shadow:inset 0 3px #78aaff}.ec-card img{width:48px;height:42px;object-fit:contain;display:block;border-radius:3px;background:#080b10}.ec-card .ec-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px}.ec-card small{display:block;color:var(--eagle-vue-muted,#9299aa);font-size:9px}.ec-remove{border:0;background:none;color:#aab1c1!important;padding:2px;cursor:pointer}.ec-empty-list{padding:8px 0;color:var(--eagle-vue-muted,#9299aa);font-size:11px}
.ec-stage{min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:#080a0f;position:relative}.ec-stage-head{padding:7px 10px;display:flex;gap:8px;align-items:center;color:#9aa6bb;font-size:10px;border-bottom:1px solid var(--ec-border);flex:none}.ec-viewport{flex:1;min-height:0;min-width:0;position:relative;display:flex;align-items:center;justify-content:center;padding:14px;overflow:hidden;background:repeating-conic-gradient(#151822 0% 25%,#1b1f2b 0% 50%) 0 0/18px 18px}
.ec-image-wrap{position:relative;display:block;flex:none;max-width:100%;max-height:100%;line-height:0;box-shadow:0 8px 30px #0008}.ec-preview{display:block;width:100%;height:100%;object-fit:fill;user-select:none;pointer-events:none}.ec-overlay{position:absolute;inset:0;width:100%;height:100%;overflow:visible;touch-action:none}.ec-cell{fill:transparent;stroke:#ffffff40;stroke-width:1;vector-effect:non-scaling-stroke;cursor:pointer}.ec-cell.active{stroke:#49b1ff;stroke-width:2;fill:#42a5ff0b}.ec-vertex{fill:#fff;stroke:#168cf0;stroke-width:2;vector-effect:non-scaling-stroke;cursor:move}.ec-vertex:hover{fill:#8dd4ff}.ec-empty{max-width:310px;text-align:center;color:#9ba6b8;line-height:1.8;font-size:12px}.ec-empty b{display:block;font-size:24px;color:#667995;margin-bottom:10px}.ec-empty p{margin:4px 0}.ec-empty .ec-btn{margin-top:14px}
.ec-field{display:flex;flex-direction:column;gap:4px;margin-bottom:9px;font-size:10px;color:var(--eagle-vue-muted,#a2aabb)}.ec-field input:not([type=checkbox]),.ec-field select{width:100%;min-width:0;background:var(--eagle-vue-input,var(--comfy-input-bg,#0d1016));border:1px solid var(--ec-border);border-radius:4px;padding:5px 6px;color:var(--eagle-vue-text,#e4e7ee);height:28px}.ec-field input[type=range]{padding:0;height:18px}.ec-field input[type=color]{padding:2px}.ec-field-inline{display:grid;grid-template-columns:1fr 1fr;gap:7px}.ec-check{display:flex;align-items:center;gap:6px;margin:9px 0;font-size:11px}.ec-divider{border:0;border-top:1px solid var(--ec-border);margin:12px 0}.ec-transform-buttons{display:grid;grid-template-columns:1fr 1fr;gap:5px}.ec-transform-buttons .ec-btn{padding:4px 5px;font-size:10px}.ec-hint{font-size:10px;line-height:1.6;color:var(--eagle-vue-muted,#9299aa);margin:5px 0 9px}.ec-footer{border-top:1px solid var(--ec-border);border-bottom:0;min-height:33px;font-size:10px;overflow:hidden}.ec-message{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--eagle-vue-muted,#9ba6ba)}.ec-error{color:#ffb29b!important}.ec-file{display:none}.ec-dialog{padding:0;width:min(1460px,96vw);height:min(960px,92vh);max-width:96vw;max-height:94vh;border:1px solid #455269;border-radius:10px;background:#101116;box-shadow:0 20px 100px #000b;overflow:hidden}.ec-dialog::backdrop{background:#000a}.ec-dialog-host{width:100%;height:100%;min-height:0}.ec-compact .ec-toolbar strong{display:none}@media(max-width:760px){.ec-workspace{grid-template-columns:135px minmax(0,1fr) 154px}.ec-toolbar{gap:4px;padding:6px}.ec-toolbar .ec-btn{padding:4px 6px}.ec-sources,.ec-inspector{padding:6px}}
`;
function installStyle(){if(document.getElementById('eagle-collage-style'))return;const style=document.createElement('style');style.id='eagle-collage-style';style.textContent=CSS;document.head.append(style);}
function stateWidget(node){return node.widgets?.find(w=>w.name==='collage_data');}
function hideState(node){const w=stateWidget(node);if(!w)return;w.hidden=true;w.type='hidden';w.options||={};Object.assign(w.options,HIDDEN);w.computeSize=()=>[0,-4];w.draw=()=>{};if(w.inputEl)w.inputEl.hidden=true;node.widgets.splice(0,node.widgets.length,...node.widgets);}
function connectionSignature(node){return JSON.stringify((node.inputs||[]).filter(i=>['images','masks'].includes(i.name)).map(i=>[i.name,i.link??null]));}
function fileURL(d){if(!d?.filename)return '';const q=new URLSearchParams({filename:d.filename,subfolder:d.subfolder||'',type:d.type||'input'});return api.apiURL('/view?'+q);}
async function checkedJSON(response){if(!response.ok) {let error;try{error=await response.json();}catch{}throw new Error(error?.error||error?.message||`请求失败 (${response.status})`);}const data=await response.json();if(data.success===false)throw new Error(data.error||data.message||'拼贴渲染失败');return data;}
function parseUI(value){try{return typeof value==='string'?JSON.parse(value):value;}catch{return null;}}
function readManifest(raw){
  try{return {manifest:createManifest(raw),error:''};}
  catch(error){
    const parsed=parseUI(raw)||{},settings={...parsed.settings};
    for(const [key,max] of Object.entries(SPACING_LIMITS)){
      const value=settings[key]??0,number=Number(value);
      if(typeof value==='boolean'||!Number.isFinite(number)||!Number.isInteger(number)||number<0||number>max)settings[key]=0;
    }
    return {manifest:createManifest({...parsed,settings}),error:`配置未载入：${error.message}。原始配置已保留；可将超限间距重置为 0。`};
  }
}

function createStore(node){
  const initial=readManifest(stateWidget(node)?.value);
  const view=reactive({manifest:initial.manifest,importError:initial.error,selected:'',preview:'',layout:null,error:'',backendError:'',notice:'',ready:false,busy:false,uploading:false,exporting:false,drag:'',drop:'',connected:!!node.inputs?.some(i=>i.name==='images'&&i.link!=null)});
  let disposed=false,dialog=null,dialogApp=null,revisionAtCreation=view.manifest.revision;
  const aborts=new Set();
  const downloadURLs=new Map();
  function write(){const w=stateWidget(node);if(w)w.value=JSON.stringify(view.manifest);node.setDirtyCanvas?.(true,true);}
  function commit(next){if(disposed||view.importError)return;node.graph?.beforeChange?.();view.manifest=next;write();node.graph?.afterChange?.();view.error='';if(!next.items.some(i=>i.id===view.selected))view.selected=next.items[0]?.id||'';schedule();}
  function edit(fn){if(view.importError)return;try{commit(editManifest(view.manifest,fn));}catch(error){view.error=error.message;}}
  function resetInvalidSpacing(){if(!view.importError)return;view.importError='';commit(editManifest(view.manifest,m=>{m.input_signature=connectionSignature(node);}));}
  const queue=createPreviewQueue({current:()=>view.manifest,fetchPreview:async(manifest,signal)=>{
    view.busy=true;return checkedJSON(await api.fetchApi('/eagle_collage/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(manifest),signal}));
  },accept:data=>{view.busy=false;view.preview=data.preview;view.layout=data.layout;view.error='';},fail:error=>{view.busy=false;view.error=error.message;}});
  function schedule(){queue.invalidate();view.busy=false;if(view.importError||!view.ready||!view.manifest.items.length){if(view.importError||!view.manifest.items.length){view.preview='';view.layout=null;}return;}view.busy=true;queue.schedule();}
  async function capabilities(){const control=new AbortController();aborts.add(control);try{const data=await checkedJSON(await api.fetchApi('/eagle_collage/capabilities',{signal:control.signal}));if(disposed)return;if(data.version!==1)throw new Error('拼贴后端版本不匹配，请重启 ComfyUI 并刷新页面');view.ready=true;view.backendError='';view.error='';schedule();}catch(error){if(!disposed&&!control.signal.aborted){view.ready=false;view.backendError='拼贴后端尚未加载，请重启 ComfyUI 后刷新页面。'+(error.message||'');}}finally{aborts.delete(control);}}
  async function importFiles(files){
    if(view.importError)return;
    const incoming=Array.from(files||[]).filter(f=>f.type.startsWith('image/'));
    if(!incoming.length){view.error='请选择或粘贴图片文件';return;}
    if(view.uploading)return;
    if(view.manifest.items.length+incoming.length>64){view.error='最多支持 64 张图片，请先删除部分素材';return;}
    const control=new AbortController();aborts.add(control);view.uploading=true;view.error='';let imported=[];
    try{
      for(const file of incoming){
        const form=new FormData();form.append('image',file,file.name);form.append('type','input');form.append('subfolder','eagle_collage');
        const data=await checkedJSON(await api.fetchApi('/upload/image',{method:'POST',body:form,signal:control.signal}));
        if(!data.name)throw new Error('上传接口未返回文件名');
        const d={filename:data.name,subfolder:data.subfolder||'eagle_collage',type:data.type||'input'};
        imported.push({id:globalThis.crypto?.randomUUID?.()||`file-${Date.now()}-${Math.random().toString(16).slice(2)}`,source:'file',...d,name:file.name,preview:d,fit:view.manifest.settings.mode==='comic'?'cover':'contain'});
      }
    }catch(error){if(!disposed&&!control.signal.aborted)view.error='导入失败：'+error.message;}
    finally{aborts.delete(control);if(!disposed){view.uploading=false;if(imported.length){const err=view.error;edit(m=>{m.items.push(...imported);if(['grid','comic'].includes(m.settings.mode)&&m.items.length>m.settings.rows*m.settings.cols){m.settings.rows=Math.ceil(m.items.length/m.settings.cols);m.settings.vertices=[];}});view.selected=imported[0].id;if(err)view.error=err;}}}
  }
  async function download(format){if(view.importError||!view.ready||!view.manifest.items.length||view.exporting)return;edit(m=>{m.settings.format=format;});const snapshot=createManifest(view.manifest),control=new AbortController();aborts.add(control);view.exporting=true;try{
    const response=await api.fetchApi('/eagle_collage/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(snapshot),signal:control.signal});
    if(!response.ok){await checkedJSON(response);return;}
    const blob=await response.blob();if(disposed)return;const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`eagle-collage.${format==='jpeg'?'jpg':format}`;a.click();downloadURLs.set(url,setTimeout(()=>{URL.revokeObjectURL(url);downloadURLs.delete(url);},1000));
  }catch(error){if(!disposed&&!control.signal.aborted)view.error=error.message;}finally{aborts.delete(control);if(!disposed)view.exporting=false;}}
  function restore(){queue.invalidate();const loaded=readManifest(stateWidget(node)?.value);view.manifest=loaded.manifest;view.importError=loaded.error;view.error='';revisionAtCreation=view.manifest.revision;view.selected=view.manifest.items[0]?.id||'';schedule();}
  function executed(data){const incoming=parseUI(data?.collage_state?.[0]);if(view.importError||!acceptExecution(view.manifest,incoming))return;
    queue.invalidate();view.busy=false;view.manifest=createManifest(incoming);view.selected=view.manifest.items.some(i=>i.id===view.selected)?view.selected:view.manifest.items[0]?.id||'';write();
    const preview=data?.collage_preview?.[0];if(preview)view.preview=fileURL(preview);schedule();
  }
  function connectionsChanged(){if(disposed)return;const signature=connectionSignature(node);view.connected=!!node.inputs?.some(i=>i.name==='images'&&i.link!=null);
    if(view.manifest.input_signature!==signature){edit(m=>{m.input_signature=signature;if(!m.items.some(i=>i.source==='linked'))m.linked_initialized=false;});view.notice=view.connected?'连接已更新；正常执行节点后更新上游素材':'已断开上游；保留素材快照';}}
  function closeDialog(){if(!dialog)return;const old=dialog;dialog=null;dialogApp?.unmount();dialogApp=null;old.remove();}
  function openDialog(){if(dialog){dialog.focus();return;}dialog=document.createElement('dialog');dialog.className='ec-dialog';const host=document.createElement('div');host.className='ec-dialog-host';dialog.append(host);document.body.append(dialog);dialog.addEventListener('close',closeDialog,{once:true});dialog.addEventListener('cancel',event=>{event.preventDefault();closeDialog();},{once:true});dialogApp=createApp(Editor,{store,expanded:true});dialogApp.mount(host);dialog.showModal();}
  function dispose(){disposed=true;queue.dispose();for(const c of aborts)c.abort();aborts.clear();for(const [url,timer] of downloadURLs){clearTimeout(timer);URL.revokeObjectURL(url);}downloadURLs.clear();closeDialog();}
  const store={view,edit,commit,schedule,restore,executed,connectionsChanged,importFiles,download,openDialog,closeDialog,dispose,capabilities,resetInvalidSpacing};
  view.selected=view.manifest.items[0]?.id||'';
  // Empty state has no previous connection identity. Saved workflow identity is restored by onConfigure.
  if(!view.importError&&!view.manifest.input_signature&&revisionAtCreation===0){view.manifest.input_signature=connectionSignature(node);write();}
  return store;
}

const Editor={props:['store','expanded'],setup(props){
  const {store}=props,v=store.view,input=ref(null),viewport=ref(null),available=reactive({width:300,height:300}),defaultTheme=ref(isComfyDefaultTheme());
  let observer=null,dragPoint=null;
  const syncTheme=()=>{defaultTheme.value=isComfyDefaultTheme();};
  const themeObserver=new MutationObserver(syncTheme);
  for(const el of [document.documentElement,document.body])if(el)themeObserver.observe(el,{attributes:true,attributeFilter:['class','style','data-theme','data-color-palette']});
  const themeTimer=setInterval(syncTheme,1200);
  function observe(el){if(viewport.value===el)return;observer?.disconnect();viewport.value=el;if(el){observer=new ResizeObserver(entries=>{available.width=Math.max(1,entries[0].contentRect.width-28);available.height=Math.max(1,entries[0].contentRect.height-28);});observer.observe(el);}}
  onBeforeUnmount(()=>{observer?.disconnect();themeObserver.disconnect();clearInterval(themeTimer);dragPoint=null;if(!props.expanded)store.dispose();});
  const button=(label,fn,extra={})=>h('button',{type:'button',class:'ec-btn',onClick:fn,...extra},label);
  function field(label,key,min,max,step=1){return h('label',{class:'ec-field'},[label,h('input',{type:'number','aria-label':label,min,max,step,value:v.manifest.settings[key],onChange:e=>{const value=Number(e.target.value);if(!Number.isFinite(value)||!Number.isInteger(value)||value<min||value>max){v.error=`${label}需要 ${min}–${max} 范围内的整数`;e.target.value=v.manifest.settings[key];return;}store.edit(m=>{m.settings[key]=value;if(key==='rows'||key==='cols')m.settings.vertices=[];});}})]);}
  function itemEdit(patch){store.edit(m=>{const item=m.items.find(i=>i.id===v.selected);if(item)Object.assign(item,patch);});}
  function choose(){input.value?.click();}
  function dropFile(e){e.preventDefault();if(e.dataTransfer?.files?.length)store.importFiles(e.dataTransfer.files);v.drag='';v.drop='';}
  function dragMove(event){if(dragPoint===null||!v.layout)return;event.preventDefault();event.stopPropagation();const box=event.currentTarget.getBoundingClientRect(),s=v.manifest.settings,l=v.layout;
    const x=(event.clientX-box.left)/box.width*l.width,y=(event.clientY-box.top)/box.height*l.height;
    const next=moveVertex(v.manifest,dragPoint,(x-s.padding)/(l.width-2*s.padding),(y-s.padding)/(l.height-2*s.padding));if(next)store.commit(next);
  }
  function endPoint(e){if(dragPoint===null)return;dragPoint=null;e.currentTarget.releasePointerCapture?.(e.pointerId);}
  function reorder(from,to){const list=v.manifest.items;const a=list.findIndex(i=>i.id===from),b=list.findIndex(i=>i.id===to);if(a>=0&&b>=0&&a!==b)store.edit(m=>{m.items=moveItem(m.items,a,b);});v.drag='';v.drop='';}
  return ()=>{
    const m=v.manifest,s=m.settings,selected=m.items.find(i=>i.id===v.selected),layout=v.layout;
    const capacity=['grid','comic'].includes(s.mode)&&m.items.length>s.rows*s.cols;
    const message=v.importError||v.error||v.backendError||(capacity?`当前 ${s.rows} × ${s.cols} 格不足以容纳 ${m.items.length} 张图片，请增加行列`:'')||(v.uploading?'正在上传本地素材…':v.busy?'正在生成预览…':v.notice||`${m.items.length} 张图片 · ${v.ready?'预览服务已就绪':'检查预览服务…'}`);
    const width=layout?.preview_width||layout?.width||1,height=layout?.preview_height||layout?.height||1;
    const scale=Math.min(available.width/width,available.height/height,1);
    const points=s.vertices.length?s.vertices:gridVertices(s.rows,s.cols);
    return h('section',{class:['ec-root',props.expanded?'ec-expanded':'ec-compact',defaultTheme.value?'eagle-vue-default-blue':''],tabindex:0,'aria-label':TITLE,
      onPointerdown:e=>e.stopPropagation(),onKeydown:e=>e.stopPropagation(),onWheel:e=>e.stopPropagation(),onDragover:e=>e.preventDefault(),onDrop:dropFile,
      onPaste:e=>{const files=Array.from(e.clipboardData?.files||[]).filter(f=>f.type.startsWith('image/'));if(files.length){e.preventDefault();store.importFiles(files);}}},[
      h('input',{ref:input,class:'ec-file',type:'file',multiple:true,accept:'image/*',onChange:e=>{store.importFiles(e.target.files);e.target.value='';}}),
      h('header',{class:'ec-toolbar'},[
        h('strong',TITLE),button(v.uploading?'导入中…':'+ 导入',choose,{disabled:v.uploading,title:'选择图片，也可拖入或粘贴'}),
        ...[['h','横向'],['v','纵向'],['grid','宫格'],['comic','漫画']].map(([value,label])=>button(label,()=>store.edit(m=>{m.settings.mode=value;m.settings.vertices=[];}),{class:['ec-btn',s.mode===value?'active':''],'aria-pressed':s.mode===value})),
        h('span',{class:'ec-spacer'}),button('PNG',()=>store.download('png'),{disabled:!v.ready||!m.items.length||v.exporting,title:'下载 PNG'}),button('JPG',()=>store.download('jpeg'),{disabled:!v.ready||!m.items.length||v.exporting,title:'下载 JPG'}),
        button(props.expanded?'关闭大窗':'大窗 ↗',props.expanded?store.closeDialog:store.openDialog),
      ]),
      h('div',{class:'ec-workspace'},[
        h('aside',{class:'ec-sources'},[
          h('div',{class:'ec-section-title'},`素材 · ${m.items.length} / 64`),
          button('文件名自然排序',()=>store.edit(m=>{m.items=naturalSortItems(m.items);}),{style:'width:100%;font-size:10px;margin-bottom:8px',disabled:m.items.length<2}),
          h('div',{class:'ec-list'},m.items.length?m.items.map((item,i)=>h('div',{key:item.id,class:['ec-card',v.selected===item.id?'active':'',v.drop===item.id?'drag-over':''],draggable:true,tabindex:0,'data-item-id':item.id,'aria-label':item.name,
            onClick:()=>v.selected=item.id,onDragstart:e=>{v.drag=item.id;e.dataTransfer.setData('application/x-eagle-collage',item.id);e.dataTransfer.effectAllowed='move';},
            onDragover:e=>{if(v.drag){e.preventDefault();v.drop=item.id;}},onDragend:()=>{v.drag='';v.drop='';},
            onDrop:e=>{if(v.drag){e.preventDefault();e.stopPropagation();reorder(v.drag,item.id);}},
            onKeydown:e=>{if(['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();const target=m.items[i+(e.key==='ArrowUp'?-1:1)];if(target)reorder(item.id,target.id);}}},[
              h('img',{src:fileURL(item.preview||item),alt:'',draggable:false}),h('div',{class:'ec-name',title:item.name},[item.name,h('small',`${i+1} · ${item.source==='linked'?'上游':'本地'}`)]),
              h('button',{class:'ec-remove',title:'删除素材','aria-label':`删除 ${item.name}`,onClick:e=>{e.stopPropagation();store.edit(m=>{m.items=m.items.filter(i=>i.id!==item.id);});}},'×'),
            ])):[h('p',{class:'ec-empty-list'},'拖入图片或使用「导入」')]),
          h('p',{class:'ec-hint'},'拖动缩略图排序 · ↑ ↓ 调整顺序'),
          v.connected&&h('p',{class:'ec-hint'},'上游图像需正常执行节点后显示。首次执行前无法读取模型输出。'),
        ]),
        h('main',{class:'ec-stage'},[
          h('div',{class:'ec-stage-head'},[h('span',layout?`${layout.width} × ${layout.height} px`:'拼贴预览'),h('span',{class:'ec-spacer'}),h('span',v.busy?'渲染中…':'实际输出预览')]),
          h('div',{class:'ec-viewport',ref:observe},v.preview&&layout?[
            h('div',{class:'ec-image-wrap',style:{width:`${Math.max(1,width*scale)}px`,height:`${Math.max(1,height*scale)}px`}},[
              h('img',{class:'ec-preview',src:v.preview,alt:'后端拼贴预览',draggable:false}),
              h('svg',{class:'ec-overlay',viewBox:`0 0 ${layout.width} ${layout.height}`,onPointermove:dragMove,onPointerup:endPoint,onPointercancel:endPoint},[
                ...(layout.cells||[]).map(cell=>h('polygon',{key:cell.id,class:['ec-cell',cell.id===v.selected?'active':''],points:cell.polygon?.map(p=>p.join(',')).join(' '),onPointerdown:e=>{e.stopPropagation();v.selected=cell.id;}})),
                ...(s.mode==='comic'?points.map((p,i)=>{const r=Math.floor(i/(s.cols+1)),c=i%(s.cols+1);if((r===0||r===s.rows)&&(c===0||c===s.cols))return null;return h('circle',{class:'ec-vertex',cx:s.padding+p[0]*(layout.width-2*s.padding),cy:s.padding+p[1]*(layout.height-2*s.padding),r:Math.max(5,5*layout.width/Math.max(1,width*scale)),'data-vertex':i,onPointerdown:e=>{e.preventDefault();e.stopPropagation();dragPoint=i;e.currentTarget.ownerSVGElement.setPointerCapture(e.pointerId);}});}):[]),
              ]),
            ]),
          ]:h('div',{class:'ec-empty'},[h('b','▧'),h('p','把图片排成一个新画面'),h('p','导入、拖入或粘贴图片；连接上游后正常执行一次。'),button('导入图片',choose)])),
        ]),
        h('aside',{class:'ec-inspector'},[
          h('div',{class:'ec-section-title'},'画布设置'),
          ['h','v'].includes(s.mode)?field(s.mode==='h'?'等高 / px':'等宽 / px','size',1,16384):[
            h('div',{class:'ec-field-inline'},[field('行数','rows',1,8),field('列数','cols',1,8)]),
            h('div',{class:'ec-field-inline'},[field('格宽 / px','cell_width',1,16384),field('格高 / px','cell_height',1,16384)]),
          ],h('div',{class:'ec-field-inline'},[field('间距','gap',0,SPACING_LIMITS.gap),field('外边距','padding',0,SPACING_LIMITS.padding)]),
          h('label',{class:'ec-field'},['背景色',h('input',{type:'color','aria-label':'背景色',value:s.background,onInput:e=>store.edit(m=>{m.settings.background=e.target.value;})})]),
          h('label',{class:'ec-check'},[h('input',{type:'checkbox',checked:s.transparent,onChange:e=>store.edit(m=>{m.settings.transparent=e.target.checked;})}),'透明背景 (PNG)']),
          field('JPG 质量','quality',1,100),s.mode==='comic'&&h('p',{class:'ec-hint'},'拖动画面中的白色顶点调整分格；图像按包围盒裁切，不作透视变形。'),
          h('hr',{class:'ec-divider'}),h('div',{class:'ec-section-title'},selected?'选中图像':'选择一张素材'),
          selected?[
            h('div',{class:'ec-hint',title:selected.name},selected.name),
            h('label',{class:'ec-field'},['适应方式',h('select',{'aria-label':'适应方式',value:selected.fit,onChange:e=>itemEdit({fit:e.target.value})},[h('option',{value:'contain'},'完整显示'),h('option',{value:'cover'},'填满裁切')])]),
            ...[['zoom','缩放',1,4],['pan_x','水平偏移',-1,1],['pan_y','垂直偏移',-1,1]].map(([key,label,min,max])=>h('label',{class:'ec-field'},[`${label} · ${selected[key].toFixed(2)}`,h('input',{type:'range','aria-label':label,min,max,step:.01,value:selected[key],onInput:e=>itemEdit({[key]:Number(e.target.value)})})])),
            h('div',{class:'ec-transform-buttons'},[
              button('旋转 90°',()=>itemEdit({rotate:(selected.rotate+90)%360})),button('复位',()=>itemEdit({fit:s.mode==='comic'?'cover':'contain',zoom:1,pan_x:0,pan_y:0,rotate:0,flip_x:false,flip_y:false})),
              button('水平翻转',()=>itemEdit({flip_x:!selected.flip_x}),{class:['ec-btn',selected.flip_x?'active':'']}),button('垂直翻转',()=>itemEdit({flip_y:!selected.flip_y}),{class:['ec-btn',selected.flip_y?'active':'']}),
            ]),
          ]:h('p',{class:'ec-hint'},'点击缩略图或预览区域，调整单张图片。'),
        ]),
      ]),
      h('footer',{class:'ec-footer'},[h('span',{class:['ec-message',v.importError||v.error||v.backendError||capacity?'ec-error':''],role:'status',title:message},message),v.importError&&button('重置超限间距',store.resetInvalidSpacing),!v.ready&&button('重试',store.capabilities)]),
    ]);
  };
}};

app.registerExtension({name:'ComfyUI_Eagle_Suite.ImageCollage',
  beforeRegisterNodeDef(nodeType,nodeData){if(nodeData.name!==NODE)return;
    nodeData.display_name=TITLE;nodeType.title=TITLE;
    const definition=(nodeData.input||nodeData.inputs)?.required?.collage_data;if(Array.isArray(definition))definition[1]={...(definition[1]||{}),...HIDDEN};
    const created=nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated=function(...args){const result=created?.apply(this,args);if(sessions.has(this))return result;installStyle();hideState(this);
      const element=document.createElement('div');element.style.cssText='width:100%;height:100%;min-width:0;min-height:0;contain:size;overflow:hidden';
      const store=createStore(this);let currentViewportHeight=560;
      const widget=this.addDOMWidget(`collage_editor_${++nextWidgetId}`,'div',element,{serialize:false,hideInPanel:true,
        getMinHeight:()=>MIN_HEIGHT,getMaxHeight:()=>MAX_HEIGHT,getHeight:()=>currentViewportHeight});widget.width=undefined;
      const resize=()=>{const width=Math.max(600,Number(this.size?.[0])||900)-20;currentViewportHeight=Math.max(MIN_HEIGHT,Math.min(MAX_HEIGHT,(Number(this.size?.[1])||650)-90));element.style.width=width+'px';element.style.height=currentViewportHeight+'px';const host=widget.element?.parentElement;if(host){host.style.width=width+'px';host.style.minWidth='0';}widget.width=undefined;};
      if(Number(this.size?.[0])<700||Number(this.size?.[1])<440)this.setSize?.([940,680]);resize();
      const vue=createApp(Editor,{store});sessions.set(this,{store,vue,resize});vue.mount(element);
      const restore=this._eagleRestoreUiState;this._eagleRestoreUiState=(...a)=>{restore?.apply(this,a);hideState(this);store.restore();resize();};
      const oldResize=this.onResize;this.onResize=function(...a){const r=oldResize?.apply(this,a);resize();return r;};
      store.capabilities();return result;
    };
    const configure=nodeType.prototype.onConfigure;nodeType.prototype.onConfigure=function(...args){const result=configure?.apply(this,args);this._eagleRestoreUiState?.();return result;};
    const executed=nodeType.prototype.onExecuted;nodeType.prototype.onExecuted=function(data,...args){const result=executed?.call(this,data,...args);sessions.get(this)?.store.executed(data);return result;};
    const connected=nodeType.prototype.onConnectionsChange;nodeType.prototype.onConnectionsChange=function(type,index,...args){const result=connected?.call(this,type,index,...args);if(type===(globalThis.LiteGraph?.INPUT??1)&&['images','masks'].includes(this.inputs?.[index]?.name))sessions.get(this)?.store.connectionsChanged();return result;};
    const removed=nodeType.prototype.onRemoved;nodeType.prototype.onRemoved=function(...args){const session=sessions.get(this);session?.store.dispose();session?.vue.unmount();sessions.delete(this);this._eagleRestoreUiState=null;return removed?.apply(this,args);};
  },
});

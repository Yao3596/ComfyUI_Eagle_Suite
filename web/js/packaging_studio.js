import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { createApp, h, ref, onMounted, onBeforeUnmount } from "../lib/vue.esm-browser.js";
import { installHiddenWidgetInputCleanup } from "./hidden_widget_inputs.js";
import "./eagle_vue_theme.js";
import { openConnection, layoutPreference } from "../packaging/connection.js";
import { openDesigner, disposeDesigner } from "../packaging/designer.js";
import { connectChannels, migratePackaging } from "../packaging/graph.js";

const ROOT = "/eagle_packaging";
const hidden = { hidden: true, vueNode: "never", hideInPanel: true };
const sessions = new WeakMap();
const queued = new Set();

let nextId=0;
const valid=v=>typeof v==="string"&&/^[a-f0-9]{32}$/.test(v);

async function request(path, body=null, raw=false) {
  const headers={"X-Eagle-Packaging":"1"};
  if(body)headers["Content-Type"]=path==="/local"?"application/zip":"application/json";
  const response=await api.fetchApi(ROOT+path,{method:body?"POST":"GET",body,headers,cache:"no-store"});
  if(response.ok)return raw?response.blob():response.json();
  if(path==="/settings"&&response.status===404)throw Error("请重启 ComfyUI 并刷新网页以加载新版 API 设置。");
  if(path.startsWith("/project?")&&!body&&response.status===404)return null;
  const error=await response.json().catch(()=>({}));
  throw Error(error.error||"请通过本机地址打开 ComfyUI，检查节点版本及工作台连接。");
}

let documentSource;
async function editorHTML() {
  if(documentSource)return documentSource;
  const url=new URL("../packaging/index.html",import.meta.url);
  const r=await fetch(url,{cache:"no-cache"});
  if(!r.ok)throw Error("缺少内置包装工作台，请完整更新 Eagle Suite。");
  const html=await r.text();
  if(!html.includes('id="scene"')||!html.includes('id="assetsFile"'))throw Error("包装工作台资源不完整。");
  const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src data: blob:; worker-src blob:; base-uri 'none'; form-action 'none'";
  documentSource=html.replace('<html lang="zh-CN">','<html lang="zh-CN" data-eagle>').replace("<head>",'<head><meta http-equiv="Content-Security-Policy" content="'+policy+'">');
  return documentSource;
}

function panel(node){
  const widget=()=>node.widgets.find(w=>w.name==="shot_id");
  const current=()=>widget()?.value||"";
  const frame=ref(null),error=ref(""),zoom=ref(1);
  let port,disposed=false,observer,applying=false,html;
  let preparation, cancelPreparation, designerLoaded=false;
  function prepareExecution(){
    if(preparation)return preparation;
    if(disposed||!port)return Promise.resolve();
    // One reply port per queue request. An unchanged editor only acknowledges
    // the request, so it never has to render or read the API for another run.
    const reply=new MessageChannel();
    let timer;
    preparation=new Promise((resolve,reject)=>{
      cancelPreparation=()=>reject(Error("包装工作台已关闭，请重新运行。"));
      timer=setTimeout(()=>reject(Error("包装工作台同步超时，已取消本次提交。请检查视图后重试。")),150000);
      reply.port1.onmessage=({data})=>{
        if(data?.error)reject(Error("包装工作台同步失败 · "+data.error));
        else if(data?.id&&data.id!==current())reject(Error("包装机位已切换，请重新运行。"));
        else resolve();
      };
      port.postMessage({event:"prepare"},[reply.port2]);
    }).finally(()=>{
      clearTimeout(timer);
      reply.port1.close();
      preparation=null;cancelPreparation=null;
    });
    return preparation;
  }
  function mountEditor(){
    const f=frame.value;
    if(!disposed&&html&&f?.isConnected&&!f.hasAttribute("srcdoc"))f.srcdoc=html;
  }
  function sync(){
    const id=current();
    if(!id||valid(id))port?.postMessage({event:"restore",id});
  }
  function pin(id){
    if(disposed||(id!==""&&!valid(id))||!widget())throw Error("机位或节点已失效。");
    if(current()!==id){
      node.graph?.beforeChange?.();
      widget().value=id;
      window.dispatchEvent(new CustomEvent("eagle-packaging-shot-change",{detail:{node}}));
      node.graph?.afterChange?.();
      node.setDirtyCanvas?.(true,true);
    }
    return {id};
  }
  // The sandbox can request only these operations. It never sees credentials,
  // filesystem paths, ComfyUI globals or arbitrary host URLs.
  async function dispatch({op,id,role,zip,project,layout}){
    if(op==="layout")return {layout:layoutPreference(layout),channels:node.type==="EaglePackagingWorkbench"};
    if(op==="settings")return openConnection(request);
    if(op==="designer"){
      let source="";
      if(!designerLoaded){
        try{source=await (await request("/designer",null,true)).text()}
        catch{ /* A missing local installation can be selected manually. */ }
      }
      if(disposed)return null;
      designerLoaded=true;
      return openDesigner(node,source);
    }
    if(op==="channels")return connectChannels(node,window.LiteGraph,app.canvas);
    if(op==="status")return request("/status");
    if(op==="values"&&(id===""||valid(id)))return request("/values?id="+id);
    if(op==="connect")return request("/connect",new Blob([]));
    if(op==="follow")return pin("");
    if(op==="library")return request("/library");
    if(op==="apply"||op==="effect"){
      if(applying||!(zip instanceof Blob)||zip.size>322*1024**2||
        (op==="apply"&&(!(project instanceof Blob)||project.size>48*1024**2)))
        throw Error("工程或机位素材超过限制，或已有应用正在执行。");
      applying=true;
      try {
        const {shot}=await request("/local",zip);
        if(!valid(shot.id))throw Error("服务未返回有效机位。");
        if(op==="apply")await request("/project?id="+shot.id,project);
        return pin(shot.id);
      }finally{applying=false}
    }
    if(!valid(id))throw Error("机位 ID 无效。");
    if(op==="libraryFile")return request("/library-entry?id="+id,null,true);
    if(op==="file"&&["stage","product","mask","depth","clay","scene"].includes(role))
      return request("/file?id="+id+"&role="+role,null,role!=="scene");
    if(op==="project"&&id===current()){
      const saved=await request("/project?id="+id);
      if(saved)delete saved.idMap;
      return saved;
    }
    if(op==="pin")return pin((await request("/pin?id="+id,new Blob([]))).shot.id);
    throw Error("不支持的节点操作。");
  }
  function receive(e){
    if(e.source!==frame.value?.contentWindow||e.origin!=="null"||e.data!=="eagle-pack-ready"||!e.ports[0])return;
    cancelPreparation?.();port?.close();
    const channel=port=e.ports[0];
    channel.onmessage=async({data})=>{
      if(disposed||channel!==port||!Number.isInteger(data?.seq))return;
      const seq=data.seq;
      try{channel.postMessage({seq,value:await dispatch(data)})}
      catch(err){channel.postMessage({seq,error:String(err.message)})}
    };
    sync();
  }
  onMounted(async()=>{
    window.addEventListener("message",receive);
    observer=new ResizeObserver(([{contentRect:r}])=>{
      mountEditor();
      if(r.width&&r.height)zoom.value=Math.min(1,r.width/835,r.height/665);
    });
    observer.observe(frame.value.parentElement);
    try{html=await editorHTML();mountEditor()}
    catch(e){error.value=e.message}
  });
  onBeforeUnmount(()=>{
    disposed=true;cancelPreparation?.();observer?.disconnect();port?.close();
    disposeDesigner(node);
    window.removeEventListener("message",receive);
  });
  const view=()=>h("div",{class:"eagle-pack-node-root",style:"width:100%;height:100%;overflow:hidden;background:#101219;border-radius:8px;position:relative;"},
    [h("iframe",{ref:frame,title:"包装工作台",sandbox:"allow-scripts allow-downloads allow-modals",
      referrerpolicy:"no-referrer",style:{border:"0",display:"block",width:100/zoom.value+"%",height:100/zoom.value+"%",transformOrigin:"0 0",transform:"scale("+zoom.value+")"}}),
    error.value&&h("div",{role:"alert",style:"position:absolute;inset:10%;color:#ffb389"},error.value)]);
  return {view,sync,prepareExecution};
}

let channelDef,hasWorkbench=false;
app.registerExtension({
  name: "Eagle.PackagingStudio",
  setup(){
    // ComfyUI snapshots workflow metadata before serializing individual
    // widgets. Wait here so workflow JSON and the execution use the same ID.
    // Only beforeQueued arms this hook. Saving, copying, or previewing
    // unrelated graphs must not publish an unfinished draft.
    const graphToPrompt=app.graphToPrompt;
    if(typeof graphToPrompt!=="function")return;
    app.graphToPrompt=async function(...args){
      const nodes=[...queued];
      queued.clear();
      for(const node of nodes){
        if(node.graph&&node.mode!==2&&node.mode!==4&&node.outputs?.some(slot=>slot.links?.length))
          await sessions.get(node)?.prepareExecution?.();
      }
      return graphToPrompt.apply(this,args);
    };
  },
  beforeConfigureGraph(workflow) {
    if(hasWorkbench)migratePackaging(workflow,channelDef);
  },
  beforeRegisterNodeDef(nodeType, data) {
    if(data.name==="EaglePackagingChannels"){channelDef=data;return}
    const compact=data.name==="EaglePackagingWorkbench";
    if(!compact && data.name!=="EaglePackagingStudio")return;
    if(compact)hasWorkbench=true;
    const height=compact?880:1070;
    const input = (data.input || data.inputs)?.required?.shot_id;
    if (input) input[1] = { ...input[1], ...hidden };
    installHiddenWidgetInputCleanup(nodeType, ["shot_id"]);
    function hide(node) {
      const field = node.widgets?.find(w => w.name === "shot_id");
      if (!field) return;
      field.type = "hidden";
      field.hidden = true;
      Object.assign(field.options ||= {}, hidden);
      field.computeSize = () => [0, -4];
      if (field.inputEl) field.inputEl.hidden = true;
      node.widgets.splice(0, node.widgets.length, ...node.widgets);
    }
    const proto = nodeType.prototype;
    const created = proto.onNodeCreated, configure = proto.onConfigure, removed = proto.onRemoved;
    proto.onNodeCreated = function (...args) {
      const result = created?.apply(this, args);
      if (sessions.has(this)) return result;
      hide(this);
      const field=this.widgets.find(w=>w.name==="shot_id");
      if(field){
        const before=field.beforeQueued;
        field.beforeQueued=(...args)=>{
          const result=before?.apply(field,args);
          queued.add(this);
          return result;
        };
      }
      const host = document.createElement("div");
      host.style.cssText = "width:100%; height:100%; min-width:0; min-height:0; contain:size; overflow:hidden;";
      const widget = this.addDOMWidget("packaging_ui_" + ++nextId, "div", host, {
        serialize: false, hideInPanel: true, getMinHeight: () => 560, getMaxHeight: () => 4096,
      });
      widget.width = undefined;
      this.setSize?.([1210, height]);
      const session = {};
      session.vue = createApp({ setup: () => {
        const { view, sync, prepareExecution } = panel(this);
        session.sync = sync;
        session.prepareExecution = prepareExecution;
        return view;
      }});
      sessions.set(this, session);
      session.vue.mount(host);
      return result;
    };
    proto.onConfigure = function (...args) {
      const result = configure?.apply(this, args);
      hide(this);
      if (this.size?.[0] < 650) this.setSize?.([1210, height]);
      if (["包装预览台","包装工作台"].includes(this.title)) this.title = "🦅 包装工作台";
      sessions.get(this)?.sync();
      return result;
    };
    proto.onRemoved = function (...args) {
      queued.delete(this);
      sessions.get(this)?.vue.unmount();
      sessions.delete(this);
      return removed?.apply(this, args);
    };
  },
});

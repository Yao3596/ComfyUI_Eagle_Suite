import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {displayDanbooruTag} from '../web/js/danbooru_tag_format.js';
import {observeAnnotationProgress,annotationProgressView,annotationProgressBadge,createAnnotationProgressClock} from '../web/js/danbooru_progress.js';

// Actual Vue setup/render handlers, without a model, browser or production DB.
const source=readFileSync(new URL('../web/js/danbooru_search_vue.js',import.meta.url),'utf8');
const start=source.indexOf('const LIBRARY_BACKGROUND_ACTIVE =');
const end=source.indexOf('const SettingsDialog =',start);
const mounted=[],unmounted=[],timers=new Map();let nextTimer=0,reads=0,queues=0;
const widget={name:'selection_data',value:JSON.stringify({library_enrichment_enabled:true,library_background_auto_approve:false})};
const node={id:17,widgets:[widget],inputs:[{name:'clip',link:1}],graph:{change(){}}};
const data={success:true,status:{total:100,translated:50,official:100,groups:1,annotations:{pending:37,approved:1}},bootstrap:{ready:true},job:{running:false},pending:[]};
const records=[{name:'black_hair',cn_name:'黑发',note:'fixture',status:'approved'},{name:'white_shirt',cn_name:'白衬衫',note:'fixture',status:'approved'}];
const urls=[],posts=[];
let searchHook=null;
const reader=Object.assign(async url=>{reads++;urls.push(url);const result=structuredClone(data);const params=new URLSearchParams(url.split('?')[1]);if(params.get('include_annotations')==='1'){if(searchHook)return searchHook(params.get('annotation_query'));result.annotations=structuredClone(records);}return result;},{invalidate(){}});
const context={
  ref:value=>({value}),reactive:value=>value,h:(type,props,children)=>({type,props:props||{},children}),
  onMounted:callback=>mounted.push(callback),onBeforeUnmount:callback=>unmounted.push(callback),
  setTimeout:callback=>{timers.set(++nextTimer,callback);return nextTimer;},clearTimeout:id=>timers.delete(id),
  URLSearchParams,AbortController,encodeURIComponent,readSharedDanbooruJson:reader,
  readJsonResponse:async response=>response.json(),
  fetch:async(_url,options)=>{
    if(options?.method==='POST'){
      const body=JSON.parse(options.body);posts.push(body);
      if(body.action==='apply_pending_annotations'){data.status.annotations={pending:0,approved:38};return {ok:true,json:async()=>({success:true,result:{applied:37,invalid:0,skipped:0}})};}
    }
    return {ok:true,json:async()=>({success:true,background:data.background??null})};
  },
  applyLibraryInfo(){},annotationDate:String,libraryFacetLabels:{},displayDanbooruTag,
  observeAnnotationProgress,annotationProgressView,annotationProgressBadge,createAnnotationProgressClock,
  translationCache:{},approvedMetadataCache:{},translationVersions:new Map(),_pendingTranslate:new Set(),requestTranslations(){},pauseReviewAutoQueue(){},app:{},
  queueNodeTask:async(_app,target)=>{
    assert.equal(target,node);queues++;
    const request=JSON.parse(widget.value).library_background_request;
    assert.equal(request.batch,35);assert.equal(request.auto_approve,true);
    data.background={job_id:request.job_id||request.id,request_id:request.id,node_id:'17',status:'completed',running:false,
      processed:100,remaining:0,applied:100,completed_batches:3,auto_approve:request.auto_approve,message:'fixture completed before queue promise'};
    target._dbsLibraryBackgroundExpected=null;
    context.applyJob(node,data.background);
    return true;
  },
};
vm.createContext(context);vm.runInContext(source.slice(start,end)+'\nglobalThis.Panel=TagLibraryPanel;globalThis.applyJob=setLibraryBackground;',context);
let render=context.Panel.setup({node});
const settle=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
const walk=value=>Array.isArray(value)?value.flatMap(walk):value&&typeof value==='object'?[value,...walk(value.children)]:[];
const text=value=>Array.isArray(value)?value.map(text).join(''):value&&typeof value==='object'?text(value.children):String(value??'');
const button=label=>{const found=walk(render()).find(v=>v.type==='button'&&text(v)===label);assert.ok(found,label);return found;};
const input=label=>{const parent=walk(render()).find(v=>v.type==='label'&&text(v).includes(label));const found=walk(parent).find(v=>v.type==='input');assert.ok(found,label);return found;};
for(const callback of mounted)callback();await settle();
assert.equal(walk(render()).filter(v=>v.type==='input'&&v.props.type==='checkbox').length,0,'annotations apply automatically without an approval switch');
assert.equal(walk(render()).filter(v=>v.props['data-annotation-name']).length,0,'opening data settings must not render annotation cards');
assert.ok(walk(render()).some(v=>v.type==='details'&&!v.props.open),'sync tools default to a collapsed section');
assert.equal(queues,0,'loading a saved legacy toggle must never start inference');
await button('开始后台连续补全').props.onClick();await settle();
assert.equal(queues,0,'old backend without background capability must not receive native action');
assert.match(text(render()),/后台接口尚未加载/);
data.background=null;await button('刷新状态').props.onClick();await settle();
input('单次请求上限').props.onInput({target:{value:'35'}});input('单次请求上限').props.onChange();
assert.equal(JSON.parse(widget.value).library_enrichment_batch,35);
assert.equal(JSON.parse(widget.value).library_background_auto_approve,true,'ignore the legacy manual-review preference');
assert.equal(queues,0,'preference changes cannot submit a model request');
assert.equal(posts.length,0,'missing capabilities must not submit automatic migration');
await button('刷新状态').props.onClick();await settle();assert.equal(posts.length,0);
unmounted[0]();data.capabilities={automatic_annotations:true,annotation_search:true};
render=context.Panel.setup({node});mounted.at(-1)();await settle();
assert.equal(posts.filter(item=>item.action==='apply_pending_annotations').length,1);
assert.match(text(render()),/37 条注释已自动生效/);
assert.equal(walk(render()).filter(v=>v.props['data-annotation-name']).length,0);
assert.ok(urls.every(url=>!url.includes('include_annotations=1')),'opening settings reads only overview');
const searchInput=()=>walk(render()).find(v=>v.type==='input'&&v.props['aria-label']==='查找英文标签或中文注释');
const search=async value=>{searchInput().props.onInput({target:{value}});walk(render()).find(v=>v.type==='form').props.onSubmit({preventDefault(){}});await settle();};
await search('');assert.equal(urls.filter(url=>url.includes('include_annotations=1')).length,0);
await search('hair');
assert.ok(urls.at(-1).includes('annotation_limit=20'));
assert.equal(walk(render()).filter(v=>v.props['data-annotation-name']).length,2);
let editButtons=walk(render()).filter(v=>v.type==='button'&&text(v)==='编辑');
editButtons[0].props.onClick();
assert.equal(walk(render()).filter(v=>v.props.class==='dbs-annotation-editor').length,1);
walk(render()).filter(v=>v.type==='button'&&text(v)==='编辑')[0].props.onClick();
assert.equal(walk(render()).filter(v=>v.props.class==='dbs-annotation-editor').length,1,'at most one editor may be expanded');
assert.doesNotMatch(text(render()),/核对无误|拒绝|待审核/);
let finishOld;
searchHook=query=>query==='old'?new Promise(resolve=>{finishOld=resolve;}):{...structuredClone(data),annotations:[records[1]]};
await search('old');await search('white');
finishOld({...structuredClone(data),annotations:[records[0]]});await settle();
assert.match(text(render()),/white shirt → 白衬衫/);
assert.doesNotMatch(text(render()),/black hair → 黑发/,'a stale search response must not replace the newer query');
searchHook=()=>({...structuredClone(data),annotations:Array.from({length:25},(_,i)=>({...records[0],name:'tag_'+i}))});
await search('many');
assert.equal(walk(render()).filter(v=>v.props['data-annotation-name']).length,20,'bound the DOM even if a server returns too many rows');
searchHook=null;
await button('开始后台连续补全').props.onClick();await settle();
assert.equal(queues,1);assert.match(text(render()),/fixture completed before queue promise/);
assert.doesNotMatch(text(render()),/等待模型准备完成/);
assert.equal(JSON.parse(widget.value).library_enrichment_enabled,false);

await button('刷新状态').props.onClick();await settle();
assert.equal(posts.filter(item=>item.action==='apply_pending_annotations').length,1,'overview polling cannot repeat migration');
const diagnostic={...data.background,status:'paused',running:false,can_resume:true,needs_reattach:true,
  processed:0,applied:0,completed_batches:0,error_code:'annotation_json_invalid',error_stage:'parse',
  error_details:{output_chars:123},message:'模型未返回可用的 JSON 标签数组；请检查是否只输出了说明文字，或缩小单批数量，本批未写入。断点已保留，请调整后点击继续。'};
context.applyJob(node,diagnostic);await settle();
assert.match(text(render()),/模型未返回可用的 JSON 标签数组/,'a specific safe background diagnostic must be visible');
assert.match(text(render()),/本批未写入/);
assert.equal(button('继续后台补全').props.disabled,false,'failed parse leaves explicit resume available');
assert.equal(queues,1,'showing a diagnostic cannot restart a model implicitly');
const pausedAt=Date.now()-3600000;
context.applyJob(node,{...diagnostic,phase:'paused',updated_at:pausedAt/1000,phase_started_at:pausedAt/1000,
  batch_started_at:(pausedAt-180000)/1000,batch_elapsed_seconds:180,last_saved_at:(pausedAt-200000)/1000},{confirmed:true});
let finishResume;
context.queueNodeTask=async()=>{queues++;return new Promise(resolve=>{finishResume=resolve;});};
const resuming=button('继续后台补全').props.onClick();
const stage=walk(render()).find(v=>v.props.class==='dbs-background-stage');
assert.match(text(stage),/当前状态已观察 [01]秒/,'a new optimistic resume must not reuse an hour-old paused state duration');
assert.match(text(stage),/排队等待/);
assert.equal(node._dbsLibraryBackground.last_saved_at,(pausedAt-200000)/1000,'a queued resume retains the real prior save time');
finishResume(true);await resuming;await settle();
const beforeUnmount=reads;for(const callback of unmounted)callback();
assert.equal(node._dbsReceiveLibraryBackground,undefined);
assert.equal(node._dbsReceiveLibraryAnnotation,undefined);
await settle();assert.equal(reads,beforeUnmount);
console.log('Danbooru compact panel, automatic annotations once, search on demand, single editor, capability guard and explicit background start: PASS');

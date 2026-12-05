import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/js/danbooru_search_vue.js', import.meta.url), 'utf8');
const start = source.indexOf('    async function readbackSelectedAnnotations(');
const readback = source.slice(start >= 0 ? start : source.indexOf('    async function refreshAppliedTranslations('), source.indexOf('    async function saveTranslation('));
const enrichStart = source.indexOf('    async function enrichSelectedTags(');
const enrich = source.slice(enrichStart, source.indexOf('    function syncSelection()',enrichStart));
const handler = source.slice(source.indexOf('    props.node._dbsReceiveAnnotation = result => {'), source.indexOf('    if (props.node._dbsReverseResult)'));

function fixture(known = {}, connected = true) {
  const widget = {name:'selection_data',value:'{}'};
  const node = {id:17,widgets:[widget],graph:{change(){}}};
  const state = {requests:[],queued:[],known,reads:0,fetchHook:null};
  const tags = [{tag:'black_hair',translation:'旧注释',annotation_source:'model'}, {tag:'white_shirt',translation:'人工白衣',translation_manual:true}];
  const context = {
    props:{node}, app:{}, inputConnected:name=>Array.isArray(connected)?connected.includes(name):connected&&name==='api_config',
    selectedOutputTags:{value:tags},enrichmentStatus:{value:''},enrichmentBusy:{value:false},
    translationCache:{black_hair:'旧注释'},approvedMetadataCache:{black_hair:{cn_name:'旧注释'}},
    translationVersions:new Map(),_pendingTranslate:new Set(),
    syncSelection(){},pauseReviewAutoQueue(){},applyLibraryInfo(){},
    readSharedDanbooruJson:Object.assign(async()=>({success:true}),{invalidate(){}}),
    readJsonResponse:async response=>response.json(),
    fetch:async(_url,options)=>{
      const names=JSON.parse(options.body).tags;state.requests.push(names);state.reads++;
      if(state.fetchHook) return state.fetchHook(names);
      return {ok:true,json:async()=>({success:true,translations:Object.fromEntries(names.map(name=>[name,state.known[name]||''])),
        metadata:Object.fromEntries(names.filter(name=>state.known[name]).map(name=>[name,{cn_name:state.known[name],annotation_status:'approved'}]))})};
    },
    queueNodeTask:async()=>{state.queued.push(JSON.parse(widget.value).selected_tag_enrichment_request);return true;},
  };
  vm.createContext(context);vm.runInContext(readback+'\n'+enrich+'\n'+handler+'\nglobalThis.enrich=enrichSelectedTags;globalThis.refreshApplied=refreshAppliedTranslations;',context);
  return {state,context,node,widget};
}

// A fully translated local selection must read back without any model port or queue.
{
  const f=fixture({black_hair:'黑色头发',white_shirt:'白衬衫'},false);
  await f.context.enrich(f.context.selectedOutputTags.value);
  assert.equal(f.state.queued.length,0);
  assert.equal(f.state.reads,1,'read local annotations before requiring a model connection');
  assert.match(f.context.enrichmentStatus.value,/已回读 2 条/);
  assert.equal(f.context.selectedOutputTags.value[0].translation,'黑色头发');
  assert.equal(f.context.selectedOutputTags.value[1].translation,'人工白衣','preserve an unsaved manual label');
}
// Only misses reach the native node request, regardless of stale browser cache.
{
  const f=fixture({white_shirt:'白衬衫'});
  await f.context.enrich(f.context.selectedOutputTags.value);
  assert.equal(f.state.queued.length,1);
  assert.deepEqual(Array.from(f.state.queued[0].tags),['black_hair']);
  assert.equal(f.state.queued[0].batch,1);
  assert.equal(JSON.parse(f.widget.value).selected_tag_enrichment_request,undefined);
  assert.match(f.context.enrichmentStatus.value,/已回读 1 条/);
  f.state.known.black_hair='黑色头发';
  f.node._dbsReceiveAnnotation({status:'approved',applied:1,applied_names:['black_hair'],readback_names:['black_hair','white_shirt']});
  for(let i=0;i<10;i++)await Promise.resolve();
  assert.equal(f.context.translationCache.black_hair,'黑色头发');
  assert.equal(f.context.approvedMetadataCache.black_hair.cn_name,'黑色头发');
  await f.context.enrich(f.context.selectedOutputTags.value);
  assert.equal(f.state.queued.length,1,'repeating one-click reuses the saved local annotations');
}
// Direct readback invalidates outstanding older translation responses first.
{
  const f=fixture({white_shirt:'白衬衫'},['clip']);
  await f.context.enrich(f.context.selectedOutputTags.value);
  assert.equal(f.state.queued.length,1,'a connected generative CLIP is a usable annotation provider');
  assert.deepEqual(Array.from(f.state.queued[0].tags),['black_hair']);
  assert.deepEqual(Object.keys(f.state.queued[0]).sort(),['auto_apply_translations','batch','id','node_id','tags']);
  f.node._dbsReceiveAnnotation({status:'error',error:'所连接 CLIP 不支持文本生成；请使用生成型 CLIP（Qwen3-VL等）'});
  assert.match(f.context.enrichmentStatus.value,/CLIP 不支持文本生成/);
  assert.equal(f.state.queued.length,1,'unsupported CLIP must not silently enqueue a fallback provider');
  f.state.known.black_hair='黑发';
  await f.context.enrich(f.context.selectedOutputTags.value);
  assert.equal(f.state.queued.length,1,'CLIP is not called when local annotations already exist');
}
{
  const f=fixture();let resolve;
  f.state.fetchHook=()=>new Promise(done=>{resolve=done;});
  const pending=f.context.refreshApplied(['black_hair']);
  assert.equal(f.context.translationCache.black_hair,undefined);
  assert.equal(f.context.approvedMetadataCache.black_hair,undefined);
  assert.equal(f.context.translationVersions.get('black_hair'),1);
  resolve({ok:true,json:async()=>({success:true,translations:{black_hair:'新注释'},metadata:{black_hair:{cn_name:'新注释'}}})});
  await pending;assert.equal(f.context.translationCache.black_hair,'新注释');
}
// A failed local read cannot silently bill a model or leave a one-shot request.
{
  const f=fixture();f.state.fetchHook=()=>{throw Error('fixture offline');};
  await f.context.enrich(f.context.selectedOutputTags.value);
  assert.equal(f.state.queued.length,0);
  assert.match(f.context.enrichmentStatus.value,/回读失败/);
  assert.equal(f.context.enrichmentBusy.value,false);
}
console.log('Danbooru selected annotation local reuse, only misses queued, immediate readback and stale cache invalidation: PASS');

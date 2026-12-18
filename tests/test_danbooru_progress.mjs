import assert from 'node:assert/strict';
import {observeAnnotationProgress, annotationProgressView, annotationProgressBadge, createAnnotationProgressClock} from '../web/js/danbooru_progress.js';

const now=Date.parse('2026-12-05T08:00:00Z');
const old={job_id:'a',status:'running',running:true,processed:60,applied:60,total:1115049,completed_batches:3,updated_at:(now-78000)/1000};
let observed=observeAnnotationProgress(null,old,now,{confirmed:true});
let view=annotationProgressView(old,observed,now);
assert.equal(view.percentText,'0.005381%');
assert.match(view.batchText,/第 4 批/);
assert.equal(view.phaseText,'等待模型返回');
assert.match(view.elapsedText,/当前状态已持续 1分18秒/);
assert.equal(view.lastSavedText,'最近保存时间尚未确认','updated_at is never treated as a save timestamp');
assert.equal(view.active,true);
assert.equal(annotationProgressBadge(old),'运行中 · 已保存 60');
view=annotationProgressView(old,observed,now+1000);
assert.match(view.elapsedText,/1分19秒/);
assert.match(view.refreshText,/1秒前/);

// Only a real increase observed after the initial snapshot confirms a save.
observed=observeAnnotationProgress(observed,{...old,applied:80,processed:80},now+3000,{confirmed:true});
view=annotationProgressView({...old,applied:80},observed,now+5000);
assert.match(view.lastSavedText,/最近观察到保存：2秒前/);
const restarted=observeAnnotationProgress(observed,{...old,job_id:'b',applied:100},now+6000,{confirmed:true});
assert.equal(annotationProgressView({...old,job_id:'b'},restarted,now+6000).lastSavedText,'最近保存时间尚未确认');

// Server-relative timestamps remain correct even if the workstation clock differs.
const modern={...old,phase:'generate',server_time:1000,batch_started_at:922,batch_elapsed_seconds:78,last_saved_at:900};
const modernObservation=observeAnnotationProgress(null,modern,now,{confirmed:true});
view=annotationProgressView(modern,modernObservation,now+2000);
assert.match(view.elapsedText,/本批耗时 1分20秒/);
assert.match(view.lastSavedText,/最近保存：.*1分42秒前/);

// A timeout is paused and has no activity animation, while keeping prior saves visible.
const paused={...old,status:'paused',running:false,error_code:'ReadTimeout',updated_at:now/1000};
view=annotationProgressView(paused,observed,now+7000);
assert.equal(view.active,false);
assert.equal(view.phaseText,'已暂停');
assert.match(view.diagnosticText,/API 响应超时/);
assert.equal(annotationProgressBadge(paused),'已暂停 · 已保存 60');
const pausedObservation=observeAnnotationProgress(observed,paused,now+7000,{confirmed:true});
assert.equal(annotationProgressView(paused,pausedObservation,now+60000).stale,false,'an idle paused job is not disconnected merely because periodic polling stopped');

// Lost status connectivity is explicit; it never becomes fake model progress.
const offline=observeAnnotationProgress(modernObservation,modern,now+4000,{error:'offline'});
view=annotationProgressView(modern,offline,now+8000);
assert.equal(offline.receivedAt,now);
assert.equal(view.active,false);
assert.match(view.refreshText,/连接暂时不可用/);
assert.equal(annotationProgressView(old,observed,now+30000).active,false,'stale heartbeat stops the activity indicator');
assert.equal(annotationProgressView({status:'completed',processed:10,total:10},null,now).percentText,'100.00%');
assert.equal(annotationProgressView({status:'running'},null,now).percentText,'统计中');

// Retry waits are server-relative and clearly separate from model inference.
const retrying={...modern,status:'retrying',phase:'retrying',batch:50,effective_batch:25,
  batch_started_at:0,retry_at:1010,error_code:'annotation_schema_invalid',error_details:{row_index:2,field:'facets'}};
const retryObservation=observeAnnotationProgress(null,retrying,now,{confirmed:true});
const retryView=annotationProgressView(retrying,retryObservation,now+2000);
assert.match(retryView.retryText,/8秒后自动重试/);
assert.match(retryView.batchSizeText,/25.*50.*总量不限/);
assert.match(retryView.errorFieldText,/第 3 条.*分类/);
assert.match(annotationProgressView({...retrying,error_details:{row_index:0,fields:['facets','confidence','SECRET']}},retryObservation,now).errorFieldText,/第 1 条.*分类、置信度/);
assert.doesNotMatch(annotationProgressView({...retrying,error_details:{fields:['SECRET']}},retryObservation,now).errorFieldText,/SECRET/);
assert.equal(retryView.active,false,'a backoff wait must not imply active inference');
assert.match(retryView.diagnosticText,/自动重试/);
assert.equal(annotationProgressView({...retrying,status:'paused'},retryObservation,now).retryText,'');

// One local timer updates text; it performs no polling, queueing or graph writes.
let tick=null,calls=0,cleared=0,at=now;
const clock=createAnnotationProgressClock(()=>calls++,{now:()=>at,setIntervalFn:(callback,ms)=>{assert.equal(ms,1000);tick=callback;return 7;},clearIntervalFn:id=>{assert.equal(id,7);cleared++;}});
clock.start();clock.start();assert.equal(calls,1);
at+=1000;tick();assert.equal(calls,2);
clock.stop();clock.stop();assert.equal(cleared,1);
console.log('Danbooru truthful background progress, elapsed time, timeout, server clock, save observations and local clock cleanup: PASS');

/** Truthful presentation of persisted batch counts and observed status replies. */
const ACTIVE = new Set(['queued', 'running', 'pausing', 'retrying']);
const count = value => Math.max(0, Math.floor(Number.isFinite(Number(value)) ? Number(value) : 0));
const timestamp = value => {
  if (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value)) {
    const parsed = Date.parse(value); return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number * (number < 1e12 ? 1000 : 1) : 0;
};
const duration = seconds => {
  const value = count(seconds), hours = Math.floor(value / 3600), minutes = Math.floor(value % 3600 / 60);
  return (hours ? `${hours}小时` : '') + (minutes ? `${minutes}分` : '') + `${value % 60}秒`;
};
const stateKey = job => [job?.status, job?.phase, job?.completed_batches, job?.processed, job?.updated_at].join('|');

export function observeAnnotationProgress(previous, job, now = Date.now(), {confirmed = false, error = false} = {}) {
  const jobId = String(job?.job_id || '');
  const sameJob = previous?.jobId === jobId;
  const base = sameJob ? previous : {};
  const applied = count(job?.applied);
  return {
    jobId,
    receivedAt: confirmed ? now : base.receivedAt || 0,
    connectionError: error ? true : confirmed ? false : !!base.connectionError,
    seenApplied: confirmed ? applied : base.seenApplied ?? null,
    observedSavedAt: confirmed && base.seenApplied != null && applied > base.seenApplied ? now : base.observedSavedAt || 0,
    stateKey: stateKey(job),
    stateObservedAt: base.stateKey === stateKey(job) ? base.stateObservedAt || now : now,
  };
}

export function annotationProgressBadge(job) {
  if (!job || job.status === 'idle') return '';
  const status = ({queued:'排队中',running:'运行中',pausing:'准备暂停',retrying:'等待重试',paused:'已暂停',
    needs_resume:'待继续',completed:'已完成',error:'已停止'})[job.status] || '状态待确认';
  return `${status} · 已保存 ${count(job.applied)}`;
}

export function annotationProgressView(job = {}, observation, now = Date.now()) {
  const total = count(job.total), processed = count(job.processed), saved = count(job.applied);
  const fraction = total > 0 ? Math.min(1, processed / total) : 0;
  const percentage = fraction * 100;
  const percentText = !total ? '统计中' : processed > total ? '总量待更新' : percentage > 0 && percentage < .000001
    ? '<0.000001%' : new Intl.NumberFormat('zh-CN', {minimumFractionDigits:2,maximumFractionDigits:6}).format(percentage) + '%';
  const activeStatus = ACTIVE.has(job.status);
  const receipt = observation?.receivedAt || 0;
  const refreshAge = receipt ? Math.max(0, (now - receipt) / 1000) : 0;
  const stale = !!observation?.connectionError || activeStatus && !!receipt && refreshAge > 15;
  const serverTime = timestamp(job.server_time);
  const currentServerTime = serverTime && receipt ? serverTime + Math.max(0, now - receipt) : now;
  const phaseText = !activeStatus ? ({paused:'已暂停',completed:'已完成',needs_resume:'等待重新挂接模型',error:'已停止',idle:'尚未开始'})[job.status] || '状态待确认'
    : ({queued:'排队等待',candidates:'准备本批标签',generate:'等待模型返回',save:'保存本批注释',retrying:'退避后重试'})[job.phase]
      || ({queued:'排队等待',pausing:'等待当前批次结束',retrying:'退避后重试'})[job.status] || '等待模型返回';
  const batchNumber = count(job.completed_batches ?? job.batches) + 1;
  const batchText = job.status === 'completed' ? `已完成 ${batchNumber - 1} 批` : activeStatus ? `当前第 ${batchNumber} 批` : `下一批第 ${batchNumber} 批`;

  let elapsedText = '';
  const batchStart = timestamp(job.batch_started_at);
  const stateStart = timestamp(job.phase_started_at) || timestamp(job.updated_at);
  if (activeStatus && batchStart) {
    const sample = Number(job.batch_elapsed_seconds);
    const elapsed = Number.isFinite(sample) && sample >= 0 && receipt
      ? sample + Math.max(0, now - receipt) / 1000 : Math.max(0, currentServerTime - batchStart) / 1000;
    elapsedText = `本批耗时 ${duration(elapsed)}`;
  } else if (stateStart) elapsedText = `当前状态已持续 ${duration((currentServerTime - stateStart) / 1000)}`;
  else if (observation?.stateObservedAt) elapsedText = `当前状态已观察 ${duration((now - observation.stateObservedAt) / 1000)}`;
  else elapsedText = '等待耗时信息';
  const previousBatchSeconds = Number(job.last_batch_seconds);
  const previousBatchText = !activeStatus && Number.isFinite(previousBatchSeconds) && previousBatchSeconds > 0
    ? `最近一批耗时 ${duration(previousBatchSeconds)}` : '';

  const lastSave = timestamp(job.last_saved_at);
  const lastSavedText = lastSave ? `最近保存：${new Date(lastSave).toLocaleTimeString('zh-CN', {hour12:false})}（${duration((currentServerTime - lastSave) / 1000)}前）`
    : observation?.observedSavedAt ? `最近观察到保存：${duration((now - observation.observedSavedAt) / 1000)}前`
      : '最近保存时间尚未确认';
  const refreshText = receipt ? `状态刷新：${duration(refreshAge)}前${stale ? ' · 连接暂时不可用，任务状态待确认' : ''}`
    : observation?.connectionError ? '状态连接暂时不可用，尚未确认后台状态' : '等待后台状态确认';
  const diagnosticText = ({ReadTimeout:'API 响应超时；本批未保存，可调整后继续。',ConnectTimeout:'API 连接超时；请检查连接后继续。',
    Timeout:'API 请求超时；本批未保存，可调整后继续。',ConnectionError:'API 连接失败；请检查服务后继续。'})[job.error_code] || '';
  const retrying = job.status === 'retrying';
  const retryAt = timestamp(job.retry_at);
  const retrySeconds = Math.max(0, Math.ceil((retryAt - currentServerTime) / 1000));
  const retryText = !retrying ? '' : retryAt && retrySeconds > 0
    ? `${duration(retrySeconds)}后自动重试，无需手动继续`
    : '等待自动重试排队，无需手动继续';
  const targetBatch = count(job.batch), effectiveBatch = count(job.effective_batch) || targetBatch;
  const batchSizeText = targetBatch ? `当前每次最多 ${effectiveBatch} 条（目标 ${targetBatch} 条） · 运行总量不限` : '';
  const fieldLabels = {name:'英文标签',cn_name:'中文注释',facets:'分类',confidence:'置信度',kind:'用途',rating:'评级',note:'注释说明'};
  const details = job.error_details || {};
  const field = [...new Set([details.field,...(Array.isArray(details.fields) ? details.fields : [])])]
    .map(key => fieldLabels[key]).filter(Boolean).join('、');
  const errorFieldText = field ? `${Number.isInteger(details.row_index) && details.row_index >= 0 ? `本批第 ${details.row_index + 1} 条 · ` : ''}${field}格式需要修正` : '';
  const retryDiagnostic = retrying && job.error_code
    ? (String(job.error_code).startsWith('annotation_') || job.error_code === 'model_output_truncated'
      ? '本批模型结果未通过校验，未写入；将缩小批次自动重试。'
      : '本批请求未完成，未写入；将按退避时间自动重试。') : diagnosticText;
  return {total,processed,saved,fraction,percentText,phaseText,batchText,elapsedText,previousBatchText,lastSavedText,refreshText,
    diagnosticText:retryDiagnostic,retryText,batchSizeText,errorFieldText,active:activeStatus && !retrying && !stale,stale};
}

/** A display clock, deliberately independent of network, graph or queue APIs. */
export function createAnnotationProgressClock(onTick, {now = Date.now, setIntervalFn = globalThis.setInterval, clearIntervalFn = globalThis.clearInterval} = {}) {
  let timer = null;
  return {
    start() { if (timer != null) return; onTick(now()); timer = setIntervalFn(() => onTick(now()), 1000); },
    stop() { if (timer != null) {clearIntervalFn(timer); timer = null;} },
  };
}

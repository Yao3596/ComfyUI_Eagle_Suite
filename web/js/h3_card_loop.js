/** Submit one native H3 render and await its own completion. */
export async function renderH3CardRound(app, api, director, marker, signal) {
  signal?.throwIfAborted();
  if (app.graph !== director.graph || app.processingQueue) throw new Error('当前工作流无法提交抽卡渲染');

  let settle;
  const done = new Promise((resolve) => { settle = resolve; });
  let review;
  const isThisRound = (event) => event.detail?.prompt_id === marker.id;
  const onReview = (event) => {
    const candidate = event.detail?.output?.h3_review?.[0];
    if (isThisRound(event) && candidate?.mode !== 'history' && candidate) review = candidate;
  };
  const onSuccess = (event) => {
    if (isThisRound(event)) settle({ review });
  };
  const onFailure = (event) => {
    if (isThisRound(event)) settle({ error: event.detail.exception_message || '本轮渲染已中断' });
  };
  const onDisconnect = () => settle({ error: 'ComfyUI 连接中断，请确认本轮结果后再继续' });
  const onAbort = () => settle({ error: '已离开当前导演台，抽卡循环结束' });
  const listeners = [
    ['executed', onReview], ['execution_success', onSuccess], ['execution_error', onFailure],
    ['execution_interrupted', onFailure], ['reconnecting', onDisconnect],
  ];
  for (const [name, listener] of listeners) api.addEventListener(name, listener);
  signal?.addEventListener('abort', onAbort, { once: true });

  const submit = api.queuePrompt;
  let receipt;
  let rejection;
  async function markSubmission(number, prompt, ...options) {
    const entry = prompt?.output?.[String(director.id)];
    if (app.graph !== director.graph || entry?.class_type !== 'EagleH3DirectorNode') {
      rejection = new Error('提交时找不到当前 H3 导演台');
      throw rejection;
    }
    const output = { ...prompt.output, [String(director.id)]: { ...entry, _meta: {
      ...entry._meta, eagle_h3_card_render: marker,
    } } };
    try {
      receipt = await submit.call(this, number, { ...prompt, output }, ...options);
      return receipt;
    } catch (error) {
      rejection = error;
      throw error;
    }
  }

  try {
    api.queuePrompt = markSubmission;
    try {
      await app.queuePrompt(0, 1);
    } finally {
      if (api.queuePrompt === markSubmission) api.queuePrompt = submit;
    }
    if (rejection) throw rejection;
    if (receipt?.prompt_id !== marker.id) throw new Error('未收到本轮渲染回执，请确认 ComfyUI 已加载更新');
    const result = await done;
    if (result.error) throw new Error(result.error);
    const decision = result.review?.decision;
    return { paused: result.review?.awaiting_review === true || ['stop', 'approve_stop'].includes(decision) };
  } finally {
    for (const [name, listener] of listeners) api.removeEventListener(name, listener);
    signal?.removeEventListener('abort', onAbort);
  }
}

const APPROVED_DECISIONS = new Set(["approved", "approve", "auto", "approve_stop"]);
const receivingDirectors = new WeakSet();
const automaticDeliveries = new WeakMap();
const RECENT_AUTOMATIC_HANDOFFS = 256;

/** @typedef {{ run_id: string, index: number, revision: number, preview_token?: string }} ContinuationFrameRequest */

/**
 * @param {Record<string, any> | null | undefined} review
 * @param {Record<string, any> | null | undefined} take
 * @returns {ContinuationFrameRequest | null}
 */
export function continuationFrameRequest(review, take) {
  if (!review || review.awaiting_review || !take || !(take.clip_path || take.preview_url)) return null;
  const runId = String(review.run_name || "").trim();
  const { index, revision } = take;
  const decision = String(take.decision || "").trim().toLowerCase();
  if (!runId || !APPROVED_DECISIONS.has(decision)
    || !Number.isSafeInteger(index) || index < 0
    || !Number.isSafeInteger(revision) || revision < 1) return null;

  const currentClip = review.preview_clip || review.clip_path;
  const previewUrl = take.preview_url || (take.clip_path && take.clip_path === currentClip && review.preview_url);
  let previewToken = "";
  if (previewUrl) {
    try {
      previewToken = new URL(previewUrl, "http://localhost").searchParams.get("clip") || "";
    } catch {
      // Disk history in the default output directory can be exported by run ID alone.
    }
  }
  return { run_id: runId, index, revision, ...(previewToken ? { preview_token: previewToken } : {}) };
}

/** @param {any} node */
function findUpstreamDirector(node) {
  const pending = [node];
  const visited = new Set();
  let director = null;
  while (pending.length) {
    const current = pending.pop();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    if (current.type === "EagleH3DirectorNode") {
      if (director) throw new Error("上游连接了多个 H3 导演台，请检查工作流连线");
      director = current;
      continue;
    }
    const graph = current.graph;
    if (!graph) continue;
    for (const [slot, input] of (current.inputs || []).entries()) {
      const id = input.link;
      if (id == null) continue;
      const link = current.getInputLink?.(slot)
        || graph.links?.get?.(id) || graph.links?.[id]
        || graph._links?.get?.(id) || graph._links?.[id];
      const originId = Array.isArray(link) ? link[1] : link?.origin_id;
      if (originId != null) pending.push(graph.getNodeById?.(originId));
    }
  }
  if (!director) throw new Error("未找到上游 H3 导演台，请检查工作流连线");
  return director;
}

/**
 * @param {any} node
 * @param {ContinuationFrameRequest} request
 * @param {(path: string, options: RequestInit) => Promise<Response>} fetchApi
 * @param {AbortSignal} [signal]
 * @param {{automatic?: boolean}} [options]
 */
export async function sendReviewContinuation(node, request, fetchApi, signal, { automatic = false } = {}) {
  signal?.throwIfAborted();
  const director = findUpstreamDirector(node);
  if (automatic && director._h3AutoReturnEnabled?.() !== true) return false;
  if (typeof director._h3ReceiveContinuationFrame !== "function") {
    if (automatic) return false;
    throw new Error("上游 H3 导演台暂时无法接收尾帧");
  }
  if (receivingDirectors.has(director)) {
    if (automatic) return false;
    throw new Error("导演台正在接收尾帧，请稍后再试");
  }
  receivingDirectors.add(director);
  try {
    const response = await fetchApi("/eagle_h3_pipeline/continuation_frame", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(director._h3IncludeContinuationVideo?.() === true ? { ...request, include_video: true } : request),
      signal,
    });
    const result = await response.json().catch(() => null);
    signal?.throwIfAborted();
    if (!response.ok || result?.status !== "ok") {
      throw new Error(result?.error || result?.message || `尾帧接口请求失败（HTTP ${response.status}）`);
    }
    if (result.run_id !== request.run_id || result.index !== request.index || result.revision !== request.revision
      || result.frame?.type !== "temp" || typeof result.frame?.filename !== "string" || !result.frame.filename) {
      throw new Error("尾帧接口返回的图片或版本与所选片段不匹配");
    }
    if (findUpstreamDirector(node) !== director) throw new Error("上游 H3 导演台已变更，请重新回传");
    if (automatic) {
      if (director._h3AutoReturnEnabled?.() !== true) return false;
      return (await director._h3ReceiveContinuationFrame(result, { automatic: true })) !== false;
    }
    await director._h3ReceiveContinuationFrame(result);
  } finally {
    receivingDirectors.delete(director);
  }
}

/** @param {Record<string, any> | null | undefined} review */
function approvedLiveTake(review) {
  if (review?.approved !== true || review.awaiting_review || review.restored_history
    || review.read_only || review.mode === "history" || !Array.isArray(review.history)) return null;
  const clip = review.preview_clip || review.clip_path;
  const matching = review.history.filter((take) => (
    take?.active === true && take.index === review.current_index
    && (clip ? take.clip_path === clip : review.preview_url && take.preview_url === review.preview_url)
  ));
  return matching.length === 1 ? matching[0] : null;
}

/**
 * @param {any} node
 * @param {Record<string, any> | null | undefined} review
 * @param {(path: string, options: RequestInit) => Promise<Response>} fetchApi
 * @param {AbortSignal} [signal]
 */
export async function autoReturnReviewContinuation(node, review, fetchApi, signal) {
  const take = approvedLiveTake(review);
  const request = continuationFrameRequest(review, take);
  if (!request || signal?.aborted) return false;

  let director;
  try {
    director = findUpstreamDirector(node);
  } catch {
    return false;
  }
  if (director._h3AutoReturnEnabled?.() !== true) return false;

  let deliveries = automaticDeliveries.get(director);
  if (!deliveries) {
    deliveries = { recent: new Set(), tail: Promise.resolve(false) };
    automaticDeliveries.set(director, deliveries);
  }
  // The resolved clip path also distinguishes same-named runs in different output roots.
  const key = JSON.stringify([request.run_id, request.index, request.revision, take.clip_path || request.preview_token]);
  if (deliveries.recent.has(key)) return false;
  deliveries.recent.add(key);

  const transfer = deliveries.tail.then(async () => {
    if (signal?.aborted) return false;
    try {
      if (findUpstreamDirector(node) !== director) return false;
      return (await sendReviewContinuation(node, request, fetchApi, signal, { automatic: true })) === true;
    } catch (error) {
      if (!signal?.aborted) console.warn("[Eagle H3 Review] 自动回传尾帧失败", error);
      return false;
    }
  });
  deliveries.tail = transfer;
  const delivered = await transfer;
  if (!delivered) deliveries.recent.delete(key);
  else if (deliveries.recent.size > RECENT_AUTOMATIC_HANDOFFS) {
    deliveries.recent.delete(deliveries.recent.values().next().value);
  }
  return delivered;
}

/** @param {any} graph @param {unknown} id */
function executionNode(graph, id) {
  let node;
  for (const part of String(id ?? "").split(":")) {
    if (!part || !graph) return null;
    node = graph.getNodeById?.(part) || (/^\d+$/.test(part) && graph.getNodeById?.(Number(part)));
    graph = node?.subgraph;
  }
  return node;
}

/** @typedef {{prompt_id?: string, node?: string | number, display_node?: string | number,
 *  nodes?: Array<string | number>, output?: Record<string, any>}} ReviewExecutionDetail */

/**
 * Listen to the live job because node.onExecuted can also replay saved results.
 * @param {any} node
 * @param {EventTarget & {fetchApi: (path: string, options: RequestInit) => Promise<Response>}} api
 * @param {() => any} rootGraph
 */
export function watchLiveReviewContinuation(node, api, rootGraph) {
  const controller = new AbortController();
  let promptId = "";
  let cachedNodes = new Set();
  /** @param {ReviewExecutionDetail | undefined} detail */
  const stopPrompt = (detail) => {
    if (String(detail?.prompt_id || "") === promptId) promptId = "";
  };
  /** @type {Record<string, (detail: ReviewExecutionDetail | undefined) => void>} */
  const listeners = {
    execution_start: (detail) => {
      promptId = String(detail?.prompt_id || "");
      cachedNodes = new Set();
    },
    execution_cached: (detail) => {
      const nodes = detail?.nodes;
      if (promptId && promptId === String(detail?.prompt_id || "") && Array.isArray(nodes)) {
        cachedNodes = new Set(nodes.map(String));
      }
    },
    executed: (detail) => {
      const displayId = detail?.display_node || detail?.node;
      if (!promptId || String(detail?.prompt_id || "") !== promptId
        || cachedNodes.has(String(detail?.node || displayId))
        || executionNode(rootGraph(), displayId) !== node) return;
      const raw = detail?.output?.h3_review;
      const review = Array.isArray(raw) ? raw.filter((item) => item && typeof item === "object" && !Array.isArray(item)).at(-1) : raw;
      if (!review) return;
      void autoReturnReviewContinuation(node, review, api.fetchApi.bind(api), controller.signal);
    },
    execution_success: stopPrompt,
    execution_error: stopPrompt,
    execution_interrupted: stopPrompt,
  };
  /** @param {Event} event */
  const handle = (event) => {
    const { detail } = /** @type {CustomEvent<ReviewExecutionDetail>} */ (event);
    listeners[event.type](detail);
  };
  for (const name of Object.keys(listeners)) api.addEventListener(name, handle);
  return () => {
    controller.abort();
    for (const name of Object.keys(listeners)) api.removeEventListener(name, handle);
  };
}

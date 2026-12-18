<script>
  import { onDestroy } from "svelte";
  import { continuationFrameRequest } from "../../../web/js/h3_review_continuation.js";
  import {
    currentReviewTake,
    normalizeReview,
    normalizeWorkspace,
    pendingReviewIdentity,
    reviewPhase,
    serializeWorkspace,
    snapRetryLength,
    takeKey,
    workspaceForPendingReview,
  } from "../lib/contracts.js";

  /** @type {Record<string, any>} */
  export let initialReview = {};
  /** @type {Record<string, any>} */
  export let initialWorkspace = {};
  /** @type {(path: string, previewUrl?: string) => string} */
  export let resolveVideoUrl = (path, previewUrl) => previewUrl || String(path || "");
  /** @type {(state: string) => void} */
  export let onWorkspaceChange = () => {};
  /** @type {(decision: string, payload: Record<string, any>) => Promise<Record<string, any> | void>} */
  export let onDecision = async () => {};
  /** @type {((request: import("../../../web/js/h3_review_continuation.js").ContinuationFrameRequest, signal: AbortSignal) => Promise<void>) | undefined} */
  export let onContinuation = undefined;

  let review = normalizeReview(initialReview);
  let workspace = workspaceForPendingReview(normalizeWorkspace(initialWorkspace), review, true);
  let busy = false;
  /** @type {HTMLVideoElement | undefined} */
  let player;
  let currentTime = 0;
  let duration = 0;
  let localStatus = "";
  let continuationStatus = "";
  /** @type {AbortController | undefined} */
  let continuationAbort;
  let lockedToken = "";
  let remainingSeconds = 0;
  /** @type {number | undefined} */
  let countdownTimer;

  $: history = /** @type {Array<Record<string, any>>} */ (review.history || []);
  $: currentTake = currentReviewTake(review);
  $: selectedTake = history.find((/** @type {Record<string, any>} */ item) => takeKey(item) === workspace.selectedTakeKey) || currentTake;
  $: selectedKey = takeKey(selectedTake);
  $: historicalTake = Boolean(selectedTake && currentTake && selectedKey !== takeKey(currentTake));
  $: selectedScene = selectedTake ? Number(selectedTake.index || 0) + 1 : Number(review.current_index || 0) + 1;
  $: selectedRevision = Number(selectedTake?.revision || 1);
  $: currentClip = review.preview_clip || review.clip_path || "";
  $: clipPath = selectedTake?.clip_path || currentClip;
  $: previewUrl = resolveVideoUrl(clipPath, selectedTake?.preview_url || (clipPath === currentClip ? review.preview_url : ""));
  $: continuationRequest = continuationFrameRequest(review, selectedTake);
  $: phase = reviewPhase(review);
  $: decisionLocked = Boolean(lockedToken && lockedToken === String(review.token || ""));
  $: decisionDisabled = busy || decisionLocked || phase !== "reviewing";
  $: reviewDeadline = phase === "reviewing" && review.token && !decisionLocked
    && Number.isFinite(review.review_deadline_ms) ? review.review_deadline_ms : 0;
  $: updateCountdown(reviewDeadline);
  $: timeoutSeconds = Number((workspace.timeoutMinutes * 60).toPrecision(15));
  $: rawReviewLength = phase === "reviewing" ? Number(review.length ?? currentTake?.length ?? 0) : 0;
  $: reviewFps = Math.max(1, Number(review.fps || review.output_fps || 24));
  $: retrySeconds = workspace.retryLength > 0 ? workspace.retryLength / reviewFps : 0;
  $: phaseLabel = ({
    idle: "空闲",
    ready: "片段已就绪",
    reviewing: "等待审片",
    approved: review.mode === "auto" || review.decision === "auto" ? "自动通过" : "已批准",
    retrying: "正在重试",
    stopped: "已停止",
    error: "发生错误",
    history: "只读回看",
  })[phase] || phase;
  $: phaseStatus = ({
    idle: "运行工作流以生成候选片段",
    ready: "可回看已生成的片段",
    reviewing: historicalTake ? "批准与重试作用于当前待审版本" : "检查视频后选择下一步",
    approved: "可回看已通过的片段",
    retrying: "已提交重做，等待新片段",
    stopped: review.decision === "approve_stop" ? "已批准当前片段并停止循环" : "循环已停止",
    error: "审片流程发生错误",
    history: "历史快照",
  })[phase];

  /** @param {unknown} value */
  export function setReview(value) {
    const nextReview = normalizeReview(value);
    const previousPending = pendingReviewIdentity(review);
    const nextPending = pendingReviewIdentity(nextReview);
    if (nextReview.run_name !== review.run_name || nextReview.awaiting_review) {
      continuationAbort?.abort();
      continuationStatus = "";
    }
    review = nextReview;
    if (nextPending && nextPending === previousPending) return;

    if (!nextPending || lockedToken !== String(review.token || "")) lockedToken = "";
    localStatus = "";
    busy = false;
    if (nextPending) {
      workspace = workspaceForPendingReview(workspace, review, !previousPending);
      persist();
    } else if (previousPending) {
      workspace = { ...workspace, retryRunName: "", retryTakeKey: "", retryLength: 0 };
      persist();
    }
  }

  /** @param {unknown} value */
  export function setWorkspace(value) {
    workspace = workspaceForPendingReview(normalizeWorkspace(value), review, true);
  }

  /** @param {unknown} value */
  export function setBusy(value) {
    busy = Boolean(value);
  }

  /** @param {unknown} value */
  export function setLockedToken(value) {
    lockedToken = String(value || "");
  }

  export function disposeMedia() {
    const media = player;
    if (!media) return;
    try { media.pause(); } catch (_) {}
    media.removeAttribute("src");
    try { media.load(); } catch (_) {}
    player = undefined;
  }

  onDestroy(() => {
    clearTimeout(countdownTimer);
    continuationAbort?.abort();
    disposeMedia();
  });

  /** @param {number} deadline */
  function updateCountdown(deadline) {
    clearTimeout(countdownTimer);
    if (!deadline) return;
    const remainingMs = Math.max(0, deadline - Date.now());
    remainingSeconds = Math.ceil(remainingMs / 1000);
    if (remainingMs > 0) {
      countdownTimer = window.setTimeout(() => updateCountdown(deadline), remainingMs % 1000 || 1000);
    }
  }

  function persist() {
    onWorkspaceChange?.(serializeWorkspace(workspace));
  }

  /** @param {Record<string, any>} take */
  function selectTake(take) {
    workspace = { ...workspace, selectedTakeKey: takeKey(take) };
    currentTime = 0;
    duration = 0;
    persist();
  }

  /** @param {Record<string, any>} patch */
  function patchWorkspace(patch) {
    workspace = normalizeWorkspace({ ...workspace, ...patch });
    persist();
  }

  /** @param {Event} event */
  function changeRetryLength(event) {
    const input = /** @type {HTMLInputElement} */ (event.currentTarget);
    const retryLength = snapRetryLength(input.value);
    input.value = String(retryLength);
    patchWorkspace({ retryLength });
  }

  function onLoadedMetadata() {
    const media = player;
    duration = media && Number.isFinite(media.duration) ? media.duration : 0;
    currentTime = media && Number.isFinite(media.currentTime) ? media.currentTime : 0;
    if (workspace.autoplay) media?.play?.().catch(() => {});
  }

  function onTimeUpdate() {
    const media = player;
    currentTime = media && Number.isFinite(media.currentTime) ? media.currentTime : 0;
  }

  /** @param {Event} event */
  function seek(event) {
    const input = /** @type {HTMLInputElement} */ (event.currentTarget);
    const value = Number(input.value || 0);
    if (player && Number.isFinite(value)) player.currentTime = value;
    currentTime = value;
  }

  /** @param {unknown} value */
  function formatTime(value) {
    const total = Math.max(0, Number(value) || 0);
    const minutes = Math.floor(total / 60);
    const seconds = (total - minutes * 60).toFixed(2).padStart(5, "0");
    return `${String(minutes).padStart(2, "0")}:${seconds}`;
  }

  async function sendContinuation() {
    const request = continuationRequest;
    if (!request || continuationAbort || !onContinuation) return;
    const label = `场景 ${request.index + 1} · r${String(request.revision).padStart(4, "0")}`;
    const controller = new AbortController();
    continuationAbort = controller;
    continuationStatus = "正在回传尾帧…";
    try {
      await onContinuation(request, controller.signal);
      if (!controller.signal.aborted) continuationStatus = `${label} 的尾帧已送回导演台`;
    } catch (error) {
      if (!controller.signal.aborted) {
        continuationStatus = `尾帧回传失败。${error instanceof Error ? error.message : String(error)}`;
      }
    } finally {
      continuationAbort = undefined;
    }
  }

  /** @param {string} decision */
  async function decide(decision) {
    const submittedReview = pendingReviewIdentity(review);
    if (busy || decisionLocked || !submittedReview) return;
    const token = String(review.token || "");
    busy = true;
    localStatus = "正在提交决策…";
    try {
      const result = await onDecision?.(decision, {
        retry_prompt: workspace.retryPrompt,
        retry_seed: Number(workspace.retrySeed ?? -1),
        retry_length: decision === "retry" ? workspace.retryLength : 0,
        resume_scene: decision === "resume" ? selectedScene : 0,
        assemble_partial_on_stop: Boolean(workspace.assemblePartial),
        auto_continue_timeout_minutes: Number(workspace.timeoutMinutes || 0),
        unload_models_while_waiting: Boolean(workspace.unloadModels),
        token,
        run_name: String(review.run_name || ""),
      });
      if (submittedReview !== pendingReviewIdentity(review)) return;
      const resolvedToken = String(result?.lockedToken || token);
      if (resolvedToken) lockedToken = resolvedToken;
      localStatus = ({
        approve: "已提交批准",
        approve_stop: "已提交批准并停止",
        retry: "已提交重试",
        reroll: "已提交换种子",
        resume: "已提交从所选场景重做",
      })[decision] || "决策已提交";
    } catch (error) {
      if (submittedReview === pendingReviewIdentity(review)) {
        localStatus = `提交失败：${error instanceof Error ? error.message : String(error)}`;
      }
    } finally {
      if (submittedReview === pendingReviewIdentity(review)) busy = false;
    }
  }
</script>

<main class="review-workspace" data-phase={phase}>
  <header>
    <div>
      <h3>🦅 H3 审片工作台</h3>
      {#if selectedTake || clipPath}
        <p>场景 {selectedScene} · r{String(selectedRevision).padStart(4, "0")}{historicalTake ? " · 历史版本" : ""}</p>
      {/if}
    </div>
    <span class="phase">{phaseLabel}{reviewDeadline ? ` · 剩余 ${remainingSeconds} 秒` : ""}</span>
  </header>

  {#if history.length > 0}
    <nav class="takes" aria-label="候选片段">
      {#each history as take (takeKey(take))}
        <button class:active={takeKey(take) === selectedKey} on:click={() => selectTake(take)}>
          <strong>S{Number(take.index || 0) + 1}</strong>
          <span>r{String(Number(take.revision || 1)).padStart(4, "0")}</span>
        </button>
      {/each}
    </nav>
  {/if}

  <section class="player-card">
    {#if previewUrl}
      {#key previewUrl}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video bind:this={player} src={previewUrl} controls playsinline preload="metadata"
          on:loadedmetadata={onLoadedMetadata} on:timeupdate={onTimeUpdate}></video>
      {/key}
      <div class="scrubber">
        <time>{formatTime(currentTime)}</time>
        <input aria-label="视频播放进度" type="range" min="0" max={Math.max(0.01, duration)} step="0.01"
          value={currentTime} on:input={seek} />
        <time>{formatTime(duration)}</time>
      </div>
    {:else}
      <div class="empty">{phase === "history" ? "暂无历史片段" : "暂无候选片段"}</div>
    {/if}
  </section>

  {#if onContinuation && continuationRequest}
    <div class="continuation">
      <button type="button" aria-disabled={Boolean(continuationAbort)} on:click={sendContinuation}>尾帧送回导演台</button>
      <span role="status">{continuationStatus}</span>
    </div>
  {/if}

  {#if review.summary}
    <p class="summary">{review.summary}</p>
  {/if}

  <section class="form-card">
    <label class="prompt">
      <span>重试提示词</span>
      <textarea value={workspace.retryPrompt} disabled={decisionDisabled}
        on:input={(event) => patchWorkspace({ retryPrompt: event.currentTarget.value })}
        placeholder="只在重试时覆盖当前镜头提示词"></textarea>
    </label>
    <div class="grid">
      <label><span>种子</span><input type="number" value={workspace.retrySeed} disabled={decisionDisabled}
        on:change={(event) => patchWorkspace({ retrySeed: Number(event.currentTarget.value) })} /></label>
      <label><span>重试覆盖帧数（0 或 17k+5）</span><input type="number" min="0" max="3592" step="1"
        value={workspace.retryLength} disabled={decisionDisabled} on:change={changeRetryLength} />
        <small>{workspace.retryLength ? `约 ${retrySeconds.toFixed(2)} 秒 @ ${reviewFps}fps` : "0 = 沿用当前帧长"}</small>
        {#if rawReviewLength > 0}<small>当前待审原始帧数 {rawReviewLength}</small>{/if}</label>
      <label><span>下次等待自动通过（秒）</span><input type="number" min="0" max="86400" step="1" value={timeoutSeconds}
        on:change={(event) => patchWorkspace({ timeoutMinutes: Number(event.currentTarget.value) / 60 })} />
        <small>0 = 无限等待 · 仅对下次等待生效</small></label>
    </div>
    <div class="toggles">
      <label><input type="checkbox" checked={workspace.assemblePartial}
        on:change={(event) => patchWorkspace({ assemblePartial: event.currentTarget.checked })} /> 停止时合成已批准片段</label>
      <label><input type="checkbox" checked={workspace.unloadModels}
        on:change={(event) => patchWorkspace({ unloadModels: event.currentTarget.checked })} /> 等待时卸载模型</label>
      <label><input type="checkbox" checked={workspace.autoplay}
        on:change={(event) => patchWorkspace({ autoplay: event.currentTarget.checked })} /> 切换候选时自动播放</label>
    </div>
  </section>

  <footer>
    <button class="approve" disabled={decisionDisabled} on:click={() => decide("approve")}>批准并继续</button>
    <button disabled={decisionDisabled} on:click={() => decide("retry")}>按修改重试</button>
    <button disabled={decisionDisabled} on:click={() => decide("reroll")}>换种子</button>
    <button disabled={decisionDisabled || !selectedTake} on:click={() => decide("resume")}>从所选场景重做</button>
    <button class="stop" disabled={decisionDisabled} on:click={() => decide("approve_stop")}>批准并停止</button>
  </footer>

  <div class="status" aria-live="polite">{localStatus || (decisionLocked ? "本次决策已提交" : phaseStatus)}</div>
</main>

<style>
  .review-workspace{--bg:var(--comfy-menu-bg,var(--bg-color,#0d1016));--panel:color-mix(in srgb,var(--bg) 91%,white 9%);--panel2:color-mix(in srgb,var(--bg) 84%,white 16%);--fg:var(--fg-color,#e8ebf2);--muted:var(--descrip-text,#95a0b3);--border:var(--border-color,#354055);--primary:var(--p-primary-color,#397fd1);box-sizing:border-box;width:100%;height:100%;min-height:0;padding:10px;display:flex;flex-direction:column;gap:9px;background:var(--bg);color:var(--fg);font:12px/1.4 system-ui,"Segoe UI",sans-serif;overflow:hidden}.review-workspace :is(header,nav,section,footer,div,label,button,input,textarea,video,time,p,h3,span,strong,small){box-sizing:border-box}
  .review-workspace > :not(.player-card){flex:none}
  header{display:flex;align-items:center;justify-content:space-between;gap:10px}h3{margin:0;font-size:15px}header p{margin:2px 0 0;color:var(--muted);font-size:10px}.phase{padding:4px 9px;border:1px solid var(--border);border-radius:999px;background:var(--panel);font-weight:700}.review-workspace[data-phase="reviewing"] .phase{color:#ffd267;border-color:#856c2c}.review-workspace[data-phase="approved"] .phase{color:#79dda0;border-color:#377d50}.review-workspace[data-phase="error"] .phase,.review-workspace[data-phase="stopped"] .phase{color:#ff9797;border-color:#814040}
  .takes{display:flex;gap:6px;overflow-x:auto;padding-bottom:2px}.takes button{flex:0 0 auto;display:flex;gap:5px;align-items:center;padding:5px 9px;border:1px solid var(--border);border-radius:6px;background:var(--panel);color:var(--fg);cursor:pointer}.takes button.active{background:var(--primary);border-color:var(--primary);color:white}.takes span{font-size:10px;opacity:.8}
  .player-card{flex:1 0 190px;min-height:190px;display:flex;flex-direction:column;border:1px solid var(--border);border-radius:8px;background:#05070b;overflow:hidden}.player-card video{display:block;flex:1 1 0;min-height:0;width:100%;object-fit:contain;background:#000}.empty{flex:1;display:grid;place-items:center;color:var(--muted)}.scrubber{flex:none;display:grid;grid-template-columns:58px 1fr 58px;align-items:center;gap:7px;padding:7px 10px;background:#0c111a}.scrubber time{font:10px ui-monospace,monospace;color:#c4cede}.scrubber time:last-child{text-align:right}.scrubber input{width:100%;accent-color:var(--primary)}
  .summary{margin:0;padding:7px 9px;border-left:3px solid var(--primary);background:var(--panel);color:var(--muted);white-space:pre-wrap;max-height:62px;overflow:auto}.form-card{display:flex;flex-direction:column;gap:8px;padding:9px;border:1px solid var(--border);border-radius:8px;background:var(--panel)}label span{display:block;margin-bottom:3px;color:var(--muted);font-size:10px}.prompt textarea,input{width:100%;border:1px solid var(--border);border-radius:5px;background:var(--bg);color:var(--fg);font:inherit}.prompt textarea{height:62px;padding:7px;resize:vertical}.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.grid input{height:29px;padding:4px 7px}.grid small{display:block;margin-top:3px;color:var(--muted);font-size:9px}.toggles{display:flex;gap:12px;flex-wrap:wrap;color:var(--muted)}.toggles label{display:flex;align-items:center;gap:5px}.toggles input{width:auto;accent-color:var(--primary)}
  .continuation{display:flex;align-items:center;gap:7px;flex-wrap:wrap;color:var(--muted)}
  .continuation button{min-height:28px;padding:3px 9px;border:1px solid var(--border);border-radius:6px;background:var(--panel2);color:var(--fg);font:inherit;cursor:pointer}
  .continuation button:hover{border-color:var(--primary)}
  .continuation button[aria-disabled="true"]{opacity:.42;cursor:not-allowed}
  footer{display:flex;flex-wrap:wrap;gap:7px}footer button{flex:1 1 110px;min-height:31px;padding:5px 9px;border:1px solid var(--border);border-radius:6px;background:var(--panel2);color:var(--fg);font:inherit;font-weight:650;cursor:pointer}footer button:hover:not(:disabled){border-color:var(--primary)}footer button:disabled{opacity:.42;cursor:not-allowed}footer .approve{background:#225d3b;border-color:#358158;color:#e9fff0}footer .stop{background:#5a2831;border-color:#8e4552;color:#ffecef}.status{min-height:18px;color:var(--muted);font-size:10px}
  @media(max-width:520px){.grid{grid-template-columns:1fr}.toggles{flex-direction:column;gap:5px}}
</style>

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const helperPath = new URL("../web/js/h3_review_continuation.js", import.meta.url);
const source = readFileSync(helperPath, "utf8");
const { autoReturnReviewContinuation, continuationFrameRequest, sendReviewContinuation, watchLiveReviewContinuation } =
  await import(`data:text/javascript,${encodeURIComponent(source)}`);

const selectedTake = {
  index: 0,
  revision: 2,
  clip_path: "h3_eagle_chains/run-a/selected.mp4",
  preview_url: "/eagle_h3_pipeline/preview?clip=selected%3D.signature",
  decision: "approved",
};
const review = {
  run_name: "run-a",
  current_index: 1,
  approved: true,
  awaiting_review: false,
  preview_clip: "h3_eagle_chains/run-a/current.mp4",
  preview_url: "/eagle_h3_pipeline/preview?clip=current.signature",
};
const request = { run_id: "run-a", index: 0, revision: 2, preview_token: "selected=.signature" };
const result = {
  status: "ok", run_id: "run-a", index: 0, revision: 2, scene_id: "scene-1",
  frame: { filename: "frame.png", subfolder: "eagle_h3_continuations", type: "temp" },
};

test("uses the approved selected revision and its own signed URL", () => {
  assert.deepEqual(continuationFrameRequest(review, selectedTake), request);
  assert.deepEqual(continuationFrameRequest(review, { ...selectedTake, preview_url: "" }), {
    run_id: "run-a", index: 0, revision: 2,
  });
});

test("does not offer a continuation for a pending review or an unapproved take", () => {
  assert.equal(continuationFrameRequest({ ...review, awaiting_review: true }, selectedTake), null);
  assert.equal(continuationFrameRequest(review, { ...selectedTake, decision: "retry" }), null);
  assert.equal(continuationFrameRequest(review, { ...selectedTake, decision: "reviewing" }), null);
  assert.equal(continuationFrameRequest({ ...review, run_name: "" }, selectedTake), null);
  assert.equal(continuationFrameRequest(review, { ...selectedTake, revision: 0 }), null);
});

function graphFixture() {
  const reviews = [{ id: 1, inputs: [{ link: 21 }, { link: 22 }] }, { id: 7, inputs: [{ link: 27 }] }];
  const relay = { id: 2, inputs: [{ link: 23 }, { link: 24 }] };
  const received = [];
  const unrelated = [];
  const director = {
    id: 3, type: "EagleH3DirectorNode",
    _h3AutoReturnEnabled: () => false,
    async _h3ReceiveContinuationFrame(payload, options) {
      received.push(options ? { payload, options } : payload);
    },
  };
  const otherDirector = {
    id: 4, type: "EagleH3DirectorNode",
    async _h3ReceiveContinuationFrame(payload) { unrelated.push(payload); },
  };
  const links = new Map([
    [21, { origin_id: 2 }],
    [22, [22, 3, 0, 1, 1, "VIDEO"]],
    [23, { origin_id: 3 }],
    [24, { origin_id: 1 }],
    [27, { origin_id: 2 }],
  ]);
  const nodes = new Map([...reviews, relay, director, otherDirector].map((node) => [node.id, node]));
  const graph = { links, getNodeById: (id) => nodes.get(id) };
  for (const node of nodes.values()) node.graph = graph;
  return { graph, reviews, director, received, unrelated, links };
}

test("passes the exact exported tail frame to the unambiguous upstream Director", async () => {
  const { reviews, received, unrelated } = graphFixture();
  await sendReviewContinuation(reviews[0], request, async (path, options) => {
    assert.equal(path, "/eagle_h3_pipeline/continuation_frame");
    assert.equal(options.method, "POST");
    assert.equal(options.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(options.body), request);
    return Response.json(result);
  });
  assert.deepEqual(received, [result]);
  assert.deepEqual(unrelated, []);
});

test("refuses to export when no unique Director is connected", async () => {
  const { reviews, links } = graphFixture();
  const fetch = () => assert.fail("the backend must not be called without a unique Director");
  links.set(22, { origin_id: 4 });
  await assert.rejects(sendReviewContinuation(reviews[0], request, fetch), /多个.*导演台/);
  reviews[0].inputs = [];
  await assert.rejects(sendReviewContinuation(reviews[0], request, fetch), /未找到.*导演台/);
});

test("rejects a stale or unapproved backend result before updating the Director", async () => {
  const { reviews, received } = graphFixture();
  await assert.rejects(sendReviewContinuation(reviews[0], request, async () => (
    Response.json({ error: "请先批准这个片段版本" }, { status: 409 })
  )), /请先批准这个片段版本/);
  await assert.rejects(sendReviewContinuation(reviews[0], request, async () => (
    Response.json({ ...result, revision: 3 })
  )), /版本/);
  assert.deepEqual(received, []);
});

test("does not import after the upstream Director changes during export", async () => {
  const { reviews, received, unrelated, links } = graphFixture();
  await assert.rejects(sendReviewContinuation(reviews[0], request, async () => {
    links.set(22, { origin_id: 4 });
    links.set(23, { origin_id: 4 });
    return Response.json(result);
  }), /导演台.*变更/);
  assert.deepEqual(received, []);
  assert.deepEqual(unrelated, []);
});

test("serializes imports to the same Director across both review displays", async () => {
  const { reviews, received } = graphFixture();
  let finishExport;
  const pendingExport = new Promise((resolve) => { finishExport = resolve; });
  const first = sendReviewContinuation(reviews[0], request, () => pendingExport);
  await assert.rejects(sendReviewContinuation(reviews[1], request, () => {
    assert.fail("the pending import must finish before another export starts");
  }), /导演台正在接收/);
  finishExport(Response.json(result));
  await first;
  await sendReviewContinuation(reviews[1], request, async () => Response.json(result));
  assert.deepEqual(received, [result, result]);
});

const activeTake = { index: 1, revision: 3, active: true, decision: "approved",
  clip_path: review.preview_clip, preview_url: review.preview_url };
const liveReview = { ...review, mode: "interactive", decision: "approve",
  history: [{ ...selectedTake, active: true }, activeTake] };
const activeRequest = { run_id: "run-a", index: 1, revision: 3, preview_token: "current.signature" };
const activeResult = { ...result, index: 1, revision: 3 };

test("automatic handoff extracts the live current approved take for the opted-in Director", async () => {
  const { reviews, director, received, unrelated } = graphFixture();
  director._h3AutoReturnEnabled = () => true;
  assert.equal(await autoReturnReviewContinuation(reviews[0], liveReview, async (_path, options) => {
    assert.deepEqual(JSON.parse(options.body), activeRequest);
    return Response.json(activeResult);
  }), true);
  assert.deepEqual(received, [{ payload: activeResult, options: { automatic: true } }]);
  assert.deepEqual(unrelated, []);
});

test("automatic handoff ignores disabled, pending, and historical review updates", async () => {
  const { reviews, director, received } = graphFixture();
  let calls = 0;
  const fetch = async () => { calls++; return Response.json(activeResult); };
  assert.equal(await autoReturnReviewContinuation(reviews[0], liveReview, fetch), false);
  director._h3AutoReturnEnabled = () => true;
  for (const payload of [
    { ...liveReview, awaiting_review: true },
    { ...liveReview, mode: "history" },
    { ...liveReview, restored_history: true },
    { ...liveReview, read_only: true },
    { ...liveReview, approved: false, decision: "retry" },
    { ...liveReview, history: [selectedTake, { ...activeTake, active: false }] },
  ]) {
    assert.equal(await autoReturnReviewContinuation(reviews[0], payload, fetch), false);
  }
  assert.equal(calls, 0);
  assert.deepEqual(received, []);
});

test("deduplicates the same automatic approval across panels and returns the following take", async () => {
  const { reviews, director, received } = graphFixture();
  director._h3AutoReturnEnabled = () => true;
  let finishExport;
  const pending = new Promise((resolve) => { finishExport = resolve; });
  const first = autoReturnReviewContinuation(reviews[0], liveReview, () => pending);
  let duplicateFetches = 0;
  const duplicateFetch = async () => { duplicateFetches++; return Response.json(activeResult); };
  assert.equal(await autoReturnReviewContinuation(reviews[1], liveReview, duplicateFetch), false);
  const secondReview = { ...liveReview, history: [selectedTake, { ...activeTake, revision: 4 }] };
  const following = autoReturnReviewContinuation(reviews[1], secondReview, async () => {
    assert.equal(received.length, 1);
    return Response.json({ ...activeResult, revision: 4 });
  });
  finishExport(Response.json(activeResult));
  assert.equal(await first, true);
  assert.equal(await following, true);
  assert.equal(await autoReturnReviewContinuation(reviews[0], liveReview, duplicateFetch), false);
  assert.equal(duplicateFetches, 0);
  assert.deepEqual(received.map(({ payload }) => payload.revision), [3, 4]);
});

test("automatic transfer respects toggling off during frame extraction and quiet busy rejection", async () => {
  const { reviews, director, received } = graphFixture();
  director._h3AutoReturnEnabled = () => true;
  assert.equal(await autoReturnReviewContinuation(reviews[0], liveReview, async () => {
    director._h3AutoReturnEnabled = () => false;
    return Response.json(activeResult);
  }), false);
  assert.deepEqual(received, []);
  director._h3AutoReturnEnabled = () => true;
  director._h3ReceiveContinuationFrame = async () => false;
  assert.equal(await autoReturnReviewContinuation(reviews[0], liveReview, async () => Response.json(activeResult)), false);
});

test("only live job events for the mounted review can automatically return a tail", async () => {
  const { graph, reviews, director, received } = graphFixture();
  director._h3AutoReturnEnabled = () => true;
  const api = new EventTarget();
  const flush = () => new Promise(setImmediate);
  const emit = (name, detail) => api.dispatchEvent(new CustomEvent(name, { detail }));
  const execution = { prompt_id: "live-prompt", node: "end.0.0.1", display_node: "1",
    output: { h3_review: [liveReview] } };
  let fetches = 0;
  api.fetchApi = async () => { fetches++; return Response.json(activeResult); };
  const unsubscribe = watchLiveReviewContinuation(reviews[0], api, () => graph);

  emit("executed", execution);
  emit("execution_start", { prompt_id: "cached-prompt" });
  emit("execution_cached", { prompt_id: "cached-prompt", nodes: [1] });
  emit("executed", { ...execution, node: "1", prompt_id: "cached-prompt" });
  emit("execution_start", { prompt_id: execution.prompt_id });
  emit("executed", { ...execution, display_node: "7" });
  await flush();
  assert.equal(fetches, 0);

  emit("executed", execution);
  await flush();
  assert.equal(fetches, 1);
  assert.equal(received.length, 1);

  unsubscribe();
  emit("execution_start", { prompt_id: execution.prompt_id });
  emit("executed", { ...execution, output: { h3_review: [{ ...liveReview,
    history: [{ ...activeTake, revision: 4 }] }] } });
  await flush();
  assert.equal(fetches, 1);
});

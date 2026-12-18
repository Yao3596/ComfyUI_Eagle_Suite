import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  assertResolvedDecision,
  isValidRetryLength,
  normalizeReview,
  normalizeWorkspace,
  pendingReviewIdentity,
  reviewPhase,
  serializeWorkspace,
  snapRetryLength,
  takeKey,
  workspaceForPendingReview,
} from "../src/lib/contracts.js";

const migrated = normalizeWorkspace({
  selected_take_key: "2:3:C:\\renders\\private\\clip.mp4",
  retry: { prompt: "new action", seed: 23, length: 124 },
  options: { assemble_partial: false, autoplay: true },
});
assert.equal(migrated.version, 2);
assert.equal(migrated.selectedTakeKey, "2:3");
assert.equal(migrated.retrySeed, 23);
assert.equal(migrated.retryLength, 124);
assert.equal(migrated.assemblePartial, false);
assert.equal(migrated.autoplay, true);

const serialized = JSON.parse(serializeWorkspace(migrated));
assert.equal(serialized.version, 2);
assert.deepEqual(serialized.retry, { prompt: "new action", seed: 23, length: 124 });
assert.equal(serialized.options.autoplay, true);
assert.equal(JSON.stringify(serialized).includes("clip.mp4"), false);
assert.equal(JSON.stringify(serialized).includes("renders"), false);

const review = normalizeReview({
  current_index: 2,
  preview_clip: "clip.mp4",
  awaiting_review: true,
});
assert.equal(review.history.length, 1);
assert.equal(takeKey(review.history[0]), "2:1");
assert.equal(reviewPhase(review), "reviewing");
assert.equal(reviewPhase(normalizeReview({})), "idle");
assert.equal(reviewPhase(normalizeReview({ approved: true })), "approved");
assert.equal(reviewPhase(normalizeReview({ decision: "stop" })), "stopped");
assert.equal(reviewPhase(normalizeReview({ mode: "history", awaiting_review: true })), "history");
assert.equal(reviewPhase(normalizeReview({ restored_history: true })), "history");

const pending = normalizeReview({
  ...review, run_name: "run-a", token: "live-token", prompt: "current", seed: 12, length: 243,
});
const retryDraft = workspaceForPendingReview(migrated, pending, true);
assert.equal(retryDraft.retryLength, 0);
assert.equal(retryDraft.retryPrompt, "current");
assert.equal(retryDraft.assemblePartial, false);
assert.equal(retryDraft.autoplay, true);
const savedDraft = serializeWorkspace({ ...retryDraft, retryPrompt: "draft", retryLength: 260 });
assert.equal(savedDraft.includes("live-token"), false);
const recovered = workspaceForPendingReview(normalizeWorkspace(savedDraft), pending, true);
assert.equal(recovered.retryLength, 260);
assert.equal(recovered.retryPrompt, "draft");
assert.equal(workspaceForPendingReview(recovered, { ...pending, run_name: "run-b" }, true).retryLength, 0);
assert.equal(workspaceForPendingReview(recovered, pending, false).retryLength, 0);
assert.notEqual(pendingReviewIdentity(pending), pendingReviewIdentity({ ...pending, token: "next-token" }));

assert.equal(snapRetryLength(0), 0);
assert.equal(snapRetryLength(5), 5);
assert.equal(snapRetryLength(17), 22);
assert.equal(snapRetryLength(124), 124);
assert.equal(snapRetryLength(125), 124);
assert.equal(snapRetryLength(99999), 3592);
assert.equal(isValidRetryLength(0), true);
assert.equal(isValidRetryLength(5), true);
assert.equal(isValidRetryLength(3592), true);
assert.equal(isValidRetryLength(17), false);
assert.equal(isValidRetryLength(125), false);

assert.equal(assertResolvedDecision({ resolved: true }).resolved, true);
assert.equal(assertResolvedDecision({ resolved_success: true }).resolved_success, true);
assert.throws(() => assertResolvedDecision({ resolved: false }), /尚未成功解析/);
assert.throws(() => assertResolvedDecision({ status: "ok" }), /resolved=true/);

const adapterSource = await readFile(
  new URL("../../web/js/h3_review_workspace_svelte.js", import.meta.url),
  "utf8",
);
assert.match(adapterSource, /response\.json\(\)/);
assert.match(adapterSource, /assertResolvedDecision\(body\)/);
assert.match(adapterSource, /new AbortController\(\)/);
assert.match(adapterSource, /removeAttribute\("src"\)/);
assert.match(adapterSource, /_eagleH3ResolvedToken/);

const routingContract = adapterSource.match(
  /\/\* ROUTING_CONTRACT_START \*\/[\s\S]*?\/\* ROUTING_CONTRACT_END \*\//,
)?.[0]
  .replace(/\/\* ROUTING_CONTRACT_(?:START|END) \*\//g, "")
  .replace(/export\s+/g, "");
assert.ok(routingContract, "review adapter routing contract must remain extractable");
const routing = new Function(
  `${routingContract}; return { terminalDisplayNodeId, payloadMatches, reviewRecoveryUrl };`,
)();
assert.equal(routing.terminalDisplayNodeId("29.0.0.86"), "86");
assert.equal(routing.payloadMatches({ id: 86 }, { node_id: "29.0.0.86" }), true);
assert.equal(routing.payloadMatches({ id: 28 }, { node_id: "29.0.0.86" }), false);
assert.equal(routing.payloadMatches({ id: 86 }, { node_id: "29:0:0:86" }), true);
assert.equal(routing.payloadMatches({ id: 86 }, { node_id: "29/0/0/86" }), true);
assert.equal(routing.payloadMatches({ id: 186 }, { node_id: "29.0.0.86" }), false);
assert.equal(
  routing.reviewRecoveryUrl("run A", 86),
  "/eagle_h3_pipeline/review/pending?run=run+A&node=86",
);
assert.match(adapterSource, /properties\.h3_review_run/);
assert.match(adapterSource, /_eagleH3RecoveryAbortController/);
assert.match(adapterSource, /String\(payload\?\.run_name \|\| ""\)\.trim\(\) !== runName/);

const componentSource = await readFile(
  new URL("../src/nodes/H3ReviewWorkspace.svelte", import.meta.url),
  "utf8",
);
assert.equal(componentSource.includes(":global(*)"), false);
assert.match(componentSource, /下次等待自动通过（秒）/);
assert.match(componentSource, /仅对下次等待生效/);
assert.match(componentSource, /timeoutMinutes: Number\(event.currentTarget.value\) \/ 60/);

import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/js/review_gate.js', import.meta.url), 'utf8');
const calls = [];
const context = {
  app: { registerExtension() {} },
  createReviewLoopController: () => ({}),
  api: { fetchApi(path, options) { calls.push({ path, ...JSON.parse(options.body) }); return new Promise(() => {}); } },
  setTimeout, clearTimeout, AbortController, console,
};
vm.runInNewContext(source.replace(/^import .*;\r?\n/gm, '') +
  '\nglobalThis.live = { scheduleColorPreview, cancelColorPreview, normalizedColorMethod };', context);
for (const method of ['Lab 颜色匹配', 'RGB 颜色匹配', '直方图匹配', '保亮度纠偏', '参考色彩匹配']) {
  assert.equal(context.live.normalizedColorMethod(method), method, `keep selected method ${method}`);
}
assert.equal(context.live.normalizedColorMethod(''), 'Lab 颜色匹配', 'new default is actual Lab matching');
const element = () => ({ disabled: false, textContent: '' });
const view = {
  state: 'pending', candidate: { id: 'stable-id', nodeId: '5:7', images: [{ filename: 'old.png' }] },
  approve: element(), copy: element(), send: element(), status: element(),
};
const node = {
  id: 7, graph: {}, _eagleReviewView: view, _eagleReviewToken: 'old-token',
  inputs: [{ name: '对比图像' }], getInputLink: () => ({}),
  widgets: [{ name: '颜色校准强度', value: 0.2 }, { name: '颜色校准方式', value: '保亮度纠偏' }],
};
context.live.scheduleColorPreview(node);
assert.equal(view.approve.disabled, true, 'lock approval before debounce');
assert.equal(node._eagleReviewToken, '', 'do not reuse old approval after an edit');
node.widgets[0].value = 0.8;
context.live.scheduleColorPreview(node);
await new Promise(resolve => setTimeout(resolve, 180));
assert.equal(calls.length, 1, 'coalesce intermediate slider values');
assert.equal(calls[0].strength, 0.8);
assert.equal(calls[0].candidate_id, 'stable-id');
assert.equal(calls[0].node_id, '5:7', 'use exact backend execution ID for subgraph nodes');
assert.equal(calls[0].method, '保亮度纠偏');
context.live.cancelColorPreview(view);
view.showPrevious = true;
view.previousCandidate = { images: [] };
context.live.scheduleColorPreview(node);
await new Promise(resolve => setTimeout(resolve, 180));
assert.equal(calls.length, 1, 'history is read only');
view.showPrevious = false;
node.getInputLink = () => null;
context.live.scheduleColorPreview(node);
await new Promise(resolve => setTimeout(resolve, 180));
assert.equal(calls.length, 1, 'no request without reference');
node.getInputLink = () => ({});
for (const state of ['completed', 'bypass', 'approved']) {
  view.state = state;
  node._eagleReviewToken = 'consumed-token';
  const before = calls.length;
  context.live.scheduleColorPreview(node, {editor: {enabled:true, exposure:1}});
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(calls.length, before + 1, `${state} retained images remain editable without rerunning upstream`);
  assert.equal(view.state, 'pending', 'an explicit edit returns the result to manual confirmation');
  assert.equal(node._eagleReviewToken, '', 'previously consumed tokens cannot approve a new edit');
  context.live.cancelColorPreview(view);
}
console.log('live correction debounce, approval locking, history and reference gating passed');

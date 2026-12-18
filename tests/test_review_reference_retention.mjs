import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the real publication handler, stubbing drawing/network calls only.
// Native model-edit results carry the backend's cached reference image; they
// must not imply that a changed workflow wire has been read by the backend.
const source = fs.readFileSync(new URL('../web/js/review_gate.js', import.meta.url), 'utf8');

function publish({ referenceChanged = true, candidateId = 'retained-image',
                   widgetStrength = 1, resultStrength = 0 } = {}) {
  const context = {
    app: { registerExtension() {} },
    createReviewLoopController: () => ({}),
    setTimeout, clearTimeout, AbortController, console,
  };
  vm.runInNewContext(source.replace(/^import .*;\r?\n/gm, '') + `
    cancelColorPreview = () => {};
    pauseReviewAutoQueue = () => {};
    rememberCandidate = () => {};
    drawPreview = () => {};
    syncColorControl = () => {};
    syncImageOutput = () => {};
    globalThis.scheduled = [];
    scheduleColorPreview = node => scheduled.push(node._eagleReviewView.candidate.id);
    globalThis.publishResult = showReview;
  `, context);
  const view = {
    state: 'pending',
    candidate: { id: 'retained-image', imageIndex: 0, referenceChanged, referenceImages: [] },
    historyMore: {}, status: {}, root: { classList: { toggle() {} } },
  };
  const node = {
    id: 7, _eagleReviewView: view,
    widgets: [
      { name: '颜色校准强度', value: widgetStrength },
      { name: '颜色校准方式', value: 'Lab 颜色匹配' },
    ],
  };
  context.publishResult(node, {
    state: 'pending', candidate_id: candidateId, node_id: '7', revision: 2,
    edit_applied: true, editor_adjustable: true, token: 'new-native-token',
    strength: resultStrength, method: 'Lab 颜色匹配',
    images: [{ filename: 'new-model-result.png' }],
    original_images: [{ filename: 'stable-original.png' }],
    reference_images: [{ filename: 'cached-old-reference.png' }],
  });
  return { view, node, scheduled: context.scheduled };
}

test('same-candidate native result preserves the reference-change barrier', () => {
  const { view } = publish();
  assert.equal(view.candidate.referenceChanged, true,
    'applying model upscale did not read the newly wired reference');
  assert.equal(view.candidate.referenceImages.length, 0,
    'cached old reference must not reappear as the newly wired reference');
  assert.equal(view.candidate.originalImages[0].filename, 'stable-original.png');
});

test('native publication cannot automatically match the stale cached reference', () => {
  const { scheduled, node } = publish({ widgetStrength: 1, resultStrength: 0 });
  assert.equal(scheduled.length, 0,
    'the old strength widget must not trigger a new match after a reference-wire change');
  assert.equal(node._eagleReviewToken, 'new-native-token', 'manual grading is still confirmable');
});

test('unchanged reference remains available in the same candidate', () => {
  const { view, scheduled } = publish({ referenceChanged: false, widgetStrength: 1, resultStrength: 1 });
  assert.equal(view.candidate.referenceImages[0].filename, 'cached-old-reference.png');
  assert.equal(scheduled.length, 0);
});

test('a genuinely new generation does not inherit the old reference-change barrier', () => {
  const { view, scheduled } = publish({ candidateId: 'new-generation', widgetStrength: 0, resultStrength: 0 });
  assert.notEqual(view.candidate.referenceChanged, true);
  assert.equal(view.candidate.referenceImages[0].filename, 'cached-old-reference.png');
  assert.equal(scheduled.length, 0);
});

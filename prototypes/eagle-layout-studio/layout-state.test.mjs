import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySize, createHistory, createState, drawBox, editBox, fitBox, keepsAspectRatio, makeBackground,
  makeRegion, moveGroup, normalizeRotation, placeImage, rotatedBounds, transformBox,
} from './layout-state.js';

const asset = { assetId: 'sample', name: '参考图', naturalWidth: 1600, naturalHeight: 900 };
const geometry = (row) => ({ x: row.x, y: row.y, width: row.width, height: row.height });
const photo = () => {
  const state = createState();
  const row = makeBackground(state, asset);
  state.backgrounds.push(row);
  return { state, row };
};

test('rotation uses an enclosing, pixel-aligned box clipped to the canvas', () => {
  assert.equal(normalizeRotation(540), -180);
  assert.equal(normalizeRotation(-361.25), -1.2);
  assert.deepEqual(rotatedBounds({ x: 100, y: 100, width: 80, height: 40, rotation: 90 }, 400, 400), {
    x: 120, y: 80, width: 40, height: 80,
  });
  assert.deepEqual(rotatedBounds({ x: 0, y: 0, width: 100, height: 60, rotation: 135 }, 200, 200), {
    x: 0, y: 0, width: 107, height: 87,
  });
});

test('rotated edge dragging follows the local axis and holds the opposite edge', () => {
  const row = { x: 100, y: 100, width: 80, height: 40, rotation: 90 };
  assert.deepEqual(transformBox(row, 'e', 0, 20, 400, 400), { x: 90, y: 110, width: 100, height: 40 });
  assert.deepEqual(transformBox({ ...row, locks: { x: true } }, 'e', 0, 20, 400, 400),
    { x: 100, y: 110, width: 100, height: 40 });
});

test('new documents start at the Eagle workspace default size', () => {
  const state = createState();
  assert.deepEqual([state.width, state.height, state.size.length], [1536, 1536, 1536]);
  assert.equal(applySize(state), false);
});

test('manual and image canvas sources use their respective rounding rules', () => {
  const { state, row } = photo();
  Object.assign(state.size, { manualWidth: 1031, manualHeight: 782, multiple: 16 });
  assert.equal(applySize(state), true);
  assert.deepEqual([state.width, state.height], [1024, 784]);
  Object.assign(state.size, { mode: 'background', backgroundId: row.id });
  assert.equal(applySize(state), true);
  assert.deepEqual([state.width, state.height], [1600, 896]);
  state.original = { ...row };
  state.size.mode = 'original';
  assert.equal(applySize(state), true);
  assert.deepEqual([state.width, state.height], [1600, 900]);
  state.original = null;
  applySize(state);
  assert.equal(state.size.mode, 'manual');
  assert.deepEqual([state.width, state.height], [1600, 900]);
});

test('image canvas sources can scale about their long edge and clear the target', () => {
  const { state, row } = photo();
  state.original = { ...row, naturalWidth: 900, naturalHeight: 1600 };
  Object.assign(state.size, { mode: 'original', multiple: 16, imageLongEdge: 1001 });
  assert.equal(applySize(state), true);
  assert.deepEqual([state.width, state.height], [560, 1008]);
  Object.assign(state.size, { mode: 'background', backgroundId: row.id });
  assert.equal(applySize(state), true);
  assert.deepEqual([state.width, state.height], [1008, 560]);
  Object.assign(state.size, { mode: 'original', multiple: 1 });
  applySize(state);
  assert.deepEqual([state.width, state.height], [563, 1001]);
  state.size.imageLongEdge = null;
  state.size.multiple = 16;
  applySize(state);
  assert.deepEqual([state.width, state.height], [900, 1600]);
});

test('oversized originals enter image-based sizing and can be scaled further', () => {
  const state = createState();
  state.original = makeBackground(state, { assetId: 'oversized', naturalWidth: 10000, naturalHeight: 20000 });
  state.size.mode = 'original';
  applySize(state);
  assert.deepEqual([state.width, state.height], [8192, 16384]);
  state.size.imageLongEdge = 1024;
  applySize(state);
  assert.deepEqual([state.width, state.height], [512, 1024]);
});

test('editing the long edge keeps custom reference placement despite pixel rounding', () => {
  const { state, row } = photo();
  Object.assign(state.size, { mode: 'background', backgroundId: row.id, multiple: 16 });
  applySize(state);
  const extra = makeBackground(state, asset, { x: -80, y: 160, width: 480, height: 270 });
  state.backgrounds.push(extra);
  state.size.imageLongEdge = 1001;
  applySize(state, { preserveImagePlacement: true });
  const placed = state.backgrounds.find(item => item.id === extra.id);
  assert.deepEqual([placed.x, placed.y, placed.width, placed.height], [-50, 100, 302, 170]);
});

test('resize rules support edge length, image ratios and pixel area', () => {
  const { state, row } = photo();
  Object.assign(state.size, { mode: 'rules', ratio: `background:${row.id}`, basis: 'long', length: 1024 });
  applySize(state);
  assert.deepEqual([state.width, state.height], [1024, 576]);
  Object.assign(state.size, { ratio: '1:2', basis: 'short', length: 512 });
  applySize(state);
  assert.deepEqual([state.width, state.height], [512, 1024]);
  Object.assign(state.size, { ratio: '2:1', basis: 'width', length: 1024 });
  applySize(state);
  assert.deepEqual([state.width, state.height], [1024, 512]);
  Object.assign(state.size, { ratio: '2:1', basis: 'height', length: 512 });
  applySize(state);
  assert.deepEqual([state.width, state.height], [1024, 512]);
  Object.assign(state.size, { ratio: '2:1', basis: 'pixels', length: 500, multiple: 1 });
  applySize(state);
  assert.deepEqual([state.width, state.height], [1000, 500]);
  state.size.basis = 'none';
  applySize(state);
  assert.deepEqual([state.width, state.height], [1600, 900]);
});

test('contain, cover, stretch and lock fit an image from its natural ratio', () => {
  assert.deepEqual(placeImage(asset, 1000, 1000, 'stretch'), { x: 0, y: 0, width: 1000, height: 1000 });
  assert.deepEqual(placeImage(asset, 1000, 1000, 'contain'), { x: 0, y: 219, width: 1000, height: 563 });
  assert.deepEqual(placeImage(asset, 1000, 1000, 'lock'), placeImage(asset, 1000, 1000, 'contain'));
  assert.deepEqual(placeImage(asset, 1000, 1000, 'cover'), { x: -389, y: 0, width: 1778, height: 1000 });
});

test('references opt into visibly overflowing the canvas without changing legacy cover placement', () => {
  const state = createState();
  Object.assign(state, { width: 1000, height: 1000 });
  const clipped = makeBackground(state, asset, { fit: 'cover' });
  const overflow = makeBackground(state, asset, { fit: 'cover', allowOverflow: true });

  assert.equal(clipped.allowOverflow, false);
  assert.equal(overflow.allowOverflow, true);
  assert.deepEqual(geometry(clipped), { x: -389, y: 0, width: 1778, height: 1000 });
  assert.deepEqual(geometry(overflow), { x: -389, y: 0, width: 1778, height: 1000 });
});

test('new rows get unique IDs and names and editor boxes stay inside the canvas', () => {
  const { state, row } = photo();
  const first = makeRegion(state, 'object', { x: -4, y: 2, width: 15, height: 10 });
  const second = makeRegion(state, 'text', { x: 3, y: 3, width: 2, height: 2 });
  assert.notEqual(first.id, second.id);
  assert.notEqual(row.id, first.id);
  assert.equal(second.type, 'text');
  assert.equal(first.x, 0);
  assert.deepEqual(fitBox({ x: 99, y: 40, width: 31, height: 0 }, 100, 50), { x: 99, y: 40, width: 1, height: 1 });
  assert.deepEqual(drawBox({ x: 47, y: 40 }, { x: 12, y: 17 }, 64, 64, true), { x: 16, y: 16, width: 32, height: 32 });
});

test('field and pointer transforms honor individual locks and image aspect', () => {
  const box = { x: 20, y: 10, width: 40, height: 20 };
  assert.deepEqual(transformBox({ ...box, locks: { width: true } }, 'w', -8, 0, 100, 50),
    { x: 12, y: 10, width: 40, height: 20 });
  assert.deepEqual(transformBox(box, 'nw', -32, -32, 100, 50),
    { x: 0, y: 0, width: 60, height: 30 });
  assert.deepEqual(editBox({ ...box, locked: true }, { x: 35, width: 5 }, 100, 50), box);
  assert.deepEqual(editBox({ ...box, locks: { x: true } }, { x: 35, width: 999 }, 100, 50),
    { x: 20, y: 10, width: 80, height: 20 });
  const image = { ...asset, ...box, fit: 'lock' };
  assert.deepEqual(editBox(image, { width: 160 }, 100, 50), { x: 20, y: 10, width: 160, height: 90 });
  assert.deepEqual(transformBox({ ...image, ...{ width: 80, height: 45 } }, 'e', 80, 0, 100, 50),
    { x: 20, y: -12, width: 160, height: 90 });
});

test('explicit aspect locks use the current dimensions and preserve legacy reference behavior', () => {
  const box = { x: 20, y: 10, width: 40, height: 40 };
  const image = { ...asset, ...box };
  assert.equal(keepsAspectRatio(box, 'lock'), false);
  assert.equal(keepsAspectRatio(image, 'lock'), true);
  assert.equal(keepsAspectRatio({ ...image, fit: 'stretch' }, 'lock'), false);
  assert.deepEqual(editBox(image, { width: 80 }, 100, 100, keepsAspectRatio(image, 'lock')), {
    x: 20, y: 10, width: 80, height: 45,
  });

  const enabled = { ...image, fit: 'stretch', keepAspectRatio: true };
  assert.equal(keepsAspectRatio(enabled, 'stretch'), true);
  assert.deepEqual(editBox(enabled, { width: 80 }, 100, 100, keepsAspectRatio(enabled, 'stretch')), {
    x: 20, y: 10, width: 80, height: 80,
  });
  assert.deepEqual(transformBox(enabled, 'e', 40, 0, 100, 100, false, keepsAspectRatio(enabled, 'stretch')), {
    x: 20, y: -10, width: 80, height: 80,
  });
  assert.deepEqual(editBox(enabled, { width: 80, height: 40 }, 100, 100, false), {
    x: 20, y: 10, width: 80, height: 40,
  });

  const disabled = { ...image, fit: 'lock', keepAspectRatio: false };
  assert.equal(keepsAspectRatio(disabled, 'lock'), false);
  assert.deepEqual(editBox(disabled, { width: 80 }, 100, 100, keepsAspectRatio(disabled, 'lock')), {
    x: 20, y: 10, width: 80, height: 40,
  });
});

test('aspect-locked regions fit the available dimensions and resize in their rotated axes', () => {
  const box = { x: 70, y: 30, width: 20, height: 10, keepAspectRatio: true };
  assert.deepEqual(editBox(box, { width: 100 }, 100, 100, keepsAspectRatio(box, 'lock')), {
    x: 70, y: 30, width: 30, height: 15,
  });
  const rotated = { x: 100, y: 100, width: 80, height: 40, rotation: 90, keepAspectRatio: true };
  assert.deepEqual(transformBox(rotated, 'e', 0, 20, 400, 400, false, keepsAspectRatio(rotated, 'lock')), {
    x: 90, y: 105, width: 100, height: 50,
  });
});

test('group movement clamps a common displacement and retains locked coordinates', () => {
  const rows = [
    { id: 'first', x: 5, y: 15, width: 15, height: 5 },
    { id: 'second', x: 65, y: 10, width: 20, height: 15, locks: { y: true } },
  ];
  assert.deepEqual(moveGroup(rows, 60, 5, 100, 50), [
    { ...rows[0], x: 20, y: 20 },
    { ...rows[1], x: 80 },
  ]);
});

test('snapping does not alter untouched coordinates or resize handles', () => {
  const row = { x: 5, y: 7, width: 15, height: 23 };
  assert.deepEqual(moveGroup([row], 10, 0, 100, 100, true)[0], { ...row, x: 16 });
  assert.deepEqual(transformBox(row, 'ne', 10, 0, 100, 100, true), { ...row, width: 27 });
  assert.deepEqual(transformBox(row, 'ne', 0, 0, 100, 100, true), row);
});

test('an aspect-locked image can move on the axis of a locked size', () => {
  const row = { ...asset, x: 20, y: 10, width: 80, height: 45, fit: 'lock', locks: { width: true } };
  assert.deepEqual(transformBox(row, 'ne', 8, -2, 100, 100), { x: 28, y: 10, width: 80, height: 45 });
});

test('canvas resize scales box edges, retains locks and fails atomically for impossible locks', () => {
  const state = createState();
  Object.assign(state, { width: 100, height: 100 });
  Object.assign(state.size, { manualWidth: 200, manualHeight: 150, multiple: 1 });
  state.regions.push(makeRegion(state, 'object', { x: 15, y: 20, width: 30, height: 40 }, { locks: { x: true } }));
  applySize(state);
  assert.deepEqual(geometry(state.regions[0]), { x: 15, y: 30, width: 60, height: 60 });
  state.regions[0].locked = true;
  state.size.manualWidth = 16;
  const previous = structuredClone(state);
  assert.throws(() => applySize(state), /锁/);
  assert.deepEqual(state, previous);
});

test('history is bounded, isolated, redoable, and branches after new edits', () => {
  const history = createHistory(2);
  const entry = { value: 1 };
  history.push(entry);
  entry.value = 9;
  assert.deepEqual(history.undo({ value: 2 }), { value: 1 });
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, true);
  assert.deepEqual(history.redo({ value: 1 }), { value: 2 });
  history.push({ value: 2 });
  history.push({ value: 3 });
  assert.deepEqual(history.undo({ value: 4 }), { value: 3 });
  history.push({ value: 3 });
  assert.equal(history.canRedo, false);
  assert.deepEqual(history.undo({ value: 5 }), { value: 3 });
  assert.deepEqual(history.undo({ value: 3 }), { value: 2 });
  assert.equal(history.undo({ value: 2 }), null);
});

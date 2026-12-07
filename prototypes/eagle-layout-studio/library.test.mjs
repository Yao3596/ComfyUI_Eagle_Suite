import assert from 'node:assert/strict';
import test from 'node:test';

import { openStorage, encodeProjectBundle, decodeProjectBundle } from './storage.js';
import { parseTagImport, mergeTagLibrary, parseTagBackup, formatTagBackup } from './library.js';
import { createState, makeBackground, makeRegion } from './layout-state.js';

test('memory storage snapshots each state and round-trips a portable image asset', async () => {
  const storage = await openStorage(null);
  const state = createState();
  state.summary = 'Original';
  state.backgrounds.push(makeBackground(state, { assetId: 'bg', name: 'test', naturalWidth: 1024, naturalHeight: 1024 }));
  const source = new Blob([new Uint8Array([0, 1, 254, 255])], { type: 'image/png' });
  await storage.putAsset('bg', source);
  await storage.saveProject(state);
  const saved = await storage.loadProject();
  saved.summary = 'Changed';
  assert.equal((await storage.loadProject()).summary, 'Original');

  const data = await encodeProjectBundle(state, storage);
  const restored = decodeProjectBundle(JSON.parse(JSON.stringify(data)));
  assert.deepEqual(restored.state, state);
  assert.deepEqual(new Uint8Array(await restored.assets.get('bg').arrayBuffer()), new Uint8Array([0, 1, 254, 255]));
  assert.equal(restored.assets.get('bg').type, 'image/png');
  data.assets = [];
  assert.throws(() => decodeProjectBundle(data), /bg/);
});

test('project import rejects corrupt geometry and duplicate selection identities before applying', async () => {
  const storage = await openStorage(null);
  const state = createState();
  const row = makeRegion(state, 'object', { x: 0, y: 0, width: 64, height: 64 });
  state.regions.push(row, { ...row });
  const duplicated = await encodeProjectBundle(state, storage);
  assert.throws(() => decodeProjectBundle(duplicated), /图层数据/);

  state.regions = [{ ...row, width: 0 }];
  const malformed = await encodeProjectBundle(state, storage);
  assert.throws(() => decodeProjectBundle(malformed), /图层数据/);
});

test('Danbooru CSV import resolves categories and aliases and merges existing favorites', () => {
  const imported = parseTagImport('tag,category,count,aliases\nforest,0,457,"woods, woodland"\nForest,0,12,\nwalking,0,27,\n', 'tags.csv');
  assert.equal(imported.tags.length, 2);
  assert.deepEqual(imported.tags[0].aliases, ['woods', 'woodland']);
  assert.equal(imported.tags[0].category, '通用');
  assert.equal(imported.tags[0].count, 457);

  const existing = { tags: [{ ...imported.tags[0], category: '自然/树林', favorite: true }], categories: ['自然/树林'] };
  const combined = mergeTagLibrary(existing, imported);
  assert.equal(combined.tags.length, 2);
  assert.equal(combined.tags[0].favorite, true);
  assert.equal(combined.tags[0].category, '自然/树林');
  assert.deepEqual(parseTagBackup(JSON.parse(JSON.stringify(formatTagBackup(combined)))), combined);
});

test('plain text and JSON tag imports preserve actual prompt text and custom categorization', () => {
  assert.deepEqual(parseTagImport('雪山\n雪山\n日出\n', 'tags.txt').tags.map(tag => tag.token), ['雪山', '日出']);
  const [tag] = parseTagImport('{"tags":[{"token":"雪山","name":"雪线","category":"自然/山地","aliases":["alpine"]}]}', 'tags.json').tags;
  assert.equal(tag.name, '雪线');
  assert.equal(tag.category, '自然/山地');
  assert.equal(tag.favorite, false);
});

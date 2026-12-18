import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

const url = new URL('../web/js/danbooru_exclusions.js', import.meta.url);
const module = existsSync(url) ? await import(url.href) : null;
test('exclusion input factory exists independently of the main application', () => {
  assert.equal(typeof module?.createExclusionInput, 'function');
});

function all(node) {
  if (!node || typeof node !== 'object') return [];
  return [node, ...(Array.isArray(node.children) ? node.children.flatMap(all) : [])];
}
const event = (value, extra = {}) => ({target: {value}, preventDefault() {}, stopPropagation() {}, ...extra});
async function settle() { for (let i = 0; i < 8; i++) await Promise.resolve(); }
function fixture(t, initial = '') {
  const original = {fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout};
  const timers = new Map(), requests = [], writes = [], watchers = [], unmounts = [];
  let next = 0;
  globalThis.setTimeout = (callback, delay) => { const id = ++next; timers.set(id, {callback, delay}); return id; };
  globalThis.clearTimeout = id => timers.delete(id);
  globalThis.fetch = (url, options = {}) => new Promise((resolve, reject) => requests.push({url, options, resolve, reject}));
  const props = {modelValue: initial, onChange: value => writes.push(value)};
  const component = module.createExclusionInput({
    h: (type, props, children) => ({type, props: props || {}, children: Array.isArray(children) ? children : [children]}),
    ref: value => ({value}),
    watch: (source, callback) => watchers.push({source, callback}),
    onBeforeUnmount: callback => unmounts.push(callback),
  });
  const render = component.setup(props);
  t.after(() => { unmounts.forEach(callback => callback()); Object.assign(globalThis, original); });
  return {
    render, props, writes, requests, timers, watchers, unmounts,
    nodes: () => all(render()),
    input: () => all(render()).find(node => node.props['data-exclusion-query'] !== undefined),
    suggestions: () => all(render()).filter(node => node.props['data-exclusion-suggestion'] !== undefined),
    chips: () => all(render()).filter(node => node.props['data-exclusion-chip'] !== undefined),
    async tick() { const pending = [...timers.values()]; timers.clear(); pending.forEach(timer => timer.callback()); await settle(); },
    async reply(index, payload, status = 200) { requests[index].resolve({ok: status < 400, status, json: async () => payload}); await settle(); },
  };
}

if (module) {
  test('literal tags escape fnmatch controls while manually entered globs stay available', () => {
    assert.equal(module.literalExclusionPattern('???'), '[?][?][?]');
    assert.equal(module.literalExclusionPattern('[x]*'), '[[]x[]][*]');
    assert.deepEqual(module.splitExclusionPatterns('holding_*, knife\ncoat，weapon'), ['holding_*', 'knife', 'coat', 'weapon']);
  });

  test('initial legacy exclusions remain intact and Chinese input only queries after debounce', async t => {
    const f = fixture(t, 'holding_*, knife');
    assert.equal(f.chips().length, 2);
    assert.equal(f.requests.length, 0);
    f.input().props.onInput(event('黑发'));
    assert.equal([...f.timers.values()][0].delay, 200);
    assert.equal(f.requests.length, 0);
    await f.tick();
    assert.match(f.requests[0].url, /exclusion_suggestions\?/);
    assert.equal(new URL(f.requests[0].url, 'http://local').searchParams.get('q'), '黑发');
    assert.deepEqual(f.writes, []);
    await f.reply(0, {success: true, items: [{tag: 'black_hair', translation: '黑发', matched_by: 'translation'}]});
    assert.equal(f.suggestions().length, 1);
    f.suggestions()[0].props.onClick(event());
    assert.deepEqual(f.writes, ['holding_*, knife, black_hair']);
  });

  test('IME composition does not request or save partial Chinese text', async t => {
    const f = fixture(t);
    f.input().props.onCompositionstart(event(''));
    f.input().props.onInput(event('chang'));
    f.input().props.onKeydown(event('chang', {key: 'Enter', isComposing: true}));
    await f.tick();
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.writes, []);
    f.input().props.onCompositionend(event('长发'));
    await f.tick();
    assert.equal(f.requests.length, 1);
    f.input().props.onKeydown(event('长发', {key: 'Enter'}));
    assert.deepEqual(f.writes, []);
  });

  test('late aborted results cannot replace the newer query', async t => {
    const f = fixture(t);
    f.input().props.onInput(event('black'));
    await f.tick();
    f.input().props.onInput(event('long'));
    assert.equal(f.requests[0].options.signal.aborted, true);
    await f.tick();
    await f.reply(1, {items: [{tag: 'long_hair', translation: '长发', matched_by: 'prefix'}]});
    await f.reply(0, {items: [{tag: 'black_hair', translation: '黑发', matched_by: 'prefix'}]});
    assert.deepEqual(f.suggestions().map(node => node.props['data-tag']), ['long_hair']);
    assert.deepEqual(f.writes, []);
  });

  test('keyboard requires an explicit option and Up starts from the last suggestion', async t => {
    const f = fixture(t);
    f.input().props.onInput(event('头发'));
    await f.tick();
    await f.reply(0, {items: [{tag: 'black_hair', translation: '黑发'}, {tag: 'long_hair', translation: '长发'}]});
    f.input().props.onKeydown(event('头发', {key: 'Enter'}));
    assert.deepEqual(f.writes, []);
    f.input().props.onKeydown(event('头发', {key: 'ArrowUp'}));
    f.input().props.onKeydown(event('头发', {key: 'Enter'}));
    assert.deepEqual(f.writes, ['long_hair']);
    f.watchers[0].callback('coat, knife');
    assert.equal(f.chips().length, 2);
    assert.deepEqual(f.writes, ['long_hair']);
  });

  test('selection escapes special canonical tags and removing chips preserves other patterns', async t => {
    const f = fixture(t, 'holding_*, knife');
    f.input().props.onInput(event('疑问'));
    await f.tick();
    await f.reply(0, {items: [{tag: '???', translation: '疑问', matched_by: 'translation'}]});
    f.suggestions()[0].props.onClick(event());
    assert.equal(f.writes.at(-1), 'holding_*, knife, [?][?][?]');
    const remove = f.nodes().find(node => node.props['aria-label'] === '移除排除项 knife');
    remove.props.onClick(event());
    assert.equal(f.writes.at(-1), 'holding_*, [?][?][?]');
    f.input().props.onInput(event('weapon_*'));
    f.input().props.onKeydown(event('weapon_*', {key: 'Enter'}));
    assert.equal(f.writes.at(-1), 'holding_*, [?][?][?], weapon_*');
  });

  test('missing DB, old service and malformed envelopes show status without clearing existing values', async t => {
    const f = fixture(t, 'knife');
    for (const [payload, status] of [[{error: 'database_unavailable', items: []}, 200], [{}, 404], [{items: {}}, 200]]) {
      f.input().props.onInput(event('黑发'));
      await f.tick();
      await f.reply(f.requests.length - 1, payload, status);
      assert.ok(f.nodes().some(node => node.props.role === 'status'));
      assert.deepEqual(f.writes, []);
      assert.equal(f.chips().length, 1);
    }
  });

  test('unmount clears timers and aborts requests without committing late results', async t => {
    const f = fixture(t, 'coat');
    f.input().props.onInput(event('black'));
    await f.tick();
    f.input().props.onInput(event('long'));
    f.unmounts.forEach(callback => callback());
    assert.equal(f.timers.size, 0);
    assert.equal(f.requests[0].options.signal.aborted, true);
    await f.reply(0, {items: [{tag: 'black_hair'}]});
    assert.equal(f.suggestions().length, 0);
    assert.deepEqual(f.writes, []);
  });
}

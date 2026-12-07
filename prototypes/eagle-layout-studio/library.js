import { decodeProjectBundle, encodeProjectBundle, newLocalId } from './storage.js';

const PRESET_KEY = 'layout-presets';
const TAG_KEY = 'tag-library';
const TAG_SCHEMA = 'eagle-layout-tag-library';
const PAGE_SIZE = 60;
const CATEGORY_NAMES = { 0: '通用', 1: '画师', 3: '作品', 4: '角色', 5: '元数据' };

const normalizedText = value => typeof value === 'string' ? value.trim() : '';
const categoryName = value => Object.hasOwn(CATEGORY_NAMES, value)
  ? CATEGORY_NAMES[value]
  : normalizedText(String(value ?? '')).split('/').map(part => part.trim()).filter(Boolean).join('/') || '未分类';

function normalizeTag(input) {
  if (typeof input === 'string') input = { token: input };
  const token = normalizedText(input?.token ?? input?.tag ?? input?.prompt ?? input?.name);
  if (!token) return null;
  const aliasValue = input.aliases ?? input.alias ?? [];
  const aliases = Array.isArray(aliasValue) ? aliasValue : String(aliasValue).split(/[,;|]/u);
  const count = Number(input.count);
  return {
    id: token.toLocaleLowerCase(),
    token,
    name: normalizedText(input.displayName ?? input.name) || token,
    category: categoryName(input.category ?? input.type),
    aliases: [...new Set(aliases.map(normalizedText).filter(Boolean))],
    favorite: input.favorite === true,
    count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0,
  };
}

function normalizeLibrary(input) {
  const tags = (Array.isArray(input?.tags) ? input.tags : []).map(normalizeTag).filter(Boolean);
  const categories = (Array.isArray(input?.categories) ? input.categories : []).filter(value => typeof value === 'string');
  return mergeTagLibrary({ tags: [], categories: [] }, { tags, categories });
}

export function mergeTagLibrary(existing, incoming) {
  const tags = new Map(existing.tags.map(tag => [tag.id, tag]));
  for (const tag of incoming.tags) {
    const current = tags.get(tag.id);
    if (!current) tags.set(tag.id, tag);
    else tags.set(tag.id, {
      ...current,
      aliases: [...new Set([...current.aliases, ...tag.aliases])],
      favorite: current.favorite || tag.favorite,
      count: Math.max(current.count, tag.count),
    });
  }
  return {
    tags: [...tags.values()],
    categories: [...new Set([...existing.categories, ...incoming.categories].map(categoryName))],
  };
}

function delimitedRows(source, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let offset = 0; offset < source.length; offset += 1) {
    const value = source[offset];
    if (quoted) {
      if (value !== '"') field += value;
      else if (source[offset + 1] === '"') {
        field += '"';
        offset += 1;
      } else quoted = false;
    } else if (value === '"' && !field) quoted = true;
    else if (value === delimiter) {
      row.push(field);
      field = '';
    } else if (value === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (value !== '\r') field += value;
  }
  if (quoted) throw new Error('标签表中存在未闭合的引号。');
  if (row.length || field) rows.push([...row, field]);
  return rows;
}

export function parseTagImport(contents, filename = '') {
  const source = contents.replace(/^\uFEFF/u, '').trim();
  if (!source) throw new Error('标签文件为空。');
  let library;
  if (/^[{[]/u.test(source) || /\.json$/iu.test(filename)) {
    const data = JSON.parse(source);
    if (data?.schema === TAG_SCHEMA) return parseTagBackup(data);
    if (!Array.isArray(data) && !Array.isArray(data?.tags)) throw new Error('JSON 中缺少标签数组。');
    library = normalizeLibrary(Array.isArray(data) ? { tags: data } : data);
  } else if (/\.(csv|tsv)$/iu.test(filename) || /^(?:tag|token|name)[,\t]/iu.test(source)) {
    const delimiter = /\.tsv$/iu.test(filename) || /^[^\n]*\t/u.test(source) ? '\t' : ',';
    const rows = delimitedRows(source, delimiter);
    const first = rows[0].map(value => value.trim().toLocaleLowerCase());
    const tokenIndex = first.findIndex(value => ['tag', 'token', 'name'].includes(value));
    const keys = tokenIndex < 0 ? ['token', 'category', 'count', 'aliases'] : first;
    const records = tokenIndex < 0 ? rows : rows.slice(1);
    library = normalizeLibrary({ tags: records.map(row => Object.fromEntries(keys.map((key, index) => [key, row[index]]))) });
  } else {
    library = normalizeLibrary({ tags: source.split(/\r?\n/u) });
  }
  if (!library.tags.length) throw new Error('文件里没有有效标签。');
  return library;
}

export function formatTagBackup(library) {
  return { schema: TAG_SCHEMA, version: 1, ...structuredClone(library) };
}

export function parseTagBackup(backup) {
  if (backup?.schema !== TAG_SCHEMA || backup.version !== 1 || !Array.isArray(backup.tags) || !Array.isArray(backup.categories)) {
    throw new Error('文件不是支持的 Eagle 标签备份。');
  }
  const library = normalizeLibrary(backup);
  if (library.tags.length !== backup.tags.length) throw new Error('标签备份包含无效或重复的标签。');
  return library;
}

function downloadJson(data, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function button(label, handler, className = '') {
  const node = element('button', `button compact ${className}`.trim(), label);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

function dialogMarkup(className, markup) {
  const dialog = element('dialog', className);
  dialog.innerHTML = markup;
  dialog.querySelector('[data-library-close]').addEventListener('click', () => dialog.close());
  document.body.append(dialog);
  return dialog;
}

function createPresetPanel({ storage, getState, commit, notify, onError }) {
  let presets = [];
  const dialog = dialogMarkup('layout-library-dialog layout-preset-dialog', `
    <div class="dialog-header"><h2 id="layout-preset-title">布局预设</h2><button type="button" class="button compact" data-library-close>关闭</button></div>
    <div class="dialog-body">
      <form class="layout-library-form" data-preset-form><label class="field"><span>预设名称</span><input name="name" maxlength="80" required placeholder="新建预设"></label>
        <button type="submit" class="button primary">保存当前布局</button>
      </form>
      <p class="layout-library-status" data-library-status role="status"></p>
      <div class="layout-preset-list" data-preset-list></div>
    </div>
  `);
  dialog.setAttribute('aria-labelledby', 'layout-preset-title');
  const list = dialog.querySelector('[data-preset-list]');
  const form = dialog.querySelector('[data-preset-form]');
  const input = form.elements.namedItem('name');
  async function write(next) {
    await storage.set(PRESET_KEY, next);
    presets = next;
    render();
  }
  function render() {
    list.replaceChildren();
    if (!presets.length) list.append(element('p', 'layout-library-empty', '还没有预设。'));
    for (const preset of presets) {
      const row = element('div', 'layout-preset-row');
      const title = element('div', 'layout-preset-label');
      title.append(element('strong', '', preset.name));
      title.append(element('small', 'muted', `${preset.state.width} × ${preset.state.height} · ${preset.state.regions.length} 个框`));
      const rename = button('重命名', () => {
        const newName = document.createElement('input');
        newName.value = preset.name;
        newName.maxLength = 80;
        newName.setAttribute('aria-label', '新的预设名称');
        const saveName = async () => {
          const name = newName.value.trim();
          if (!name || presets.some(item => item.id !== preset.id && item.name === name)) {
            onError(new Error('预设名称为空或已存在。'));
            return;
          }
          try { await write(presets.map(item => item.id === preset.id ? { ...item, name } : item)); }
          catch (error) { onError(error); }
        };
        newName.addEventListener('keydown', event => {
          if (event.key === 'Enter') { event.preventDefault(); void saveName(); }
        });
        title.replaceChildren(newName, button('保存', saveName), button('取消', render));
        newName.focus();
        newName.select();
      });
      const remove = button('删除', async () => {
        try { await write(presets.filter(item => item.id !== preset.id)); }
        catch (error) { onError(error); }
      }, 'layout-library-danger');
      const load = button('应用', async () => {
        load.disabled = true;
        const saved = await commit(structuredClone(preset.state));
        dialog.close();
        load.disabled = false;
        notify(saved === false ? '已应用预设 · 请下载工程保留修改' : `已应用预设「${preset.name}」。`);
      });
      row.append(title, rename, remove, load);
      list.append(row);
    }
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name || presets.some(item => item.name === name)) {
      onError(new Error('预设名称为空或已存在。'));
      return;
    }
    try {
      await write([{ id: newLocalId(), name, state: structuredClone(getState()) }, ...presets]);
      input.value = '';
      notify(`已保存预设「${name}」。`);
    } catch (error) { onError(error); }
  });
  return async () => {
    presets = await storage.get(PRESET_KEY) ?? [];
    dialog.querySelector('[data-library-status]').textContent = '';
    render();
    if (!dialog.open) dialog.showModal();
  };
}

function createPromptPanel({ storage, getState, getSelected, commit, preview, notify, onError }) {
  const dialog = dialogMarkup('layout-library-dialog layout-prompt-dialog', `
    <div class="dialog-header"><h2 id="layout-prompt-title">提示词库</h2><button type="button" class="button compact" data-library-close>关闭</button></div>
    <div class="dialog-body layout-prompt-body">
      <section class="layout-prompt-editor" aria-label="提示词编辑">
        <label class="field"><span>编辑对象</span><select data-prompt-target></select></label>
        <label class="field" data-prompt-field="prefix" hidden><span>前置提示词</span><textarea rows="3" data-prompt-value="prefix"></textarea></label>
        <label class="field" data-prompt-field="summary" hidden><span>整体描述</span><textarea rows="6" data-prompt-value="summary"></textarea></label>
        <label class="field" data-prompt-field="suffix" hidden><span>后置提示词</span><textarea rows="3" data-prompt-value="suffix"></textarea></label>
        <label class="field" data-prompt-field="caption" hidden><span>区域视觉描述</span><textarea rows="8" data-prompt-value="caption"></textarea></label>
        <label class="field" data-prompt-field="text" hidden><span>画面文字</span><textarea rows="3" data-prompt-value="text"></textarea></label>
        <p class="layout-library-note">点选右侧标签可插入光标位置。关闭窗口会取消本次提示词修改。</p>
      </section>
      <section class="layout-tag-browser" aria-label="本地标签">
        <div class="layout-library-toolbar">
          <button type="button" class="button compact" data-tag-import>导入标签</button>
          <input type="file" data-tag-file accept=".csv,.tsv,.txt,.json" hidden>
          <button type="button" class="button compact" data-tag-new>新增标签</button>
          <button type="button" class="button compact" data-tag-backup>备份</button>
          <button type="button" class="button compact" data-tag-restore>恢复</button>
          <input type="file" data-tag-restore-file accept=".json,application/json" hidden>
        </div>
        <div class="layout-tag-filters">
          <label class="field"><span>标签搜索</span><input type="search" data-tag-search placeholder="名称、提示词或别名"></label>
          <label class="field"><span>分类</span><select data-tag-category><option value="">全部分类</option></select></label>
          <label class="layout-tag-favorite-filter"><input type="checkbox" data-tag-favorites>收藏</label>
        </div>
        <form class="layout-tag-form" data-tag-form hidden>
          <label class="field"><span>提示词文字</span><input name="token" required maxlength="240"></label>
          <label class="field"><span>显示名称</span><input name="name" maxlength="100"></label>
          <label class="field"><span>分类路径</span><input name="category" list="layout-tag-category-options" maxlength="120" placeholder="自然/山地"><datalist id="layout-tag-category-options"></datalist></label>
          <label class="field"><span>别名</span><input name="aliases" placeholder="逗号分隔" maxlength="500"></label>
          <div class="layout-library-toolbar">
            <button class="button compact primary" type="submit">保存标签</button>
            <button class="button compact" type="button" data-tag-cancel-edit>取消</button>
            <button class="button compact layout-library-danger" type="button" data-tag-delete hidden>删除标签</button>
          </div>
        </form>
        <div class="layout-tag-results" data-tag-results></div>
        <div class="layout-tag-pager"><button type="button" class="button compact" data-tag-prev>上一页</button><span data-tag-count aria-live="polite"></span><button type="button" class="button compact" data-tag-next>下一页</button></div>
        <p class="layout-library-status" data-library-status role="status"></p>
      </section>
    </div>
    <div class="dialog-footer"><button type="button" class="button primary" data-prompt-apply disabled>应用并关闭</button></div>
  `);
  dialog.setAttribute('aria-labelledby', 'layout-prompt-title');
  const find = selector => dialog.querySelector(selector);
  const target = find('[data-prompt-target]');
  const fields = [...dialog.querySelectorAll('[data-prompt-value]')];
  const apply = find('[data-prompt-apply]');
  const category = find('[data-tag-category]');
  const search = find('[data-tag-search]');
  const favorites = find('[data-tag-favorites]');
  const results = find('[data-tag-results]');
  const tagForm = find('[data-tag-form]');
  let library;
  let tagEdits = Promise.resolve();
  let editingTag = null;
  let draft = null;
  let before = null;
  const changedFields = new Set();
  let activeField = null;
  let page = 0;

  function editingObject() {
    return target.value ? draft.regions.find(region => region.id === target.value) : draft;
  }

  function renderFields() {
    const selected = editingObject();
    const region = selected !== draft;
    for (const field of fields) {
      const property = field.dataset.promptValue;
      const visible = region ? property === 'caption' || (property === 'text' && selected?.type === 'text') : ['summary', 'prefix', 'suffix'].includes(property);
      field.closest('[data-prompt-field]').hidden = !visible;
      field.value = visible ? selected?.[property] ?? '' : '';
      field.disabled = !visible || Boolean(selected?.locked || selected?.locks?.[property]);
    }
    activeField = fields.find(field => field.dataset.promptValue === (region ? 'caption' : 'summary') && !field.disabled)
      ?? fields.find(field => !field.disabled);
  }

  function updatePrompt(field) {
    const selected = editingObject();
    if (!selected || field.disabled) return;
    const key = field.dataset.promptValue;
    const previous = target.value ? before.regions.find(region => region.id === target.value) : before;
    const originalValue = previous?.[key] ?? '';
    const fieldId = `${target.value}:${key}`;
    selected[key] = field.value;
    if (field.value === originalValue) changedFields.delete(fieldId);
    else changedFields.add(fieldId);
    apply.disabled = changedFields.size === 0;
    preview?.(apply.disabled ? null : draft);
  }

  function insertTag(tag) {
    if (!activeField || activeField.disabled) { notify('请选择可以编辑的提示词字段。'); return; }
    const { value, selectionStart: start, selectionEnd: end } = activeField;
    const previous = value.slice(0, start);
    const left = previous.trimEnd();
    const right = value.slice(end).trimStart();
    const punctuation = /[,，;；.!?。！？]/u;
    let prefix = '';
    if (left) prefix = punctuation.test(left.at(-1)) ? (/\s$/u.test(previous) ? '' : ' ') : ', ';
    const suffix = !right || punctuation.test(right[0]) ? '' : ', ';
    activeField.setRangeText(`${prefix}${tag.token}${suffix}`, start, end, 'end');
    activeField.focus();
    updatePrompt(activeField);
  }

  function renderCategories() {
    const selected = category.value;
    const categories = new Set();
    for (const path of [...library.categories, ...library.tags.map(tag => tag.category)]) {
      const parts = path.split('/');
      for (let depth = 1; depth <= parts.length; depth += 1) categories.add(parts.slice(0, depth).join('/'));
    }
    const paths = [...categories].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const options = paths.map(path => new Option(path, path));
    category.replaceChildren(new Option('全部分类', ''), ...options);
    if (categories.has(selected)) category.value = selected;
    find('#layout-tag-category-options').replaceChildren(...paths.map(path => new Option(path, path)));
  }

  function renderTags() {
    const query = search.value.trim().toLocaleLowerCase();
    const filtering = category.value;
    const matches = library.tags.filter(tag => (!favorites.checked || tag.favorite)
      && (!filtering || tag.category === filtering || tag.category.startsWith(`${filtering}/`))
      && (!query || [tag.token, tag.name, tag.category, ...tag.aliases].some(value => value.toLocaleLowerCase().includes(query))));
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    page = Math.min(page, pages - 1);
    results.replaceChildren();
    if (!matches.length) {
      results.append(element('p', 'layout-library-empty', library.tags.length ? '没有符合条件的标签。' : '还没有本地标签。可导入 CSV、TSV、JSON 或逐行文本。'));
    }
    for (const tag of matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const row = element('div', 'layout-tag-row');
      const insert = button(tag.name, () => insertTag(tag), 'layout-tag-insert');
      insert.append(element('small', '', tag.name === tag.token ? tag.category : tag.token));
      insert.title = tag.token;
      const star = button(tag.favorite ? '★' : '☆', () => updateTags(current => ({
        ...current, tags: current.tags.map(item => item.id === tag.id ? { ...item, favorite: !item.favorite } : item),
      })).catch(onError), 'layout-tag-star');
      star.setAttribute('aria-label', `${tag.favorite ? '取消收藏' : '收藏'} ${tag.name}`);
      star.setAttribute('aria-pressed', String(tag.favorite));
      const edit = button('编辑', () => editTag(tag), 'layout-tag-edit');
      edit.setAttribute('aria-label', `编辑 ${tag.name}`);
      row.append(insert, star, edit);
      results.append(row);
    }
    find('[data-tag-prev]').disabled = page === 0;
    find('[data-tag-next]').disabled = page === pages - 1;
    find('[data-tag-count]').textContent = `${matches.length} 个标签 · ${page + 1} / ${pages}`;
  }

  function updateTags(update, categoriesChanged = false) {
    const run = tagEdits.then(async () => {
      const next = update(library);
      await storage.set(TAG_KEY, next);
      library = next;
      if (categoriesChanged) renderCategories();
      renderTags();
    });
    tagEdits = run.catch(() => {});
    return run;
  }

  function editTag(tag = null) {
    editingTag = tag?.id ?? null;
    for (const property of ['token', 'name', 'category', 'aliases']) {
      const value = tag?.[property] ?? '';
      tagForm.elements.namedItem(property).value = Array.isArray(value) ? value.join(', ') : value;
    }
    find('[data-tag-delete]').hidden = !tag;
    tagForm.hidden = false;
    tagForm.elements.namedItem('token').focus();
  }

  function closeTagEditor() {
    editingTag = null;
    tagForm.hidden = true;
    tagForm.reset();
  }

  function connectTagFile(buttonSelector, inputSelector, restore) {
    const input = find(inputSelector);
    find(buttonSelector).addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      try {
        const contents = await file.text();
        if (restore) {
          const restored = parseTagBackup(JSON.parse(contents));
          await updateTags(() => restored, true);
          notify(`已恢复 ${restored.tags.length} 个标签。`);
        } else {
          const imported = parseTagImport(contents, file.name);
          await updateTags(current => mergeTagLibrary(current, imported), true);
          notify(`已读取 ${imported.tags.length} 个标签，重复标签已合并。`);
        }
      } catch (error) { onError(error); }
    });
  }

  connectTagFile('[data-tag-import]', '[data-tag-file]', false);
  connectTagFile('[data-tag-restore]', '[data-tag-restore-file]', true);
  find('[data-tag-new]').addEventListener('click', () => editTag());
  find('[data-tag-cancel-edit]').addEventListener('click', closeTagEditor);
  find('[data-tag-backup]').addEventListener('click', () => downloadJson(formatTagBackup(library), 'eagle-layout-tags.json'));
  find('[data-tag-delete]').addEventListener('click', async () => {
    const id = editingTag;
    if (!id) return;
    try {
      await updateTags(current => ({ ...current, tags: current.tags.filter(tag => tag.id !== id) }), true);
      closeTagEditor();
    } catch (error) { onError(error); }
  });
  tagForm.addEventListener('submit', async event => {
    event.preventDefault();
    const id = editingTag;
    const raw = Object.fromEntries(new FormData(tagForm));
    try {
      await updateTags(current => {
        const existing = current.tags.find(tag => tag.id === id);
        const tag = normalizeTag({ ...existing, ...raw });
        if (!tag) throw new Error('请输入提示词文字。');
        if (current.tags.some(item => item.id === tag.id && item.id !== id)) throw new Error('这个提示词已有标签。');
        const tags = existing ? current.tags.map(item => item.id === id ? tag : item) : [tag, ...current.tags];
        return { tags, categories: [...new Set([...current.categories, tag.category])] };
      }, true);
      closeTagEditor();
    } catch (error) { onError(error); }
  });

  for (const control of [search, category, favorites]) {
    control.addEventListener(control === search ? 'input' : 'change', () => { page = 0; renderTags(); });
  }
  find('[data-tag-prev]').addEventListener('click', () => { page -= 1; renderTags(); });
  find('[data-tag-next]').addEventListener('click', () => { page += 1; renderTags(); });
  target.addEventListener('change', renderFields);
  for (const field of fields) {
    field.addEventListener('focus', () => { activeField = field; });
    field.addEventListener('input', () => updatePrompt(field));
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    preview?.(null);
    draft = before = null;
    closeTagEditor();
  });
  apply.addEventListener('click', async () => {
    if (apply.disabled || !draft) return;
    apply.disabled = true;
    preview?.(null);
    const saved = await commit(structuredClone(draft));
    dialog.close();
    notify(saved === false ? '已应用提示词 · 请下载工程保留修改' : '已应用提示词修改。');
  });

  return async () => {
    if (dialog.open) return;
    library ??= normalizeLibrary(await storage.get(TAG_KEY));
    before = structuredClone(getState());
    draft = structuredClone(before);
    changedFields.clear();
    find('[data-library-status]').textContent = '';
    const selection = new Set(getSelected());
    const regions = draft.regions;
    const regionOptions = regions.map(region => new Option(`${String(region.number).padStart(2, '0')} · ${region.name || region.caption || '布局框'}`, region.id));
    target.replaceChildren(new Option('全局提示词', ''), ...regionOptions);
    target.value = regions.find(region => selection.has(region.id))?.id ?? '';
    renderFields();
    apply.disabled = true;
    renderCategories();
    renderTags();
    dialog.showModal();
  };
}

export function setupLibrary({ storage, getState, getSelected, commit, preview, notify, normalizeProject }) {
  const report = message => {
    const status = document.querySelector('.layout-library-dialog[open] [data-library-status]');
    if (status) status.textContent = message;
    else notify(message);
  };
  const onError = error => report(error instanceof Error ? error.message : '本地操作失败。');
  const callbacks = { storage, getState, getSelected, commit, preview, notify: report, onError };
  const openPresets = createPresetPanel(callbacks);
  const openPrompt = createPromptPanel(callbacks);

  return {
    openPresets: () => openPresets().catch(onError),
    openPrompt: () => openPrompt().catch(onError),
    async downloadProject() {
      try {
        const data = await encodeProjectBundle(getState(), storage);
        downloadJson(data, 'eagle-layout-project.json');
      } catch (error) { onError(error); }
    },
    async importProject(file) {
      const { state, assets } = decodeProjectBundle(JSON.parse(await file.text()));
      const assetIds = new Map([...assets.keys()].map(id => [id, newLocalId()]));
      for (const layer of [...state.backgrounds, state.original].filter(Boolean)) {
        if (!assetIds.has(layer.assetId)) continue;
        layer.assetId = assetIds.get(layer.assetId);
        delete layer.serverAsset;
      }
      const next = normalizeProject ? normalizeProject(state) : state;
      await storage.putAssets([...assets].map(([id, blob]) => [assetIds.get(id), blob]));
      const saved = await commit(next);
      notify(saved === false ? '已导入工程 · 历史修改请保留在下载文件中' : '已导入 Eagle 工程。');
      return true;
    },
  };
}

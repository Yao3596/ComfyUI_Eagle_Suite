import { MAX_CANVAS_SIZE, REGION_TYPES } from './layout-state.js';

const DB_NAME = 'eagle-layout-studio';
const DB_VERSION = 1;
const PROJECT_SCHEMA = 'eagle-layout-project';
const PROJECT_KEY = 'active-project';

export function newLocalId() {
  return globalThis.crypto.randomUUID?.()
    ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
}

function openDatabase(indexedDB) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      for (const name of ['data', 'assets']) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('本地数据库正在被其他页面占用。'));
  });
}

function useStore(database, name, mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(name, mode);
    let result;
    try {
      result = action(transaction.objectStore(name));
    } catch (error) {
      transaction.abort();
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(result?.result);
    transaction.onabort = () => reject(transaction.error || new Error('本地存储操作取消。'));
  });
}

function memoryBackend() {
  const data = new Map();
  const assets = new Map();
  return {
    persistent: false,
    async get(key) { return structuredClone(data.get(key)); },
    async set(key, value) { data.set(key, structuredClone(value)); },
    async getAsset(id) { return assets.get(id); },
    async putAssets(entries) { for (const [id, blob] of entries) assets.set(id, blob); },
  };
}

function databaseBackend(database) {
  database.onversionchange = () => database.close();
  return {
    persistent: true,
    get(key) { return useStore(database, 'data', 'readonly', store => store.get(key)); },
    set(key, value) { return useStore(database, 'data', 'readwrite', store => store.put(value, key)); },
    getAsset(id) { return useStore(database, 'assets', 'readonly', store => store.get(id)); },
    putAssets(entries) {
      return useStore(database, 'assets', 'readwrite', store => {
        for (const [id, blob] of entries) store.put(blob, id);
      });
    },
  };
}

export async function openStorage(indexedDB = globalThis.indexedDB) {
  let backend;
  try {
    if (indexedDB) backend = databaseBackend(await openDatabase(indexedDB));
  } catch {
    // The workbench can still be used in private sessions with storage disabled.
  }
  backend ??= memoryBackend();
  return {
    ...backend,
    loadProject: () => backend.get(PROJECT_KEY),
    saveProject: state => backend.set(PROJECT_KEY, state),
    putAsset: (id, blob) => backend.putAssets([[id, blob]]),
  };
}

function projectAssetIds(state) {
  const layers = [...state.backgrounds];
  if (state.original) layers.push(state.original);
  return [...new Set(layers.map(layer => layer.assetId).filter(Boolean))];
}

function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(''));
}

function base64ToBytes(base64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64);
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}

export async function encodeProjectBundle(state, storage) {
  const snapshot = structuredClone(state);
  const assets = [];
  for (const id of projectAssetIds(snapshot)) {
    const blob = await storage.getAsset(id);
    if (!(blob instanceof Blob)) throw new Error(`找不到图像素材 ${id}。`);
    assets.push({ id, type: blob.type || 'application/octet-stream', base64: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) });
  }
  return { schema: PROJECT_SCHEMA, version: 1, state: snapshot, assets };
}

export function decodeProjectBundle(bundle) {
  const { state } = bundle ?? {};
  if (bundle?.schema !== PROJECT_SCHEMA || bundle.version !== 1 || !state || !Array.isArray(bundle.assets)
    || !Array.isArray(state.regions) || !Array.isArray(state.backgrounds)
    || !validDimension(state.width) || !validDimension(state.height)) {
    throw new Error('文件不是支持的 Eagle 工程。');
  }
  const images = state.original == null ? state.backgrounds : [...state.backgrounds, state.original];
  const rows = [...state.regions, ...images];
  if (state.backgrounds.length > 64 || rows.some(row => !validRow(row))
    || new Set(rows.map(row => row.id)).size !== rows.length
    || state.regions.some(region => !REGION_TYPES.includes(region.type))
    || images.some(image => typeof image.assetId !== 'string' || !image.assetId || !(image.naturalWidth > 0 && image.naturalHeight > 0))) {
    throw new Error('工程的图层数据无效。');
  }
  if (!state.size || typeof state.size !== 'object' || !state.guides || typeof state.guides !== 'object'
    || !Number.isSafeInteger(state.nextRegion) || state.nextRegion < 1
    || !Number.isSafeInteger(state.nextBackground) || state.nextBackground < 1) {
    throw new Error('工程缺少画布编辑设置。');
  }
  const expected = new Set(projectAssetIds(state));
  const assets = new Map();
  for (const asset of bundle.assets) {
    if (!asset || !expected.has(asset.id) || assets.has(asset.id) || typeof asset.base64 !== 'string'
      || typeof asset.type !== 'string' || !/^(?:image\/[\w.+-]+|application\/octet-stream)$/.test(asset.type)) {
      throw new Error('工程包含无效或重复的图像素材。');
    }
    try {
      assets.set(asset.id, new Blob([base64ToBytes(asset.base64)], { type: asset.type }));
    } catch {
      throw new Error(`图像素材 ${asset.id} 的编码无效。`);
    }
  }
  for (const id of expected) {
    if (!assets.has(id)) throw new Error(`工程缺少图像素材 ${id}。`);
  }
  return { state: structuredClone(state), assets };
}

function validDimension(value) {
  return Number.isInteger(value) && value >= 1 && value <= MAX_CANVAS_SIZE;
}

function validRow(row) {
  return row && typeof row.id === 'string' && row.id.length > 0
    && [row.x, row.y, row.width, row.height].every(Number.isFinite) && row.width > 0 && row.height > 0;
}

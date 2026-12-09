// 高光时刻：同一作品（基础编号）共用一条记录，存在扩展本地；
// 跨设备同步走中间服务的 /api/highlights，key = SHA256(基础编号) 前 24 位。
// 只存时间点和改动时间；时间戳大的赢，和字幕同步口径一致。

import { readSyncTargets } from './shared/sync-targets.js';

const KEY = 'highlights';

function normalizeRecord(value) {
  const numeric =
    typeof value === 'number' ||
    (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));
  if (numeric) {
    const at = Number(value);
    return at > 0 ? { at: Math.round(at * 100) / 100, clientUpdatedAt: 0 } : null;
  }
  if (!value || typeof value !== 'object') return null;
  const at = Number(value.at);
  if (!Number.isFinite(at) || at < 0) return null;
  return {
    at: Math.round(at * 100) / 100,
    clientUpdatedAt: Number(value.clientUpdatedAt) || 0,
  };
}

export function parseHighlightMap(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const result = {};
  for (const [key, value] of Object.entries(source)) {
    const record = normalizeRecord(value);
    if (record) result[key] = record;
  }
  return result;
}

async function saveRecord(workKey, record, store) {
  const data = await store.get(KEY);
  const map = parseHighlightMap(data[KEY]);
  map[workKey] = record;
  await store.set({ [KEY]: map });
  return record;
}

export async function getHighlightRecord(workKey, store = chrome.storage.local) {
  if (!workKey) return null;
  const data = await store.get(KEY);
  return parseHighlightMap(data[KEY])[workKey] || null;
}

/** 兼容播放器 UI：只要时间点，0 表示没记录（含删除标记）。 */
export async function getHighlight(workKey, store = chrome.storage.local) {
  const record = await getHighlightRecord(workKey, store);
  return record && record.at > 0 ? record.at : 0;
}

export async function setHighlight(workKey, seconds, clientUpdatedAt = Date.now(), store = chrome.storage.local) {
  const value = Number(seconds);
  if (!workKey || !Number.isFinite(value) || value <= 0) return null;
  return saveRecord(
    workKey,
    { at: Math.round(value * 100) / 100, clientUpdatedAt: Number(clientUpdatedAt) || Date.now() },
    store,
  );
}

export async function deleteHighlight(workKey, clientUpdatedAt = Date.now(), store = chrome.storage.local) {
  if (!workKey) return null;
  return saveRecord(
    workKey,
    { at: 0, clientUpdatedAt: Number(clientUpdatedAt) || Date.now() },
    store,
  );
}

export async function highlightKey(workKey) {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(String(workKey || '')),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 24);
}

function endpoint(target, key) {
  return `${target.url}/api/highlights/${key}`;
}

async function readTargets(store) {
  return readSyncTargets(await store.get(null));
}

/** 记录/删除后推给所有已配置的中间服务；单个目标失败不影响其它。 */
export async function pushHighlight(workKey, at, clientUpdatedAt, options = {}) {
  const { store = chrome.storage.local, fetchImpl = fetch } = options;
  const targets = await readTargets(store);
  if (!targets.length) return { ok: 0, failed: 0, total: 0 };
  const key = await highlightKey(workKey);
  const body = JSON.stringify({
    at: Number(at) || 0,
    clientUpdatedAt: Number(clientUpdatedAt) || Date.now(),
  });
  let ok = 0;
  let failed = 0;
  for (const target of targets) {
    try {
      const response = await fetchImpl(endpoint(target, key), {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${target.token}`,
          'Content-Type': 'application/json',
        },
        body,
      });
      if (!response.ok) failed += 1;
      else ok += 1;
    } catch {
      failed += 1;
    }
  }
  return { ok, failed, total: targets.length };
}

/** 从第一个能读到数据的目标取高光；404 表示那台服务从来没存过。 */
export async function pullHighlight(workKey, options = {}) {
  const { store = chrome.storage.local, fetchImpl = fetch } = options;
  const targets = await readTargets(store);
  if (!targets.length || !workKey) return null;
  const key = await highlightKey(workKey);
  for (const target of targets) {
    try {
      const response = await fetchImpl(endpoint(target, key), {
        headers: { Authorization: `Bearer ${target.token}` },
      });
      if (!response.ok) continue;
      const data = await response.json();
      if (!data || !Number.isFinite(Number(data.at))) continue;
      return {
        at: Math.max(0, Number(data.at)),
        clientUpdatedAt: Number(data.clientUpdatedAt) || 0,
      };
    } catch {
      // 换下一个目标
    }
  }
  return null;
}

/** 打开播放器时调用：远端更新就落地，本地更新就补传。 */
export async function reconcileHighlight(workKey, options = {}) {
  const { store = chrome.storage.local } = options;
  const local = await getHighlightRecord(workKey, store);
  const remote = await pullHighlight(workKey, options);
  const localStamp = local?.clientUpdatedAt || 0;
  const remoteStamp = remote?.clientUpdatedAt || 0;

  if (remote && remoteStamp > localStamp) {
    return saveRecord(workKey, remote, store);
  }
  if (local && (!remote || localStamp > remoteStamp)) {
    const stamp = localStamp || Date.now();
    if (!localStamp) await saveRecord(workKey, { ...local, clientUpdatedAt: stamp }, store);
    await pushHighlight(workKey, local.at, stamp, options);
  }
  return local;
}

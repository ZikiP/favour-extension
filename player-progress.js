// 跨设备续播进度：同一作品（基础编号）共用一条记录，存在扩展本地；
// 跨设备同步走中间服务的 /api/progress，key = SHA256(基础编号) 前 24 位（与高光同口径）。
// position/duration 单位是秒；时间戳大的赢。干净模式不读写。

import { readSyncTargets } from './shared/sync-targets.js';
import { highlightKey as workKeyHash } from './player-highlights.js';

const KEY = 'progress';

export const progressKey = workKeyHash;

function normalizeRecord(value) {
  if (!value || typeof value !== 'object') return null;
  const position = Number(value.position);
  const duration = Number(value.duration);
  if (!Number.isFinite(position) || position < 0) return null;
  return {
    position: Math.round(position * 100) / 100,
    duration: Number.isFinite(duration) && duration >= 0 ? Math.round(duration * 100) / 100 : 0,
    clientUpdatedAt: Number(value.clientUpdatedAt) || 0,
  };
}

export function parseProgressMap(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const result = {};
  for (const [key, value] of Object.entries(source)) {
    const record = normalizeRecord(value);
    if (record && record.position > 0) result[key] = record;
  }
  return result;
}

async function saveRecord(workKey, record, store) {
  const data = await store.get(KEY);
  const map = parseProgressMap(data[KEY]);
  if (record && record.position > 0) map[workKey] = record;
  else delete map[workKey];
  await store.set({ [KEY]: map });
  return record;
}

export async function getProgressRecord(workKey, store = chrome.storage.local) {
  if (!workKey) return null;
  const data = await store.get(KEY);
  return parseProgressMap(data[KEY])[workKey] || null;
}

/** 本地存一条进度（position<=0 表示清除）。 */
export async function setProgress(workKey, position, duration, store = chrome.storage.local) {
  const value = Number(position);
  if (!workKey || !Number.isFinite(value)) return null;
  return saveRecord(
    workKey,
    {
      position: Math.round(Math.max(0, value) * 100) / 100,
      duration: Math.round((Number(duration) || 0) * 100) / 100,
      clientUpdatedAt: Date.now(),
    },
    store,
  );
}

async function readTargets(store) {
  return readSyncTargets(await store.get(null));
}

function endpoint(target, key) {
  return `${target.url}/api/progress/${key}`;
}

/** 推给所有已配置的中间服务；单个失败不影响其它。 */
export async function pushProgress(workKey, position, duration, options = {}) {
  const { store = chrome.storage.local, fetchImpl = fetch, clientUpdatedAt } = options;
  const targets = await readTargets(store);
  if (!targets.length || !workKey) return { ok: 0, failed: 0, total: 0 };
  const key = await progressKey(workKey);
  const body = JSON.stringify({
    position: Number(position) || 0,
    duration: Number(duration) || 0,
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

/** 从第一个能读到数据的目标取进度；404 表示从没存过。 */
export async function pullProgress(workKey, options = {}) {
  const { store = chrome.storage.local, fetchImpl = fetch } = options;
  const targets = await readTargets(store);
  if (!targets.length || !workKey) return null;
  const key = await progressKey(workKey);
  for (const target of targets) {
    try {
      const response = await fetchImpl(endpoint(target, key), {
        headers: { Authorization: `Bearer ${target.token}` },
      });
      if (!response.ok) continue;
      const data = await response.json();
      if (!data || !Number.isFinite(Number(data.position))) continue;
      return {
        position: Math.max(0, Number(data.position)),
        duration: Number.isFinite(Number(data.duration)) ? Math.max(0, Number(data.duration)) : 0,
        clientUpdatedAt: Number(data.clientUpdatedAt) || 0,
      };
    } catch {
      // 换下一个目标
    }
  }
  return null;
}

/** 打开播放器时调用：远端更新就落地，本地更新就补传。返回本机最终生效的记录。 */
export async function reconcileProgress(workKey, options = {}) {
  const { store = chrome.storage.local } = options;
  if (!workKey) return null;
  const local = await getProgressRecord(workKey, store);
  const remote = await pullProgress(workKey, options);
  const localStamp = local?.clientUpdatedAt || 0;
  const remoteStamp = remote?.clientUpdatedAt || 0;

  if (remote && remoteStamp > localStamp) {
    if (remote.position > 0) {
      return saveRecord(workKey, remote, store);
    }
    await saveRecord(workKey, null, store);
    return null;
  }
  if (local && (!remote || localStamp > remoteStamp)) {
    await pushProgress(workKey, local.position, local.duration, {
      ...options,
      clientUpdatedAt: localStamp,
    });
  }
  return local;
}

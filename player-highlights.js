// 高光时刻：同一作品（基础编号）共用一条记录，存在扩展本地。
// 只存秒数，不存标题/备注；换版本仍能跳到同一个时间点。

const KEY = 'highlights';

export function parseHighlightMap(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const result = {};
  for (const [key, value] of Object.entries(source)) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0) result[key] = Math.round(seconds * 100) / 100;
  }
  return result;
}

export async function getHighlight(workKey, store = chrome.storage.local) {
  if (!workKey) return 0;
  const data = await store.get(KEY);
  return parseHighlightMap(data[KEY])[workKey] || 0;
}

export async function setHighlight(workKey, seconds, store = chrome.storage.local) {
  const value = Number(seconds);
  if (!workKey || !Number.isFinite(value) || value <= 0) return 0;
  const data = await store.get(KEY);
  const map = parseHighlightMap(data[KEY]);
  map[workKey] = Math.round(value * 100) / 100;
  await store.set({ [KEY]: map });
  return map[workKey];
}

export async function deleteHighlight(workKey, store = chrome.storage.local) {
  if (!workKey) return;
  const data = await store.get(KEY);
  const map = parseHighlightMap(data[KEY]);
  delete map[workKey];
  await store.set({ [KEY]: map });
}

const SYNC_TIMEOUT_MS = 15000;

/**
 * 同步失败后的重试间隔（分钟）：1 → 3 → 10 → 30，之后放弃，
 * 等下一次收藏变更或浏览器启动再试。用 alarms 而不是 setTimeout，
 * MV3 的 service worker 随时会被杀，定时器活不过休眠。
 */
export const SYNC_RETRY_DELAYS_MINUTES = [1, 3, 10, 30];

/** 第 attempt 次失败后该等多久；返回 null 表示不再重试。 */
export function retryDelayMinutes(attempt) {
  const index = Math.trunc(attempt) - 1;
  if (index < 0) return null;
  return SYNC_RETRY_DELAYS_MINUTES[index] ?? null;
}

export function buildSyncBody(items, meta = {}, now = Date.now()) {
  const avatars = meta && typeof meta.actressAvatars === 'object' && meta.actressAvatars
    ? meta.actressAvatars
    : {};
  const actressMeta = meta && typeof meta.actressMeta === 'object' && meta.actressMeta
    ? meta.actressMeta
    : {};
  return JSON.stringify({
    schemaVersion: 1,
    updatedAt: now,
    items: Array.isArray(items) ? items : [],
    actressAvatars: avatars,
    actressMeta,
  });
}

async function pushToTarget(target, body, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${target.url}/api/items`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${target.token}`,
        'Content-Type': 'application/json',
      },
      body,
      signal: controller.signal,
    });

    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);

    return {
      id: target.id,
      name: target.name,
      url: target.url,
      ok: true,
      count: Number(payload.count) || 0,
    };
  } catch (error) {
    return {
      id: target.id,
      name: target.name,
      url: target.url,
      ok: false,
      error: controller.signal.aborted
        ? '连接超时'
        : error && error.message
          ? error.message
          : '同步失败',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function pushToTargets(
  targets,
  body,
  { fetchImpl = fetch, timeoutMs = SYNC_TIMEOUT_MS } = {},
) {
  const results = await Promise.all(
    targets.map((target) => pushToTarget(target, body, fetchImpl, timeoutMs)),
  );
  const failed = results.filter((result) => !result.ok);
  return {
    ok: failed.length === 0,
    at: Date.now(),
    count: results.reduce((max, result) => Math.max(max, result.count || 0), 0),
    results,
    error: failed.map((result) => `${result.name}：${result.error}`).join('；'),
  };
}

async function probeTarget(target, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${target.url}/api/items`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${target.token}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (response.status === 401) throw new Error('令牌无效');
    if (response.status === 404) throw new Error('地址不对');
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);

    const count = Array.isArray(payload.items)
      ? payload.items.length
      : Number(payload.count) || 0;
    return { id: target.id, name: target.name, url: target.url, ok: true, count };
  } catch (error) {
    return {
      id: target.id,
      name: target.name,
      url: target.url,
      ok: false,
      error: controller.signal.aborted
        ? '连接超时'
        : error && error.message
          ? error.message
          : '连接失败',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeTargets(
  targets,
  { fetchImpl = fetch, timeoutMs = 8000 } = {},
) {
  const results = await Promise.all(
    targets.map((target) => probeTarget(target, fetchImpl, timeoutMs)),
  );
  const failed = results.filter((result) => !result.ok);
  return {
    ok: failed.length === 0,
    at: Date.now(),
    results,
    error: failed.map((result) => `${result.name}：${result.error}`).join('；'),
  };
}

/**
 * 把待推的播放次数增量 PATCH 到所有同步目标。
 * 一个 id 只有在所有目标都确认后才出队，避免多目标时漏掉某台设备。
 * 404 视为完成（服务端已没有这条收藏）。
 */
export async function pushPlayCounts(
  targets,
  queue,
  { fetchImpl = fetch, timeoutMs = SYNC_TIMEOUT_MS } = {},
) {
  const entries = Object.entries(queue || {}).filter(([, value]) => Number(value) > 0);
  if (!entries.length || !Array.isArray(targets) || !targets.length) {
    return { ok: true, syncedIds: [], error: '' };
  }
  const syncedIds = [];
  const errors = [];
  for (const [id, rawDelta] of entries) {
    const delta = Math.min(100, Math.max(1, Math.trunc(Number(rawDelta)) || 1));
    const results = await Promise.all(
      targets.map(async (target) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetchImpl(`${target.url}/api/items/open-count`, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${target.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ id, delta }),
            signal: controller.signal,
          });
          if (response.ok || response.status === 404) return null;
          let payload = {};
          try {
            payload = await response.json();
          } catch {
            // 非 JSON 错误响应，用状态码兜底
          }
          return `${target.name}：${payload.error || `HTTP ${response.status}`}`;
        } catch (error) {
          return `${target.name}：${controller.signal.aborted ? '连接超时' : (error && error.message) || '连接失败'}`;
        } finally {
          clearTimeout(timer);
        }
      }),
    );
    const failed = results.filter(Boolean);
    if (failed.length) errors.push(`${id}：${failed.join('；')}`);
    else syncedIds.push(id);
  }
  return { ok: errors.length === 0, syncedIds, error: errors.join('；') };
}

/** 从同步目标拉取服务端的播放次数，用于把其它设备的点击数合并回本地显示。 */
export async function pullPlayCounts(
  targets,
  { fetchImpl = fetch, timeoutMs = 8000 } = {},
) {
  const counts = {};
  const errors = [];
  let ok = false;
  for (const target of targets || []) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${target.url}/api/items`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${target.token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (response.status === 401) throw new Error('令牌无效');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      let payload = {};
      try {
        payload = await response.json();
      } catch {
        payload = {};
      }
      // 干净模式下服务端返回空列表，不改动本地计数
      for (const item of Array.isArray(payload.items) ? payload.items : []) {
        if (!item || typeof item.id !== 'string') continue;
        const value = Number(item.openCount) || 0;
        counts[item.id] = Math.max(counts[item.id] || 0, value);
      }
      ok = true;
    } catch (error) {
      errors.push(`${target.name}：${controller.signal.aborted ? '连接超时' : (error && error.message) || '连接失败'}`);
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok, counts, error: errors.join('；') };
}

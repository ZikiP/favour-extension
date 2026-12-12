import { keep, state } from './store.js';

/**
 * 从同步目标拉回服务端的播放次数并合并到本地。
 *
 * 取 max 而不是直接覆盖：本地刚点过播放、增量还没推上去时，
 * 服务端的旧值不能把本地显示的数字刷回去。
 */
export async function mergeRemotePlayCounts() {
  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: 'favour.play-counts' });
  } catch {
    return;
  }
  if (!result || !result.ok || !result.counts) return;

  let changed = false;
  const next = state.items.map((item) => {
    const remote = Number(result.counts[item.id]);
    const local = Number(item.openCount) || 0;
    if (!Number.isFinite(remote) || remote <= local) return item;
    changed = true;
    return { ...item, openCount: remote };
  });
  // keep() 会触发一次全量同步；服务端会保留已有计数，不会把拉回来的值写坏。
  if (changed) await keep(next);
}

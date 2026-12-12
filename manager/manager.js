import { $ } from './dom.js';
import { refresh } from './store.js';
import { render } from './views.js';
import { bindEvents } from './events.js';
import { maybeShowBlocked } from './actions.js';
import { mergeRemotePlayCounts } from './play-counts.js';

init();

async function init() {
  bindEvents();
  await refresh();
  render();
  // 其它设备的播放次数异步合并回来，不阻塞首屏渲染
  mergeRemotePlayCounts().catch(() => {});
  await maybeShowBlocked();
  const kbd = $('.search kbd');
  if (kbd) kbd.textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
}

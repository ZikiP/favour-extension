import { markOpened } from './items.js';

// 在扩展自己的标签页里打开网页播放器。只传条目 id，页面地址和标题都从本地存储读取，
// 不把收藏页 URL 塞进地址栏（也避免被浏览器历史记录留下一堆站点地址）。
export async function launchPlayer(item) {
  if (!item || !item.url) return;
  await markOpened(item);
  const url = `${chrome.runtime.getURL('player.html')}?itemId=${encodeURIComponent(item.id)}`;
  await chrome.tabs.create({ url, active: true });
}

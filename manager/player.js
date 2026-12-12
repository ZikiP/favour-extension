import { markOpened } from './items.js';
import { toast } from './dom.js';
import { originPatternOf } from '../shared/guard.js';

// 解析页面要从 service worker 跨域 fetch，必须先拿到站点常驻主机权限。
// 这个请求必须发生在点击的同步调用链里，否则浏览器不给弹授权框。
async function requestSitePermission(item) {
  if (!chrome.permissions) return true;
  const origin = originPatternOf(item.url);
  if (!origin) return false;
  try {
    return await chrome.permissions.request({ origins: [origin] });
  } catch {
    return false;
  }
}

// 在扩展自己的标签页里打开网页播放器。只传条目 id，页面地址和标题都从本地存储读取，
// 不把收藏页 URL 塞进地址栏（也避免被浏览器历史记录留下一堆站点地址）。
export async function launchPlayer(item) {
  if (!item || !item.url) return;
  const granted = await requestSitePermission(item);
  if (!granted) {
    toast('需要允许访问该站点才能解析播放地址，请在授权弹窗中允许后重试', { tone: 'error', duration: 6000 });
    return;
  }
  await markOpened(item, { played: true });
  const url = `${chrome.runtime.getURL('player.html')}?itemId=${encodeURIComponent(item.id)}`;
  await chrome.tabs.create({ url, active: true });
}

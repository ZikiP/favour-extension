// 拉流域名的防盗链要求带站点 Referer 和一致的 UA。
// 浏览器禁止 JS 直接设置这两个头，fetch 的 referrer 选项对跨源 URL 也会被忽略，
// MV3 里只有 declarativeNetRequest 能真正改写。用 session 规则并按 tabIds 限定到
// 播放器标签页，避免影响正常浏览；浏览器会话结束后规则自动失效。

import { originPatternOf } from '../shared/guard.js';

const RULE_BASE = 300000;
const owners = new Map();

function hostOf(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.hostname;
  } catch {
    return '';
  }
}

export function buildPlaybackHeaderRule({ ruleId, requestHost, referer, userAgent, tabId }) {
  const requestHeaders = [];
  if (referer) requestHeaders.push({ header: 'Referer', operation: 'set', value: referer });
  if (userAgent) requestHeaders.push({ header: 'User-Agent', operation: 'set', value: userAgent });
  if (!requestHeaders.length || !requestHost) return null;

  const condition = {
    requestDomains: [requestHost],
    resourceTypes: ['xmlhttprequest', 'media', 'other'],
  };
  // tabIds 只支持 session 规则，这里用 updateSessionRules 注册。
  if (Number.isInteger(tabId) && tabId > 0) condition.tabIds = [tabId];

  return {
    id: ruleId,
    priority: 1,
    action: { type: 'modifyHeaders', requestHeaders },
    condition,
  };
}

function ruleIdFor(tabId) {
  return RULE_BASE + (Number.isInteger(tabId) && tabId > 0 ? tabId % 100000 : 0);
}

export async function installPlaybackHeaders({ pageUrl, streamUrl, userAgent, tabId }) {
  if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) {
    return { ok: false, error: '当前浏览器不支持改写请求头，无法给 CDN 带 Referer' };
  }
  const host = hostOf(streamUrl);
  if (!host) return { ok: false, error: '播放地址无效，无法设置请求头' };

  const origin = originPatternOf(streamUrl);
  if (chrome.permissions && origin) {
    let granted = false;
    try {
      granted = await chrome.permissions.contains({ origins: [origin] });
    } catch {
      granted = false;
    }
    if (!granted) {
      return {
        ok: false,
        error: `还需要允许访问播放域名 ${host}。点错误面板的「授权并重试」即可。`,
      };
    }
  }

  const ruleId = ruleIdFor(tabId);
  const rule = buildPlaybackHeaderRule({
    ruleId,
    requestHost: host,
    referer: pageUrl || '',
    userAgent: userAgent || '',
    tabId,
  });
  const removeRuleIds = [ruleId];
  const previous = owners.get(tabId);
  if (previous && previous !== ruleId) removeRuleIds.push(previous);

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds,
      addRules: rule ? [rule] : [],
    });
  } catch (error) {
    const detail = error && error.message ? error.message : '未知错误';
    return { ok: false, error: `设置播放请求头失败：${detail}` };
  }
  owners.set(tabId, ruleId);
  return { ok: true, ruleId };
}

export async function clearPlaybackHeaders(tabId) {
  const ruleId = owners.get(tabId) ?? ruleIdFor(tabId);
  owners.delete(tabId);
  if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) return;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
  } catch {
    // 标签关闭时的清理失败无需打扰用户。
  }
}

import { isAllowed } from './shared/url-rules.js';
import { guardConfigOf, injectGuard, originPatternOf, ruleMatchesUrl } from './shared/guard.js';
import { badgeConfigOf, injectBadges } from './shared/badges.js';
import { badgeStatuses } from './shared/badge-index.js';
import { codeOfItem, parseCode } from './shared/versions.js';
import { readSyncTargets } from './shared/sync-targets.js';
import {
  buildSyncBody,
  probeTargets,
  pullPlayCounts,
  pushPlayCounts,
  pushToTargets,
  retryDelayMinutes,
} from './background/phone-sync.js';
import { enrichActressAvatars } from './background/actress-avatars.js';
import { setupBackupSchedule } from './background/backup-schedule.js';
import { isDirectStream, playbackConfigOf, resolveStreamFromHtml, ruleForUrl } from './shared/stream-resolve.js';
import { clearPlaybackHeaders, installPlaybackHeaders } from './background/playback-headers.js';

const MANAGER_PATH = 'manager/manager.html';
const NOTIFICATION_ID = 'favour-saved';

const isWebUrl = (url) => /^https?:\/\//i.test(url || '');

async function getSettingsRules() {
  const { settings } = await chrome.storage.local.get('settings');
  return settings && Array.isArray(settings.whitelist) ? settings.whitelist : [];
}

async function getParserRules() {
  const { parserRules } = await chrome.storage.local.get('parserRules');
  if (!Array.isArray(parserRules)) return [];
  return parserRules.filter(
    (rule) =>
      rule &&
      typeof rule.id === 'string' &&
      Array.isArray(rule.matches) &&
      (Array.isArray(rule.fields) || !!rule.playback),
  );
}

async function rememberTab(tab) {
  if (!tab || !tab.active || !isWebUrl(tab.url)) return;
  const now = { url: tab.url, title: tab.title || '' };
  const { lastTab } = await chrome.storage.session.get('lastTab');
  if (lastTab && lastTab.url === now.url && lastTab.title === now.title) return;
  await chrome.storage.session.set({ lastTab: now });
}

// ---- 页面辅助：弹窗守卫 + 收藏角标 ----
// 域名只写在站点规则 JSON 里（本地导入，不进仓库），这里不认任何站点：
// 命中任意一条解析规则的站点，页面加载完成后都往主世界注入 shared/popup-guard.js；
// 规则里带 badges 段时，再往隔离世界注入 shared/page-badges.js 画收藏角标。
// 守卫可以用规则里的 guard 段做精确配置；没带就用默认配置。
const guardApplied = new Map(); // tabId -> 已注入守卫的 url

async function applySiteAssist(tab) {
  if (!tab || tab.id == null || !isWebUrl(tab.url)) return;
  const parserRules = await getParserRules();
  const rule = parserRules.find((entry) => ruleMatchesUrl(entry, tab.url));
  if (!rule) return;

  const badgeConfig = badgeConfigOf(rule);
  if (badgeConfig) {
    try {
      await injectBadges(tab.id, badgeConfig);
    } catch {
      // 没有该站点的主机权限时静默跳过，下次导航再试
    }
  }

  if (guardApplied.get(tab.id) === tab.url) return;
  guardApplied.set(tab.id, tab.url);
  try {
    await injectGuard(tab.id, guardConfigOf(rule));
  } catch {
    // 没有该站点的主机权限时静默跳过，下次导航再试
    guardApplied.delete(tab.id);
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  guardApplied.delete(tabId);
  clearPlaybackHeaders(tabId);
});

// 守卫和角标都是动态注入的，需要该站点的常驻主机权限（activeTab 只在点击当下有效）。
// 收藏时顺手申请一次，用户拒绝就静默跳过。
async function ensureSitePermission(url) {
  if (!chrome.permissions) return;
  const parserRules = await getParserRules();
  const rule = parserRules.find((entry) => ruleMatchesUrl(entry, url));
  if (!rule) return;
  const origin = originPatternOf(url);
  if (!origin) return;
  try {
    if (await chrome.permissions.contains({ origins: [origin] })) return;
    const granted = await chrome.permissions.request({ origins: [origin] });
    if (granted) await applyAssistToOpenTabs(origin, rule);
  } catch {
    // 用户拒绝或没有手势上下文时忽略
  }
}

// 刚拿到权限，把已经打开的同站点页面补上守卫和角标
async function applyAssistToOpenTabs(origin, rule) {
  const guardConfig = guardConfigOf(rule);
  const badgeConfig = badgeConfigOf(rule);
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id == null || !isWebUrl(tab.url)) continue;
      if (originPatternOf(tab.url) !== origin) continue;
      if (badgeConfig) await injectBadges(tab.id, badgeConfig).catch(() => {});
      guardApplied.set(tab.id, tab.url);
      await injectGuard(tab.id, guardConfig);
    }
  } catch {
    // 单个标签页失败不影响其它
  }
}

async function openManager(blocked = null) {
  if (blocked) await chrome.storage.session.set({ pendingBlocked: blocked });

  const managerUrl = chrome.runtime.getURL(MANAGER_PATH);
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((item) => item.url && item.url.split('#')[0] === managerUrl);

  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: managerUrl });
  }
}

async function extractWithRule(tab, rule) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['shared/parser-engine.js'],
    });
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (matchedRule, pageUrl) =>
        globalThis.FavourParser ? globalThis.FavourParser.extract(matchedRule, pageUrl) : null,
      args: [rule, tab.url],
    });
    return results && results[0] ? results[0].result : null;
  } catch {
    return null;
  }
}

async function quickSave(tab) {
  const parserRules = await getParserRules();
  const matchedRule = parserRules.find((rule) => isAllowed(tab.url, rule.matches)) || null;
  const parsed = matchedRule ? await extractWithRule(tab, matchedRule) : null;

  const extras = parsed && Array.isArray(parsed.extras) ? parsed.extras : [];
  const cover = parsed && typeof parsed.cover === 'string' ? parsed.cover : '';
  const title = (parsed && parsed.title) || tab.title || new URL(tab.url).hostname;
  const now = Date.now();

  const data = await chrome.storage.local.get('items');
  const items = Array.isArray(data.items) ? data.items.slice() : [];
  const codeOf = (entry) => {
    const list = entry && Array.isArray(entry.extras) ? entry.extras : [];
    const extra = list.find((e) => e && e.key === 'code' && e.value);
    return extra ? String(extra.value).trim().toLowerCase() : '';
  };
  const parsedCode = String(
    (extras.find((e) => e.key === 'code' && e.value) || {}).value || '',
  ).trim().toLowerCase();
  let index = items.findIndex((entry) => entry && entry.url === tab.url);
  if (index < 0 && parsedCode) {
    index = items.findIndex((entry) => entry && codeOf(entry) === parsedCode);
  }
  const existing = index >= 0 ? items[index] : null;

  const item = {
    id: existing && existing.id ? existing.id : crypto.randomUUID(),
    url: tab.url,
    title,
    tags: existing && Array.isArray(existing.tags) ? existing.tags : [],
    favorite: Boolean(existing && existing.favorite),
    watched: Boolean(existing && existing.watched),
    lastOpenedAt: existing && existing.lastOpenedAt ? existing.lastOpenedAt : 0,
    openCount: Number(existing && existing.openCount) || 0,
    extras: extras.length
      ? extras
      : existing && Array.isArray(existing.extras)
        ? existing.extras
        : [],
    cover: cover || (existing && existing.cover) || '',
    source: matchedRule
      ? { id: matchedRule.id, name: matchedRule.name }
      : existing && existing.source
        ? existing.source
        : null,
    createdAt: existing && existing.createdAt ? existing.createdAt : now,
    updatedAt: now,
  };

  if (index >= 0) items[index] = item;
  else items.unshift(item);
  await chrome.storage.local.set({ items });

  // 页面里的角标脚本会自己监听收藏变化；没有注入过（比如刚授权）就当场补一次
  applySiteAssist(tab).catch(() => {});
  showSaved(item, Boolean(existing));
  await enrichActressAvatars(tab, matchedRule, extras).catch(() => {});
  return item;
}

function showSaved(item, existed) {
  // 番号带上版本标签，一眼看出收的是原版还是中文字幕 / 无码
  const info = parseCode(codeOfItem(item));
  const version = info.versioned ? `（${info.label}）` : '';
  const summary = item.extras
    .map((extra) => extra.value)
    .filter(Boolean)
    .slice(0, 3)
    .join(' · ');

  chrome.action.setBadgeBackgroundColor({ color: '#4f6bf5' }).catch(() => {});
  chrome.action.setBadgeText({ text: '✓' }).catch(() => {});
  setTimeout(() => chrome.action.setBadgeText({ text: '' }).catch(() => {}), 2200);

  chrome.notifications
    .create(NOTIFICATION_ID, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: `已收藏${info.base ? ' ' + info.base : ''}${version}${existed ? '（更新）' : ''}`,
      message: summary || item.title || '已保存到 Favour',
      buttons: [{ title: '打开管理页' }],
    })
    .catch(() => {});
}

async function parseUrl(url) {
  const parserRules = await getParserRules();
  const rule = parserRules.find((entry) => isAllowed(url, entry.matches));
  if (!rule) return null;

  const tabs = await chrome.tabs.query({});
  const target = tabs.find(
    (tab) => tab.url && tab.url.split('#')[0] === String(url).split('#')[0],
  );
  if (!target || target.id == null) return null;

  const parsed = await extractWithRule(target, rule);
  if (!parsed) return null;

  enrichActressAvatars(target, rule, Array.isArray(parsed.extras) ? parsed.extras : []).catch(() => {});

  return {
    title: parsed.title || target.title || '',
    cover: parsed.cover || '',
    extras: Array.isArray(parsed.extras) ? parsed.extras : [],
    source: { id: rule.id, name: rule.name },
  };
}

let syncTimer = null;
let syncPromise = null;

async function readConfiguredTargets() {
  const { syncTargets, syncSettings } = await chrome.storage.local.get([
    'syncTargets',
    'syncSettings',
  ]);
  return readSyncTargets({ syncTargets, syncSettings });
}

async function writeSyncStatus(status) {
  try {
    await chrome.storage.local.set({ syncStatus: status });
  } catch {
    // status is best-effort
  }
}

async function runSync() {
  const targets = await readConfiguredTargets();
  if (!targets.length) {
    const status = {
      ok: false,
      at: Date.now(),
      count: 0,
      error: '未配置同步设备',
      results: [],
    };
    await writeSyncStatus(status);
    return status;
  }

  const { items, actressAvatars, actressMeta } = await chrome.storage.local.get([
    'items',
    'actressAvatars',
    'actressMeta',
  ]);
  const status = await pushToTargets(
    targets,
    buildSyncBody(items, { actressAvatars, actressMeta }),
  );

  // 播放次数走增量 PATCH，不放进全量快照：扩展本地的旧值会覆盖手机端刚加的次数。
  // 只有所有目标都确认的 id 才出队，失败留着由重试闹钟补推。
  const { playCountQueue = {} } = await chrome.storage.local.get('playCountQueue');
  const counts = await pushPlayCounts(targets, playCountQueue);
  if (counts.syncedIds.length) {
    const remaining = { ...playCountQueue };
    for (const id of counts.syncedIds) delete remaining[id];
    await chrome.storage.local.set({ playCountQueue: remaining });
  }
  if (!counts.ok && counts.error) {
    status.ok = false;
    status.error = [status.error, counts.error].filter(Boolean).join('；');
  }
  await writeSyncStatus(status);
  return status;
}

async function writeTestStatus(status) {
  try {
    await chrome.storage.local.set({ syncTestStatus: status });
  } catch {
    // status is best-effort
  }
}

async function runConnectionTest() {
  const targets = await readConfiguredTargets();
  if (!targets.length) {
    const status = { ok: false, at: Date.now(), results: [], error: '未配置同步目标' };
    await writeTestStatus(status);
    return status;
  }
  const status = await probeTargets(targets);
  await writeTestStatus(status);
  return status;
}

function syncNow() {
  if (!syncPromise) {
    syncPromise = runSync()
      .catch(async (error) => {
        const status = {
          ok: false,
          at: Date.now(),
          count: 0,
          error: error && error.message ? error.message : '同步失败',
          results: [],
        };
        await writeSyncStatus(status);
        return status;
      })
      .then(async (status) => {
        await handleSyncOutcome(status).catch(() => {});
        return status;
      })
      .finally(() => {
        syncPromise = null;
      });
  }
  return syncPromise;
}

const SYNC_RETRY_ALARM = 'favour-sync-retry';

async function clearSyncRetry() {
  await chrome.storage.local.remove('syncRetryAttempts');
  await chrome.alarms.clear(SYNC_RETRY_ALARM);
}

// 失败后退避重试；成功或没配目标就清零。重试次数存 local，
// service worker 被杀重启后也能接着上次的进度退避。
async function handleSyncOutcome(status) {
  if (status.ok || status.error === '未配置同步设备') {
    await clearSyncRetry();
    return;
  }
  const { syncRetryAttempts } = await chrome.storage.local.get('syncRetryAttempts');
  const attempts = (Number(syncRetryAttempts) || 0) + 1;
  const delay = retryDelayMinutes(attempts);
  if (delay == null) {
    await chrome.storage.local.remove('syncRetryAttempts');
    return;
  }
  await chrome.storage.local.set({ syncRetryAttempts: attempts });
  await chrome.alarms.create(SYNC_RETRY_ALARM, { delayInMinutes: delay });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_RETRY_ALARM) syncNow();
});

function queueSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncNow();
  }, 1200);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes.items || changes.actressAvatars || changes.actressMeta) queueSync();
});

chrome.runtime.onStartup.addListener(() => queueSync());

async function openPrivate(url) {
  if (!isWebUrl(url)) return { ok: false, error: '不支持的网址' };
  try {
    const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
    const existing = windows.find((window) => window.incognito && window.id != null);
    if (existing) {
      await chrome.tabs.create({ windowId: existing.id, url, active: true });
      await chrome.windows.update(existing.id, { focused: true });
      return { ok: true, reused: true };
    }
    await chrome.windows.create({ url, incognito: true, focused: true });
    return { ok: true, reused: false };
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : '请先在扩展详情中允许 InPrivate',
    };
  }
}

// 网页播放器用：把收藏的原网页地址解析成可播放的 m3u8。
// 页面 HTML 和媒体分片都从扩展发起，才能带站点 Cookie/Referer；普通网页直接 fetch 会被 CORS 拦掉。
async function resolveForPlayer(rawUrl) {
  const pageUrl = String(rawUrl || '').trim();
  if (!isWebUrl(pageUrl)) throw new Error('收藏地址不是有效的 http(s) 页面');

  // service worker 跨站 fetch 必须有 host permission；缺权限时fetch会直接抛 Failed to fetch，
  // 用户完全看不出原因。这里先检查，给可操作的提示。
  const origin = originPatternOf(pageUrl);
  if (chrome.permissions && origin) {
    let granted = false;
    try {
      granted = await chrome.permissions.contains({ origins: [origin] });
    } catch {
      granted = false;
    }
    if (!granted) {
      throw new Error(
        `还没有 ${origin.replace('/*', '').replace(/^https?:\/\//, '')} 的访问权限。` +
          '回到管理页再点一次播放，或在播放器错误面板点「授权并重试」。',
      );
    }
  }

  if (isDirectStream(pageUrl)) {
    return {
      pageUrl,
      masterUrl: pageUrl,
      referer: '',
      userAgent: '',
      title: '',
      ruleId: 'direct',
      sprite: null,
      spriteUrlTemplate: '',
    };
  }

  const rules = await getParserRules();
  const config = playbackConfigOf(ruleForUrl(rules, pageUrl));
  let response;
  try {
    response = await fetch(pageUrl, {
      headers: {
        'User-Agent': config.userAgent,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      redirect: 'follow',
      credentials: 'include',
    });
  } catch (error) {
    const detail = error && error.message ? error.message : '网络错误';
    throw new Error(
      `请求页面失败：${detail}` +
        (/failed to fetch/i.test(detail)
          ? '。多半是站点权限没给到，请在错误面板点「授权并重试」。'
          : ''),
    );
  }
  if (!response.ok) throw new Error(`页面返回 HTTP ${response.status}，可能需要先在浏览器里通过站点校验`);
  const html = await response.text();
  return resolveStreamFromHtml(response.url || pageUrl, html, rules);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message) return undefined;
  if (message.type === 'favour.resolve-stream') {
    const tabId = _sender && _sender.tab ? _sender.tab.id : 0;
    resolveForPlayer(message.url)
      .then(async (result) => {
        const headers = await installPlaybackHeaders({
          pageUrl: result.pageUrl,
          streamUrl: result.masterUrl,
          userAgent: result.userAgent,
          tabId,
        });
        sendResponse({ ok: true, result, headers });
      })
      .catch((error) =>
        sendResponse({ ok: false, error: error && error.message ? error.message : '解析失败' }),
      );
    return true;
  }
  if (message.type === 'favour.install-playback-headers') {
    const tabId = _sender && _sender.tab ? _sender.tab.id : 0;
    installPlaybackHeaders({
      pageUrl: message.pageUrl,
      streamUrl: message.streamUrl,
      userAgent: message.userAgent,
      tabId,
    })
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, error: '设置播放请求头失败' }));
    return true;
  }
  if (message.type === 'favour.parse-url') {
    parseUrl(message.url)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse(null));
    return true;
  }
  if (message.type === 'favour.open-private') {
    openPrivate(message.url)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, error: '打开隐私标签页失败' }));
    return true;
  }
  if (message.type === 'favour.sync-now') {
    syncNow()
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, error: '同步失败' }));
    return true;
  }
  if (message.type === 'favour.play-counts') {
    readConfiguredTargets()
      .then((targets) => pullPlayCounts(targets))
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, counts: {}, error: '读取播放次数失败' }));
    return true;
  }
  if (message.type === 'favour.sync-test') {
    runConnectionTest()
      .then((result) => sendResponse(result))
      .catch(() =>
        sendResponse({ ok: false, at: Date.now(), results: [], error: '测试失败' }),
      );
    return true;
  }
  if (message.type === 'favour.badge-status') {
    badgeStatuses(message.urls)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({}));
    return true;
  }
  return undefined;
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    await rememberTab(tab);
    // 切回来时补一次：标签页可能在扩展启动前就已经加载完
    applySiteAssist(tab).catch(() => {});
  } catch {
    // tab closed before we could read it
  }
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete') applySiteAssist(tab).catch(() => {});
  if (!changeInfo.url && changeInfo.title === undefined) return;
  rememberTab(tab);
});

chrome.runtime.onStartup.addListener(() => {
  chrome.tabs
    .query({})
    .then((tabs) => {
      for (const tab of tabs) applySiteAssist(tab).catch(() => {});
    })
    .catch(() => {});
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !isWebUrl(tab.url)) {
    await openManager({ reason: 'unsupported-page', url: null });
    return;
  }

  if (!isAllowed(tab.url, await getSettingsRules())) {
    await openManager({ reason: 'not-in-range', url: tab.url });
    return;
  }

  await ensureSitePermission(tab.url);
  await quickSave(tab);
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (notificationId !== NOTIFICATION_ID) return;
  chrome.notifications.clear(notificationId);
  openManager();
});

chrome.notifications.onButtonClicked.addListener((notificationId) => {
  if (notificationId !== NOTIFICATION_ID) return;
  chrome.notifications.clear(notificationId);
  openManager();
});

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'favour-save-page',
      title: '用 Favour 收藏此页',
      contexts: ['page', 'selection', 'link', 'image'],
      documentUrlPatterns: ['http://*/*', 'https://*/*'],
    });
    chrome.contextMenus.create({
      id: 'favour-open-manager',
      title: '打开 Favour 管理页',
      contexts: ['page', 'selection', 'link', 'image'],
    });
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'favour-open-manager') {
    await openManager();
    return;
  }
  if (info.menuItemId !== 'favour-save-page') return;

  const target = tab || (info.tabId != null ? await chrome.tabs.get(info.tabId).catch(() => null) : null);
  if (!target || !isWebUrl(target.url)) {
    await openManager({ reason: 'unsupported-page', url: null });
    return;
  }
  if (!isAllowed(target.url, await getSettingsRules())) {
    await openManager({ reason: 'not-in-range', url: target.url });
    return;
  }
  await ensureSitePermission(target.url);
  await quickSave(target);
});

setupMenus();
setupBackupSchedule();
chrome.runtime.onStartup.addListener(setupMenus);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  setupMenus();
  if (reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL(MANAGER_PATH) });
  }
  // 安装或更新后，已经开着的页面也补一次守卫
  chrome.tabs
    .query({})
    .then((tabs) => {
      for (const tab of tabs) applySiteAssist(tab).catch(() => {});
    })
    .catch(() => {});
});

// 从收藏的原网页地址解析出可直接播放的 HLS 地址。
//
// 规则来自扩展里导入的站点 JSON：新增的 playback 段优先；没写就用下面的通用兜底，
// 与安卓端的默认解析规则保持一致（host + UUID + playlist.m3u8/seek）。
// 这里只做纯字符串处理，不碰 chrome API，方便在 Node 里直接跑单测。

import { isAllowed } from './url-rules.js';

export const DEFAULT_PLAYBACK = Object.freeze({
  sourcePatterns: [
    '([A-Za-z0-9.-]+\\.[A-Za-z]{2,})[^0-9a-fA-F]{0,4}([0-9a-fA-F-]{32,36})[^0-9a-fA-F]{0,4}playlist\\.m3u8',
    '([A-Za-z0-9.-]+\\.[A-Za-z]{2,})[^0-9a-fA-F]{0,4}([0-9a-fA-F-]{32,36})[^0-9a-fA-F]{0,4}seek',
  ],
  hostGroup: 1,
  uuidGroup: 2,
  masterUrlTemplate: 'https://{host}/{uuid}/playlist.m3u8',
  sprite: Object.freeze({
    enabled: true,
    anchor: 'pic_num',
    window: 700,
    frameCountKey: 'pic_num',
    widthKey: 'width',
    heightKey: 'height',
    colsKey: 'col',
    rowsKey: 'row',
    urlTemplate: 'https://{host}/{uuid}/seek/_{sheet}.jpg',
  }),
  refererMode: 'page-origin',
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
});

export function normalizePlayback(raw) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const patterns = Array.isArray(config.sourcePatterns) && config.sourcePatterns.length
    ? config.sourcePatterns.filter((entry) => typeof entry === 'string')
    : DEFAULT_PLAYBACK.sourcePatterns;
  const spriteRaw = config.sprite && typeof config.sprite === 'object' ? config.sprite : null;
  return {
    sourcePatterns: patterns.length ? patterns : DEFAULT_PLAYBACK.sourcePatterns,
    hostGroup: Number.isInteger(config.hostGroup) ? config.hostGroup : DEFAULT_PLAYBACK.hostGroup,
    uuidGroup: Number.isInteger(config.uuidGroup) ? config.uuidGroup : DEFAULT_PLAYBACK.uuidGroup,
    masterUrlTemplate:
      typeof config.masterUrlTemplate === 'string' && config.masterUrlTemplate
        ? config.masterUrlTemplate
        : DEFAULT_PLAYBACK.masterUrlTemplate,
    sprite: spriteRaw
      ? { ...DEFAULT_PLAYBACK.sprite, ...spriteRaw }
      : { ...DEFAULT_PLAYBACK.sprite },
    refererMode:
      typeof config.refererMode === 'string' ? config.refererMode : DEFAULT_PLAYBACK.refererMode,
    userAgent: typeof config.userAgent === 'string' && config.userAgent
      ? config.userAgent
      : DEFAULT_PLAYBACK.userAgent,
  };
}

export function playbackConfigOf(rule) {
  return normalizePlayback(rule && rule.playback);
}

export function ruleForUrl(rules, url) {
  const list = Array.isArray(rules) ? rules : [];
  return list.find((rule) => rule && Array.isArray(rule.matches) && rule.matches.length && isAllowed(url, rule.matches)) || null;
}

export function buildReferer(refererMode, pageUrl) {
  let origin = '';
  try {
    const parsed = new URL(pageUrl);
    origin = `${parsed.protocol}//${parsed.host}/`;
  } catch {
    origin = '';
  }
  if (refererMode === 'none') return '';
  if (refererMode === 'page-url') return pageUrl;
  return origin;
}

export function parseSprite(html, sprite) {
  if (!sprite || sprite.enabled === false) return null;
  const anchor = String(html).indexOf(String(sprite.anchor || ''));
  if (anchor < 0) return null;
  const windowSize = Math.max(1, Number(sprite.window) || 700);
  const region = String(html).substring(anchor, anchor + windowSize);
  const number = (key) => {
    const match = new RegExp(`${String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*(\\d+)`).exec(region);
    return match ? Number(match[1]) : 0;
  };
  const frameCount = number(sprite.frameCountKey || 'pic_num');
  const width = number(sprite.widthKey || 'width');
  const height = number(sprite.heightKey || 'height');
  const cols = number(sprite.colsKey || 'col');
  const rows = number(sprite.rowsKey || 'row');
  if (frameCount <= 0 || width <= 0 || height <= 0 || cols <= 0 || rows <= 0) return null;
  return { frameCount, width, height, cols, rows };
}

export function pageTitleOf(html) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  if (!match) return '';
  return match[1]
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** 直接用 m3u8 地址打开时不需要解析页面。 */
export function isDirectStream(url) {
  try {
    const parsed = new URL(String(url));
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && /\.m3u8?$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * pageUrl 是收藏的原网页地址，html 是它的页面源码，rules 是扩展里导入的解析规则。
 * 解析失败时抛 Error，message 直接给播放器展示/复制。
 */
export function resolveStreamFromHtml(pageUrl, html, rules) {
  const source = String(html || '');
  if (!source.trim()) throw new Error('页面内容为空');

  const rule = ruleForUrl(rules, pageUrl);
  const config = playbackConfigOf(rule);
  const pageHost = (() => {
    try {
      return new URL(pageUrl).hostname;
    } catch {
      return '';
    }
  })();

  let host = '';
  let uuid = '';
  for (const pattern of config.sourcePatterns) {
    let regex;
    try {
      regex = new RegExp(pattern);
    } catch {
      continue;
    }
    const match = regex.exec(source);
    if (!match) continue;
    host = (match[config.hostGroup] || '').trim();
    uuid = (match[config.uuidGroup] || '').trim();
    if (host && uuid) break;
    host = '';
    uuid = '';
  }
  if (!host || !uuid) {
    throw new Error(
      `页面上没找到视频源（${pageHost || '未知站点'}）。也可能站点改版了，试试导入新的解析规则。`,
    );
  }

  const masterUrl = config.masterUrlTemplate
    .replace(/\{host\}/g, host)
    .replace(/\{uuid\}/g, uuid);
  const sprite = parseSprite(source, config.sprite);
  const spriteUrlTemplate = sprite
    ? String(config.sprite.urlTemplate || '')
        .replace(/\{host\}/g, host)
        .replace(/\{uuid\}/g, uuid)
    : '';

  return {
    pageUrl,
    masterUrl,
    referer: buildReferer(config.refererMode, pageUrl),
    userAgent: config.userAgent,
    title: pageTitleOf(source),
    ruleId: rule ? rule.id || '' : 'default',
    sprite,
    spriteUrlTemplate,
  };
}

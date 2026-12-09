// 网页播放器解析链路自测：node tools/test-resolve.mjs
// 用假页面 HTML 验证通用兜底、自定义 playback 规则、Referer 和雪碧图参数。

import assert from 'node:assert/strict';
import {
  buildReferer,
  isDirectStream,
  normalizePlayback,
  resolveStreamFromHtml,
  ruleForUrl,
} from '../shared/stream-resolve.js';

const PAGE = 'https://site.example/watch/abc-123';
const UUID = '12345678-1234-1234-1234-123456789abc';
const HTML = `
<html><title>作品  ABC-123</title><body>
<script>window.playinfo={host:"cdn.example.com", id:"${UUID}", pic_num:120, width:160, height:90, col:5, row:4};</script>
<a href="https://cdn.example.com/${UUID}/playlist.m3u8">play</a>
</body></html>`;

// 没写 playback 的旧规则也能用（通用兜底）
{
  const rules = [{ id: 'site', matches: ['site.example'], fields: [] }];
  const result = resolveStreamFromHtml(PAGE, HTML, rules);
  assert.equal(result.masterUrl, `https://cdn.example.com/${UUID}/playlist.m3u8`);
  assert.equal(result.referer, 'https://site.example/');
  assert.equal(result.title, '作品 ABC-123');
  assert.deepEqual(result.sprite, { frameCount: 120, width: 160, height: 90, cols: 5, rows: 4 });
  assert.equal(
    result.spriteUrlTemplate,
    `https://cdn.example.com/${UUID}/seek/_{sheet}.jpg`,
  );
  assert.equal(result.ruleId, 'site');
}

// 自定义 playback 优先于兜底
{
  const rules = [
    {
      id: 'custom',
      matches: ['site.example'],
      fields: [],
      playback: {
        sourcePatterns: ['videoUrl\\s*=\\s*"https://([^"]+/stream)/([a-z0-9]+)"'],
        hostGroup: 1,
        uuidGroup: 2,
        masterUrlTemplate: 'https://{host}/{uuid}/index.m3u8',
        refererMode: 'page-url',
        sprite: { enabled: false },
      },
    },
  ];
  const result = resolveStreamFromHtml(
    PAGE,
    '<title>custom</title><script>videoUrl="https://other.example/stream/abcdef";</script>',
    rules,
  );
  assert.equal(result.masterUrl, 'https://other.example/stream/abcdef/index.m3u8');
  assert.equal(result.referer, PAGE);
  assert.equal(result.sprite, null);
  assert.equal(result.ruleId, 'custom');
}

// 直链、Referer 模式、规则匹配
{
  assert.equal(isDirectStream('https://cdn.example.com/a.m3u8?token=1'), true);
  assert.equal(isDirectStream(PAGE), false);
  assert.equal(buildReferer('none', PAGE), '');
  assert.equal(buildReferer('page-url', PAGE), PAGE);
  assert.deepEqual(normalizePlayback(null).sourcePatterns.length, 2);
  assert.equal(ruleForUrl([{ id: 'x', matches: ['site.example'] }], PAGE).id, 'x');
  assert.equal(ruleForUrl([], PAGE), null);
}

// 页面找不到地址时给出可读错误
{
  assert.throws(
    () => resolveStreamFromHtml(PAGE, '<html><body>no stream</body></html>', []),
    /页面上没找到视频源/,
  );
}

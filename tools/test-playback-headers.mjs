import assert from 'node:assert/strict';
import { buildPlaybackHeaderRule } from '../background/playback-headers.js';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`FAIL - ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

test('改写 Referer 与 UA，并限定到播放器标签页', () => {
  const rule = buildPlaybackHeaderRule({
    ruleId: 300123,
    requestHost: 'c.surrit.com',
    referer: 'https://missav.live/dm26/cn/gvg-046',
    userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
    tabId: 123,
  });
  assert.equal(rule.id, 300123);
  assert.equal(rule.action.type, 'modifyHeaders');
  assert.deepEqual(rule.action.requestHeaders, [
    { header: 'Referer', operation: 'set', value: 'https://missav.live/dm26/cn/gvg-046' },
    { header: 'User-Agent', operation: 'set', value: 'Mozilla/5.0 Chrome/131.0.0.0' },
  ]);
  assert.deepEqual(rule.condition.requestDomains, ['c.surrit.com']);
  assert.deepEqual(rule.condition.tabIds, [123]);
  assert.deepEqual(rule.condition.resourceTypes, ['xmlhttprequest', 'media', 'other']);
});

test('没有 UA 时只带 Referer', () => {
  const rule = buildPlaybackHeaderRule({
    ruleId: 1,
    requestHost: 'cdn.example.com',
    referer: 'https://site.example/watch',
    userAgent: '',
    tabId: 0,
  });
  assert.equal(rule.action.requestHeaders.length, 1);
  assert.equal(rule.action.requestHeaders[0].header, 'Referer');
  assert.ok(!('tabIds' in rule.condition));
});

test('没有可改写的头时不生成规则', () => {
  const rule = buildPlaybackHeaderRule({
    ruleId: 1,
    requestHost: 'cdn.example.com',
    referer: '',
    userAgent: '',
    tabId: 1,
  });
  assert.equal(rule, null);
});

test('没有请求域名时不生成规则', () => {
  const rule = buildPlaybackHeaderRule({
    ruleId: 1,
    requestHost: '',
    referer: 'https://site.example/watch',
    userAgent: '',
    tabId: 1,
  });
  assert.equal(rule, null);
});

console.log(`${passed} tests passed`);

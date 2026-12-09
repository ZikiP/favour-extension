import assert from 'node:assert/strict';
import { buildQualityOptions, qualityLabel } from '../player-quality.js';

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

test('按分辨率倒序生成档位', () => {
  const options = buildQualityOptions([
    { height: 480, bitrate: 800000 },
    { height: 1080, bitrate: 4000000 },
    { height: 720, bitrate: 1400000 },
  ]);
  assert.deepEqual(options.map((o) => o.label), ['1080p', '720p', '480p']);
  assert.deepEqual(options.map((o) => o.index), [1, 2, 0]);
});

test('同分辨率保留码率最高的那条', () => {
  const options = buildQualityOptions([
    { height: 720, bitrate: 1000000 },
    { height: 720, bitrate: 1800000 },
    { height: 1080, bitrate: 4000000 },
  ]);
  assert.equal(options.length, 2);
  const sevenTwenty = options.find((o) => o.height === 720);
  assert.equal(sevenTwenty.bitrate, 1800000);
  assert.equal(sevenTwenty.index, 1);
});

test('没有高度时按码位顺序兜底', () => {
  const options = buildQualityOptions([{}, { bitrate: 500000 }]);
  assert.deepEqual(options.map((o) => o.label), ['档位 2', '档位 1']);
});

test('空列表与自动标签', () => {
  assert.deepEqual(buildQualityOptions(null), []);
  assert.deepEqual(buildQualityOptions([]), []);
  assert.equal(qualityLabel(null), '自动');
  assert.equal(qualityLabel({ label: '480p' }), '480p');
});

console.log(`${passed} tests passed`);

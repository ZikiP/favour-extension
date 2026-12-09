// 高光记录自测：node tools/test-highlights.mjs
// 同一作品的不同版本用同一个 workKey，记录只保留一条。

import assert from 'node:assert/strict';
import {
  deleteHighlight,
  getHighlight,
  parseHighlightMap,
  setHighlight,
} from '../player-highlights.js';

function fakeStore() {
  const data = {};
  return {
    data,
    async get(key) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(patch) {
      Object.assign(data, patch);
    },
  };
}

{
  const store = fakeStore();
  const work = 'ABC-123';
  assert.equal(await getHighlight(work, store), 0);

  const saved = await setHighlight(work, 134.567, store);
  assert.equal(saved, 134.57);
  assert.equal(await getHighlight(work, store), 134.57);

  // 同一作品再记一次会覆盖，不会留下多条
  await setHighlight(work, 200, store);
  assert.equal(await getHighlight(work, store), 200);
  assert.deepEqual(Object.keys(store.data.highlights), [work]);

  // 不同作品互不影响
  await setHighlight('XYZ-9', 12.5, store);
  assert.equal(await getHighlight(work, store), 200);
  assert.equal(await getHighlight('XYZ-9', store), 12.5);

  await deleteHighlight(work, store);
  assert.equal(await getHighlight(work, store), 0);
  assert.equal(await getHighlight('XYZ-9', store), 12.5);
}

{
  assert.deepEqual(parseHighlightMap(null), {});
  assert.deepEqual(parseHighlightMap({ a: -1, b: 'x', c: '42.126' }), { c: 42.13 });
  const store = fakeStore();
  assert.equal(await setHighlight('A', 0, store), 0);
  assert.equal(await setHighlight('', 10, store), 0);
  assert.deepEqual(store.data, {});
}

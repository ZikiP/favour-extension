// 高光记录与跨设备同步自测：node tools/test-highlights.mjs
// 同一作品的不同版本共用一条；远端/本地按 clientUpdatedAt 裁决。

import assert from 'node:assert/strict';
import {
  deleteHighlight,
  getHighlight,
  getHighlightRecord,
  highlightKey,
  parseHighlightMap,
  pullHighlight,
  pushHighlight,
  reconcileHighlight,
  setHighlight,
} from '../player-highlights.js';

function fakeStore(extra = {}) {
  const data = { ...extra };
  return {
    data,
    async get(key) {
      if (key === null || key === undefined) return { ...data };
      return key in data ? { [key]: data[key] } : {};
    },
    async set(patch) {
      Object.assign(data, patch);
    },
  };
}

function response(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

{
  const store = fakeStore();
  const work = 'ABC-123';
  assert.equal(await getHighlight(work, store), 0);

  const saved = await setHighlight(work, 134.567, 1000, store);
  assert.deepEqual(saved, { at: 134.57, clientUpdatedAt: 1000 });
  assert.equal(await getHighlight(work, store), 134.57);

  await setHighlight(work, 200, 2000, store);
  assert.equal(await getHighlight(work, store), 200);
  assert.deepEqual(Object.keys(store.data.highlights), [work]);

  await setHighlight('XYZ-9', 12.5, 3000, store);
  assert.equal(await getHighlight(work, store), 200);
  assert.equal(await getHighlight('XYZ-9', store), 12.5);

  await deleteHighlight(work, 4000, store);
  assert.equal(await getHighlight(work, store), 0);
  assert.deepEqual(await getHighlightRecord(work, store), { at: 0, clientUpdatedAt: 4000 });
  assert.equal(await getHighlight('XYZ-9', store), 12.5);
}

{
  assert.deepEqual(parseHighlightMap(null), {});
  assert.deepEqual(parseHighlightMap({ a: -1, b: 'x', c: '42.126' }), {
    c: { at: 42.13, clientUpdatedAt: 0 },
  });
  assert.deepEqual(parseHighlightMap({ old: 12.345 }), { old: { at: 12.35, clientUpdatedAt: 0 } });
  const store = fakeStore();
  assert.equal(await setHighlight('A', 0, 1, store), null);
  assert.equal(await setHighlight('', 10, 1, store), null);
  assert.deepEqual(store.data, {});
}

{
  const key = await highlightKey('ABC-123');
  assert.match(key, /^[a-f0-9]{24}$/);
  assert.equal(key, await highlightKey('ABC-123'));
  assert.notEqual(key, await highlightKey('ABC-124'));

  const store = fakeStore({
    syncTargets: [{ id: 'hub', name: 'hub', url: 'https://hub.example', token: 'token' }],
  });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return response({ ok: true });
  };
  const pushed = await pushHighlight('ABC-123', 88.5, 1234, { store, fetchImpl });
  assert.deepEqual(pushed, { ok: 1, failed: 0, total: 1 });
  assert.equal(calls[0].url, `https://hub.example/api/highlights/${key}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), { at: 88.5, clientUpdatedAt: 1234 });
}

{
  const store = fakeStore({
    syncTargets: [{ id: 'hub', name: 'hub', url: 'https://hub.example', token: 'token' }],
  });
  const fetchImpl = async () => response({ at: 77.25, clientUpdatedAt: 9000 });
  const remote = await pullHighlight('ABC-123', { store, fetchImpl });
  assert.deepEqual(remote, { at: 77.25, clientUpdatedAt: 9000 });

  // 远端更新 → 覆盖本地
  await setHighlight('ABC-123', 10, 1000, store);
  const applied = await reconcileHighlight('ABC-123', { store, fetchImpl });
  assert.deepEqual(applied, { at: 77.25, clientUpdatedAt: 9000 });
  assert.equal(await getHighlight('ABC-123', store), 77.25);

  // 本地更新 → 补传给服务端
  await setHighlight('ABC-123', 120, 10000, store);
  const pushed = [];
  await reconcileHighlight('ABC-123', {
    store,
    fetchImpl: async (url, init) => {
      pushed.push(JSON.parse(init.body));
      return response({ ok: true });
    },
  });
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0], { at: 120, clientUpdatedAt: 10000 });
}

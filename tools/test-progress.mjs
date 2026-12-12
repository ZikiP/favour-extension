// 续播进度与跨设备同步自测：node tools/test-progress.mjs
// 同一作品的不同版本共用一条；远端/本地按 clientUpdatedAt 裁决；position=0 表示清除。

import assert from 'node:assert/strict';
import {
  getProgressRecord,
  parseProgressMap,
  progressKey,
  pushProgress,
  pullProgress,
  reconcileProgress,
  setProgress,
} from '../player-progress.js';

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
  assert.equal(await getProgressRecord(work, store), null);

  const saved = await setProgress(work, 134.567, 1400, store);
  assert.equal(saved.position, 134.57);
  assert.equal(saved.duration, 1400);
  assert.ok(saved.clientUpdatedAt > 0);
  const got = await getProgressRecord(work, store);
  assert.equal(got.position, 134.57);

  // position=0 清除这条
  await setProgress(work, 0, 1400, store);
  assert.equal(await getProgressRecord(work, store), null);
}

{
  assert.deepEqual(parseProgressMap(null), {});
  assert.deepEqual(parseProgressMap({ a: -1, b: 'x' }), {});
  const parsed = parseProgressMap({ c: { position: '42.126', duration: 100, clientUpdatedAt: 5 } });
  assert.equal(parsed.c.position, 42.13);
  assert.equal(parsed.c.duration, 100);
  assert.equal(await setProgress('', 10, 100, fakeStore()), null);
}

{
  const key = await progressKey('ABC-123');
  assert.match(key, /^[a-f0-9]{24}$/);
  assert.equal(key, await progressKey('ABC-123'));
  assert.notEqual(key, await progressKey('ABC-456'));

  const store = fakeStore({
    syncTargets: [{ id: 'hub', name: 'hub', url: 'https://hub.example', token: 'token' }],
  });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return response({ ok: true });
  };
  const pushed = await pushProgress('ABC-123', 88.5, 1400, { store, fetchImpl, clientUpdatedAt: 1234 });
  assert.deepEqual(pushed, { ok: 1, failed: 0, total: 1 });
  assert.equal(calls[0].url, `https://hub.example/api/progress/${key}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    position: 88.5,
    duration: 1400,
    clientUpdatedAt: 1234,
  });
}

{
  const store = fakeStore({
    syncTargets: [{ id: 'hub', name: 'hub', url: 'https://hub.example', token: 'token' }],
  });
  const newStamp = Date.now() + 1000;
  const fetchImpl = async () => response({ position: 77.25, duration: 1400, clientUpdatedAt: newStamp });
  const remote = await pullProgress('ABC-123', { store, fetchImpl });
  assert.deepEqual(remote, { position: 77.25, duration: 1400, clientUpdatedAt: newStamp });

  // 远端更新 → 覆盖本地
  await setProgress('ABC-123', 10, 1400, store);
  const applied = await reconcileProgress('ABC-123', { store, fetchImpl });
  assert.equal(applied.position, 77.25);
  assert.equal((await getProgressRecord('ABC-123', store)).position, 77.25);

  // 远端清除标记 → 本地也清掉
  const clearFetch = async () => response({ position: 0, duration: 1400, clientUpdatedAt: newStamp + 1000 });
  await reconcileProgress('ABC-123', { store, fetchImpl: clearFetch });
  assert.equal(await getProgressRecord('ABC-123', store), null);
}

{
  // 本地更新 → 补传给服务端
  const store = fakeStore({
    syncTargets: [{ id: 'hub', name: 'hub', url: 'https://hub.example', token: 'token' }],
  });
  await setProgress('ABC-123', 120, 1400, store);
  const record = await getProgressRecord('ABC-123', store);
  const pushed = [];
  await reconcileProgress('ABC-123', {
    store,
    fetchImpl: async (url, init) => {
      pushed.push(JSON.parse(init.body));
      return response({ ok: true });
    },
  });
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0], {
    position: 120,
    duration: 1400,
    clientUpdatedAt: record.clientUpdatedAt,
  });
}

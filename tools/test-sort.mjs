// 排序与播放次数同步自测：node tools/test-sort.mjs
//
// 验证发行时间/播放次数排序口径，以及增量 PATCH 的多目标聚合与拉取。

import assert from 'node:assert/strict';

// groups.js → store.js → dom.js 在模块顶层查 DOM，先放最小替身再动态导入
const stub = new Proxy({}, {
  get: (_, key) => {
    if (key === 'classList') return { add() {}, remove() {}, toggle() {}, contains: () => false };
    if (key === 'style' || key === 'dataset') return {};
    if (key === 'value' || key === 'textContent') return '';
    return () => stub;
  },
  set: () => true,
});
globalThis.document = {
  querySelector: () => stub,
  querySelectorAll: () => [],
  createElement: () => stub,
  body: stub,
};
globalThis.chrome = {
  storage: {
    local: {
      get: async () => ({}),
      set: async () => {},
      remove: async () => {},
    },
    session: {
      get: async () => ({}),
    },
  },
};

const { sortGroups } = await import('../manager/groups.js');
const { pushPlayCounts, pullPlayCounts } = await import('../background/phone-sync.js');

const group = (id, createdAt, releaseDate = '', openCount = 0) => ({
  key: id,
  createdAt,
  releaseDate,
  openCount,
});

// ---- 发行时间排序：有日期的降序，无日期沉底 ----
{
  const groups = [
    group('none-old', 100),
    group('2023', 200, '2023-01-01'),
    group('2025', 50, '2025-06-01'),
    group('none-new', 300),
  ];
  assert.deepEqual(
    sortGroups(groups, 'released').map((g) => g.key),
    ['2025', '2023', 'none-new', 'none-old'],
  );
}

// ---- 播放次数排序：降序，相同按收录时间 ----
{
  const groups = [
    group('a', 300, '', 2),
    group('b', 100, '', 5),
    group('c', 200, '', 5),
  ];
  assert.deepEqual(
    sortGroups(groups, 'plays').map((g) => g.key),
    ['c', 'b', 'a'],
  );
}

// ---- 增量推送：所有目标成功才出队 ----
{
  const targets = [
    { id: 'a', name: '手机', url: 'http://127.0.0.1:8789', token: 't1' },
    { id: 'b', name: '平板', url: 'http://127.0.0.1:8790', token: 't2' },
  ];
  const seen = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(options.method, 'PATCH');
    assert.ok(url.endsWith('/api/items/open-count'));
    seen.push(`${url}:${body.id}:${body.delta}`);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const result = await pushPlayCounts(
    targets,
    { 'item-1': 2, 'item-2': 1 },
    { fetchImpl },
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.syncedIds.sort(), ['item-1', 'item-2']);
  assert.equal(seen.length, 4);

  // 一个目标失败时该条目不出队，另一条目正常出队
  const flaky = async (url, options) => {
    const { id } = JSON.parse(options.body);
    if (id === 'item-1' && url.includes('8790')) {
      return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const partial = await pushPlayCounts(targets, { 'item-1': 1, 'item-2': 1 }, { fetchImpl: flaky });
  assert.equal(partial.ok, false);
  assert.deepEqual(partial.syncedIds, ['item-2']);
  assert.ok(partial.error.includes('平板'));
}

// ---- 拉取：取各目标的最大值，干净模式空列表不改动 ----
{
  const target = { id: 'a', name: '手机', url: 'http://127.0.0.1:8789', token: 't' };
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      items: [
        { id: '1', openCount: 3 },
        { id: '2', openCount: 0 },
      ],
    }),
  });
  const result = await pullPlayCounts([target], { fetchImpl });
  assert.equal(result.ok, true);
  assert.deepEqual(result.counts, { 1: 3, 2: 0 });

  const clean = await pullPlayCounts([target], {
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) }),
  });
  assert.deepEqual(clean.counts, {});
}

console.log('sort / play-count tests passed');

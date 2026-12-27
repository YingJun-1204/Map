import assert from 'node:assert/strict';
import test from 'node:test';
import { routeChanges, applyRouteChanges, newestFirst, numberRoute, upsertSorted } from '../client/src/footprints.js';

test('插入、改日期和同日编辑都保留日期和 ID 倒序', () => {
  let list = [];
  for (const [id, visitDate] of [
    [1, '2026-05-01'], [3, '2026-05-01'], [2, '2026-04-10'],
    [4, '2026-06-02'], [2, '2026-05-01'], [3, '2026-05-01'],
  ]) {
    const fp = { id, visitDate };
    const previous = Object.freeze(list);
    list = upsertSorted(previous, fp);
    assert.deepEqual(list, [...previous.filter((item) => item.id !== id), fp].sort(newestFirst));
  }
  assert.deepEqual(list.map((f) => f.id), [4, 3, 2, 1]);
  assert.deepEqual([...numberRoute(list.slice().reverse(), new Set([4, 1, 3]))], [[1, 1], [3, 2], [4, 3]]);
});

test('千站全选只遍历一次，单站变化保留其他记录引用', () => {
  const ordered = Array.from({ length: 1000 }, (_, i) => Object.freeze({ id: i + 1, inRoute: true }));
  const ids = new Set(ordered.map((f) => f.id));
  let visits = 0;
  function* iterate() {
    for (const item of ordered) {
      visits++;
      yield item;
    }
  }
  assert.equal(numberRoute(iterate(), ids).get(1000), 1000);
  assert.equal(visits, ordered.length);
  assert.equal(applyRouteChanges(ordered, routeChanges(ordered, ids, {})), ordered);
  ids.delete(500);
  const next = applyRouteChanges(ordered, routeChanges(ordered, ids, {}));
  assert.equal(next[499].inRoute, false);
  assert.equal(next.filter((item, i) => item !== ordered[i]).length, 1);
  assert.equal(numberRoute(next, ids).get(501), 500);
  assert.equal(numberRoute(next, new Set()).size, 0);
});

test('五千站增量只写修改过的路段，不更改后加入的站点', () => {
  const list = Array.from({ length: 5000 }, (_, i) => ({ id: i+1, revision: 7, inRoute: true }));
  const ids = new Set(list.map(f => f.id));
  const diff = routeChanges(list, ids, { 8: 'train' });
  assert.deepEqual(diff, [{ id: 8, revision: 7, inRoute: true, routeMode: 'train' }]);
  const extra = {id: 5001, revision: 1, inRoute:true};
  const result = applyRouteChanges([...list, extra], diff, 'now');
  assert.equal(result[7].revision,8);
  assert.equal(result.at(-1),extra);
  assert.equal(routeChanges(list, new Set(), {}).length,5000);
});

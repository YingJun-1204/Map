import test from 'node:test';
import assert from 'node:assert/strict';
import { clusterPhotos } from '../client/src/exifImport.js';

const photo = (id, hour = 0, lat = 30, lng = 120, dateStr = '2026-01-01') => ({
  id, hasGps: true, lat, lng, dateStr, hasTime: hour != null,
  time: hour == null ? null : Date.parse(dateStr) + hour * 3600000,
});

test('同地多次到访按拍摄日和六小时范围分开，未知时间单独分组', () => {
  const groups = clusterPhotos([photo(1), photo(2, 6), photo(3, 7), photo(4, 23),
    photo(5, 0, 30, 120, '2026-01-02'), photo(6, null), photo(7, null),
    photo(8, 0, 30, 120, '2024-01-01'), { id: 9, hasGps: false }]);
  assert.deepEqual(groups.map(g => g.photos.map(p => p.id)).sort(), [[1, 2], [3], [4], [5], [6, 7], [8]]);
  assert.equal(new Set(groups.map(g => g.id)).size, 6);
});

test('相邻照片不能串成超出 1.5 km 的足迹', () => {
  for (const latitudes of [[30, 30.011, 30.022], [30.011, 30, 30.022]]) {
    const groups = clusterPhotos(latitudes.map((lat, i) => photo(i, i, lat)));
    assert.equal(groups.length, 2);
    assert.ok(groups.every(g => g.spanMeters <= 1500));
  }
});

test('跨日期变更线取正确中心，大相册不丢照片', () => {
  const groups = clusterPhotos(Array.from({ length: 1000 }, (_, i) => photo(i, 0, 1, i % 2 ? 179.999 : -179.999)));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 1000);
  assert.ok(Math.abs(groups[0].lng) > 179.99);
});

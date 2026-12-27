import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { registerTileCache } from '../server/src/tile-cache.js';

const express = createRequire(new URL('../server/package.json', import.meta.url))('express');
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const tile = (headers = {}) => new Response(image, { headers: { 'content-type': 'image/png', ...headers } });
const vector = '/tiles/vector/3/6/3';
const satellite = '/tiles/satellite/3/6/3';

async function fixture(t, limit = 2048) {
  const app = express();
  const state = { online: true, calls: [], download: () => tile() };
  const close = registerTileCache(app, {
    file: ':memory:', limit, online: () => state.online,
    fetchTile(url, opts) {
      state.calls.push(url);
      assert.equal(opts.credentials, 'omit');
      assert.equal(opts.redirect, 'error');
      return state.download();
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); close(); });
  state.get = (path, method = 'GET') =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/local' + path, { method });
  state.stats = async () => (await state.get('/tile-cache')).json();
  return state;
}

test('只访问已知底图，按图层区分，重试复用同一瓦片，超过配额淘汰旧瓦片', async t => {
  const s = await fixture(t, image.length);
  for (const path of ['/tiles/other/3/1/1', '/tiles/vector/3/8/0', '/tiles/satellite/19/0/1', vector + '?retry=9']) {
    assert.equal((await s.get(path)).status, 400);
  }
  assert.equal(s.calls.length, 0);
  assert.equal((await s.get(vector)).status, 200);
  await s.get(vector + '?retry=2');
  assert.equal(s.calls.length, 1);
  await s.get(satellite);
  assert.match(s.calls[0], /^https:\/\/webrd0[1-4]\.is\.autonavi\.com\//);
  assert.match(s.calls[1], /^https:\/\/webst0[1-4]\.is\.autonavi\.com\//);
  s.online = false;
  assert.equal((await s.get(vector)).status, 503);
  assert.deepEqual(Buffer.from(await (await s.get(satellite)).arrayBuffer()), image);
  assert.equal((await s.stats()).bytes, image.length);
});

test('过期上游响应仍可离线回看，禁止存储和无效响应不落盘', async t => {
  const s = await fixture(t);
  s.download = () => tile({ 'cache-control': 'no-store' });
  await s.get(vector);
  s.download = () => new Response('<html>', { headers: { 'content-type': 'image/png' } });
  assert.equal((await s.get(vector)).status, 502);
  assert.equal((await s.stats()).count, 0);
  s.download = () => tile({ 'cache-control': 'max-age=3600', age: '322481' });
  await s.get(vector);
  s.online = false;
  assert.equal((await s.get(vector)).status, 200);
  assert.equal((await s.stats()).count, 1);
});

test('并发请求合并，清空后在途结果不能回填缓存', async t => {
  const s = await fixture(t);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  s.download = () => { started.resolve(); return gate.promise; };
  const a = s.get(vector);
  const b = s.get(vector);
  await started.promise;
  await s.get('/tile-cache', 'DELETE');
  gate.resolve(tile());
  await Promise.all([a, b]);
  assert.equal(s.calls.length, 1);
  assert.equal((await s.stats()).count, 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { createPhotoPool, previewUrl } from '../client/src/photos.js';

const image = () => ({ removeAttribute(key) { delete this[key]; } });
const response = (data = 'abc') => new Response(data, { headers: { 'content-type': 'image/jpeg' } });

test('缺少独立缩略图时不下载原图', () => {
  assert.equal(previewUrl({ url: 'a', thumbUrl: 'a' }), '');
  assert.equal(previewUrl({ url: 'a' }), '');
  assert.equal(previewUrl({ url: 'a', thumbUrl: 'b' }), 'b');
});

test('并发复用，缩略图按最近使用顺序淘汰，原图在最后一个视图关闭后释放', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => response());
  const revoke = t.mock.method(URL, 'revokeObjectURL');
  const pool = createPhotoPool({ limit: 2, bytes: 6 });
  const a = image(), b = image();
  const one = pool.show(a, 'A', true);
  const two = pool.show(b, 'A', true);
  await settle();
  assert.ok(a.src && a.src === b.src);
  one();
  two();
  for (const key of ['B', 'A', 'C', 'A', 'B']) {
    const release = pool.show(a, key, true);
    await settle();
    release();
  }
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), ['A', 'B', 'C', 'B']);
  const closeHero = pool.show(a, 'original', false);
  const closeLightbox = pool.show(b, 'original', false);
  await settle();
  assert.equal(a.src, b.src);
  closeHero();
  assert.ok(b.src);
  closeLightbox();
  assert.equal(revoke.mock.callCount(), 3);
  pool.clear();
  assert.equal(revoke.mock.callCount(), 5);
});

test('超过字节预算的缩略图不留存', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => response());
  const pool = createPhotoPool({ bytes: 2 });
  for (let i = 0; i < 2; i++) {
    const release = pool.show(image(), 'big', true);
    await settle();
    release();
  }
  assert.equal(fetch.mock.callCount(), 2);
  pool.clear();
});

test('移出视口后取消排队，失效的同名请求即使晚到也不能覆盖新图片', async t => {
  const pending = [];
  t.mock.method(globalThis, 'fetch', (key, { signal }) =>
    new Promise(resolve => pending.push({ key, signal, resolve })));
  const pool = createPhotoPool({ concurrency: 1 });
  const a = image();
  pool.show(a, 'A', true);
  pool.show(image(), 'B', true)();
  assert.equal(pending.length, 1);
  pool.clear();
  assert.ok(pending[0].signal.aborted);
  pool.show(a, 'A', true);
  pending[0].resolve(response('old'));
  await settle();
  assert.equal(a.src, undefined);
  assert.equal(pending[1].key, 'A');
  pending[1].resolve(response('new'));
  await settle();
  assert.ok(a.src);
  pool.forget('A');
  assert.equal(a.src, undefined);
  pool.clear();
});

test('失败响应不缓存，401 清空当前账号的其他照片', async t => {
  const replies = [new Response(null, { status: 404 }), response(), new Response(null, { status: 401 })];
  t.mock.method(globalThis, 'fetch', async () => replies.shift());
  const pool = createPhotoPool({ unauthorized: () => pool.clear() });
  const a = image();
  pool.show(a, 'A', true);
  await settle();
  assert.equal(a.src, undefined);
  pool.show(a, 'A', true);
  await settle();
  assert.ok(a.src);
  pool.show(image(), 'B', true);
  await settle();
  assert.equal(a.src, undefined);
});

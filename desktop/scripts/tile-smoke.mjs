// 实机双启动。第二次仅给测试程序阻断高德域名，系统网络和真实用户数据均不受影响。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { closeTestApp } from './close-test-app.mjs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manji-tiles-'));
const exe = process.env.MANJI_SMOKE_EXE;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = 9426;

async function launch(offline) {
  const args = offline ? ['--no-proxy-server', '--host-resolver-rules=MAP *.is.autonavi.com ~NOTFOUND'] : [];
  if (!exe) args.push('.');
  const child = spawn(exe || electronPath, args, {
    cwd: dir, stdio: 'ignore',
    env: { ...process.env, MANJI_TEST_NO_TRAY: '1', MANJI_DATA_DIR: root, MANJI_DISABLE_UPDATE: '1', MANJI_DEBUG_PORT: String(port) },
  });
  const exited = once(child, 'exit');
  let ws;
  try {
    let page;
    for (let i = 0; i < 100 && !page; i++) {
      await sleep(200);
      try {
        const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
        page = targets.find(t => t.type === 'page' && t.url.startsWith('http://127.0.0.1:'));
      } catch { /* 等待调试端口 */ }
    }
    assert.ok(page, '未发现桌面窗口');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await once(ws, 'open');
    let seq = 0;
    const evaluate = expression => new Promise((resolve, reject) => {
      const id = ++seq;
      ws.onmessage = e => {
        const msg = JSON.parse(e.data);
        if (msg.id !== id) return;
        if (msg.error || msg.result.exceptionDetails) reject(new Error('页面检查失败 ' + expression));
        else resolve(msg.result.result.value);
      };
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    async function wait(expression) {
      for (let i = 0; i < 100; i++) {
        if (await evaluate(expression)) return;
        await sleep(200);
      }
      throw new Error('等待超时 ' + expression);
    }
    const stats = () => evaluate("fetch('/api/local/tile-cache').then(r=>r.json())");
    assert.equal((await fetch(new URL('/api/local/tile-cache', page.url))).status, 403);
    await wait("document.querySelector('.settings-btn')");
    for (const style of ['vector', 'satellite']) {
      if (style === 'satellite') await evaluate("document.querySelector('.map-tools .tool-btn').click()");
      await wait(`Array.from(document.querySelectorAll('.leaflet-tile-loaded[src*="/tiles/${style}/"]')).filter(e => e.naturalWidth > 0).length >= 8`);
      const info = await stats();
      assert.ok(info.bytes > 0 && info.bytes <= info.limit);
      console.log(offline ? '离线' : '在线', style, info);
    }
    if (offline) {
      const miss = await evaluate("fetch('/api/local/tiles/vector/18/100/200').then(r=>r.status)");
      assert.ok([502,503].includes(miss), '未缓存的瓦片不应联网成功');
      await evaluate("document.querySelector('.settings-btn').click()");
      await wait("document.querySelector('.cache-clear:not(:disabled)')");
      await evaluate("document.querySelector('.cache-clear').click()");
      assert.ok((await stats()).count > 0);
      await evaluate("document.querySelector('.cache-clear').click()");
      await wait("document.querySelector('.cache-clear:disabled') && document.querySelector('.settings-card').innerText.includes('已清空')");
      assert.equal((await stats()).count, 0);
      console.log('✓ 离线未命中、清空确认和统计正常');
    }
  } finally {
    await closeTestApp(child, ws);
    await exited;
    await sleep(650);
  }
}

try {
  await launch(false);
  // 强制过期，确保验证的是离线兜底而非尚在有效期内的普通命中。
  const db = new DatabaseSync(path.join(root, 'tile-cache.sqlite'));
  db.exec('UPDATE tiles SET expires=0');
  db.close();
  await launch(true);
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}

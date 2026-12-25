// 启动最新版「漫迹.exe」（独立演示数据目录），抓取桌面端真实总览（2880×1620）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const promoRoot = path.resolve(here, '..');
const repoRoot = path.resolve(promoRoot, '..');
const exePath = path.join(repoRoot, 'desktop', 'release', 'win-unpacked', '漫迹.exe');
const profileDir = path.join(promoRoot, '.work', 'desktop-profile');
const work = path.join(promoRoot, '.work', 'capture');
const debugPort = 9566;
const W = 1920; const H = 1080; const DSF = 1.5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(exePath, [], {
  cwd: path.dirname(exePath),
  env: { ...process.env, MANJI_DATA_DIR: profileDir, MANJI_DEBUG_PORT: String(debugPort), MANJI_DISABLE_UPDATE: '1', MANJI_DEVTOOLS: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', (d) => { logs += d.toString(); });
child.stderr.on('data', (d) => { logs += d.toString(); });

let ws;
try {
  let target = null;
  for (let i = 0; i < 120 && !target; i += 1) {
    await sleep(300);
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:'));
    } catch { /* waiting */ }
  }
  if (!target) throw new Error('漫迹.exe 调试目标未就绪: ' + logs.slice(-1000));
  console.log('target url', target.url);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.exception?.description || 'exception');
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error');
    return r.result.value;
  };
  const waitFor = async (expression, timeout = 30000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try { if (await evaluate(`!!(${expression})`)) return true; } catch { /* moving */ }
      await sleep(250);
    }
    throw new Error('等待超时: ' + expression);
  };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DSF, mobile: false });
  await waitFor("document.readyState === 'complete' && !!document.querySelector('.brand')");
  await send('Page.reload', { ignoreCache: true });
  await waitFor("document.readyState === 'complete' && !!document.querySelector('.brand') && !document.querySelector('.key-notice-card')");
  await sleep(1200);
  const state0 = await evaluate(`({pins: document.querySelectorAll('.fp-pin, .cluster-badge').length, tiles: document.querySelectorAll('.leaflet-tile-loaded').length, fog: document.querySelector('.fog-btn')?.textContent.trim(), route: !!document.querySelector('.route-tool'), text: document.querySelector('.top-actions')?.innerText.replace(/\\n/g,' | ')})`);
  console.log('state0', state0);
  if (!state0.pins) {
    // 可能是本地足迹册还没选中带数据的册子：等待或点击登录提示不存在
    await waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 15000).catch(() => {});
  }
  await waitFor("document.querySelectorAll('.leaflet-tile-loaded').length > 10", 30000);
  await sleep(3200);
  const state = await evaluate(`({pins: document.querySelectorAll('.fp-pin, .cluster-badge').length, tiles: document.querySelectorAll('.leaflet-tile-loaded').length, fog: document.querySelector('.fog-btn')?.textContent.trim(), top: document.querySelector('.top-actions')?.innerText.replace(/\\n/g,' | '), modal: document.querySelectorAll('.modal-mask').length})`);
  console.log('state', state);
  // 若首启弹出了本地引导/需关闭的浮层，关掉
  await evaluate(`(() => { const b = document.querySelector('.key-notice-card .close-btn, .key-notice-card button'); if (b) b.click(); return true; })()`);
  await sleep(400);
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const file = path.join(work, 'desktop-fog.png');
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  console.log('saved desktop-fog.png', fs.statSync(file).size);
  // 关闭迷雾，抓取清晰的桌面端全景（同一台真实桌面端、同一份数据）
  const fogOn = await evaluate("document.querySelector('.fog-btn')?.classList.contains('active') || document.querySelector('.fog-btn')?.getAttribute('aria-pressed') === 'true'");
  await evaluate("document.querySelector('.fog-btn').click(); true");
  await sleep(1300);
  const r2 = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const file2 = path.join(work, 'desktop-clean.png');
  fs.writeFileSync(file2, Buffer.from(r2.data, 'base64'));
  console.log('saved desktop-clean.png', fs.statSync(file2).size, 'fogOn was', fogOn);
  console.log('errors', errors.filter((e) => !/favicon|ERR_ABORTED|net::ERR_/.test(e)));
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  try {
    // 结束整个进程树，避免 Electron 子进程残留
    const { execFileSync } = await import('node:child_process');
    execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch { try { child.kill(); } catch { /* ignore */ } }
  await sleep(500);
}
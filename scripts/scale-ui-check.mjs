// 按地图尺度标点的界面自动化检查：启动隔离的临时 Web 服务（数据不落本地开发库）+ 无头 Edge
// 覆盖：城市尺度点地图（合肥）→ 按城市记录（表单回填 合肥 / 安徽省合肥市）
//      → 重新点地图 → 放大看精确位置 → 街道尺度记录（表单回填具体 POI / 地址）
// 依赖高德 Web 服务 Key（server/.env）；运行：node scripts/scale-ui-check.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, 'docs', 'screenshots');
fs.mkdirSync(shots, { recursive: true });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manji-scale-ui-'));
const dataDir = path.join(tmp, 'data');
const uploadsDir = path.join(tmp, 'uploads');
const PORT = 3101;
const DEBUG_PORT = 9334;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (label, obj) => console.log(`  ${label}: ${JSON.stringify(obj)}`);

const env = {
  ...process.env,
  PORT: String(PORT),
  HOST: '127.0.0.1',
  DATA_DIR: dataDir,
  UPLOADS_DIR: uploadsDir,
  EMAIL_TEST_SINK: path.join(tmp, 'sink.log'),
};
delete env.ALLOW_KEY_SETTINGS;

const seeded = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/seed.js'], {
  cwd: path.join(root, 'server'), env, encoding: 'utf8',
});
if (seeded.status !== 0) {
  console.error(seeded.stdout, seeded.stderr);
  process.exit(1);
}

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.js'], {
  cwd: path.join(root, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

let browser;
try {
  let healthy = false;
  for (let i = 0; i < 60 && !healthy; i += 1) {
    await sleep(250);
    try {
      const r = await fetch(`${BASE}/api/health`).then((x) => x.json());
      healthy = r.ok === true;
    } catch { /* 启动中 */ }
  }
  if (!healthy) throw new Error(`临时服务未就绪：${serverLog.slice(-1000)}`);

  browser = await launchBrowser({ width: 1440, height: 900, port: DEBUG_PORT });
  async function mouseClick(x, y) {
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  await browser.navigate(`${BASE}/`);
  await browser.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  const login = await browser.eval("fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'demo@example.com',password:'demo1234'})}).then(r=>r.json())");
  if (!login?.user) throw new Error('演示账号登录失败');
  await browser.reload();
  await browser.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 15000);
  await browser.waitFor("!!document.querySelector('.fab')", 8000);
  await sleep(900);

  // 城市尺度：缩放到 5.5 级（底图显示城市名称）
  await browser.eval("(() => { const el = document.querySelector('.zoom-range'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, '5.5'); el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()");
  await sleep(1300);
  const view = await browser.eval("({ w: innerWidth, h: innerHeight, zoom: Number(document.querySelector('.zoom-range').value) })");
  const world = 256 * 2 ** view.zoom;
  const project = (lng, lat) => {
    const sin = Math.sin((lat * Math.PI) / 180);
    return { x: ((lng + 180) / 360) * world, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world };
  };
  const center = project(105.5, 35.2);
  const hefei = project(117.2272, 31.8206);
  const x = view.w / 2 + (hefei.x - center.x);
  const y = view.h / 2 + (hefei.y - center.y);

  // 第一步：城市尺度直接记录
  await browser.click('.fab');
  await sleep(250);
  await mouseClick(x, y);
  await browser.waitFor("document.querySelector('.tmp-popup-map[data-scope=\"city\"]') && !document.querySelector('.tmp-popup')?.textContent?.includes('正在识别位置')", 15000);
  await sleep(350);
  const cityPopup = await browser.eval("(() => { const p = document.querySelector('.tmp-popup-map'); return { scope: p?.dataset.scope, title: p?.querySelector('.tmp-popup-title')?.textContent?.trim(), addr: p?.querySelector('.tmp-popup-addr')?.textContent?.trim(), hint: p?.querySelector('.tmp-popup-hint')?.textContent?.trim(), confirm: p?.querySelector('.tmp-popup-add')?.textContent?.trim(), refine: p?.querySelector('.tmp-popup-refine')?.textContent?.trim(), hintBar: document.querySelector('.hint-bar')?.textContent?.trim() }; })()");
  log('城市尺度弹窗', cityPopup);
  if (cityPopup.scope !== 'city' || cityPopup.title !== '合肥' || cityPopup.addr !== '安徽省合肥市' || cityPopup.confirm !== '按城市记录' || cityPopup.refine !== '放大看精确位置') {
    throw new Error(`城市尺度弹窗异常: ${JSON.stringify(cityPopup)}`);
  }
  await browser.screenshot(path.join(shots, '14-map-click-city.png'));
  await browser.click('.tmp-popup-add');
  await browser.waitFor("!!document.querySelector('.form-card')", 5000);
  await sleep(350);
  const cityForm = await browser.eval("(() => { const inputs = document.querySelectorAll('.form-card input[type=text]'); return { title: inputs[0]?.value, address: inputs[1]?.value }; })()");
  log('城市记录表单', cityForm);
  if (cityForm.title !== '合肥' || cityForm.address !== '安徽省合肥市') throw new Error(`城市记录表单预填异常: ${JSON.stringify(cityForm)}`);
  await browser.click('.form-card .modal-foot .ghost');
  await browser.waitFor("!document.querySelector('.form-card')", 3000);

  // 第二步：重新点地图 → 放大看精确位置 → 街道尺度记录
  await browser.click('.fab');
  await sleep(250);
  await mouseClick(x, y);
  await browser.waitFor("document.querySelector('.tmp-popup-map[data-scope=\"city\"]') && !document.querySelector('.tmp-popup')?.textContent?.includes('正在识别位置')", 15000);
  await browser.click('.tmp-popup-refine');
  await sleep(1500);
  const refined = await browser.eval("(() => { const p = document.querySelector('.tmp-popup-map'); return { zoom: Number(document.querySelector('.zoom-range').value), scope: p?.dataset.scope, title: p?.querySelector('.tmp-popup-title')?.textContent?.trim(), addr: p?.querySelector('.tmp-popup-addr')?.textContent?.trim(), hint: p?.querySelector('.tmp-popup-hint')?.textContent?.trim(), confirm: p?.querySelector('.tmp-popup-add')?.textContent?.trim(), refine: !!p?.querySelector('.tmp-popup-refine') }; })()");
  log('放大后的街道尺度弹窗', refined);
  if (refined.zoom < 13.9 || refined.scope !== 'street' || !refined.addr || refined.confirm !== '在这里添加足迹' || refined.refine) {
    throw new Error(`放大后的街道尺度异常: ${JSON.stringify(refined)}`);
  }
  await browser.screenshot(path.join(shots, '15-map-click-refined.png'));
  await browser.click('.tmp-popup-add');
  await browser.waitFor("!!document.querySelector('.form-card')", 5000);
  await sleep(350);
  const streetForm = await browser.eval("(() => { const inputs = document.querySelectorAll('.form-card input[type=text]'); return { title: inputs[0]?.value, address: inputs[1]?.value }; })()");
  log('街道记录表单', streetForm);
  if (!streetForm.title || !streetForm.address) throw new Error(`街道记录表单预填缺失: ${JSON.stringify(streetForm)}`);
  await browser.screenshot(path.join(shots, '16-map-click-form.png'));

  if (browser.errors.length) throw new Error(`页面控制台错误: ${browser.errors.join('; ')}`);
  console.log('✓ 按地图尺度标点全流程通过（城市直接记录 + 放大到街道后记录）');
} finally {
  if (browser) await browser.close();
  server.kill();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true });
}
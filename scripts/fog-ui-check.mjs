// 迷雾探索界面自动化检查：隔离临时服务 + 无头 Edge
// 覆盖：默认关闭 → 开启后点亮足迹 → 拖拽平移时画布与视口对齐 → 关闭 / 刷新保持关闭 → 再开 → 深色主题 → 飞行到单条足迹
// 运行：node scripts/fog-ui-check.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.MANJI_SHOTS_DIR || path.join(root, 'docs', 'screenshots');
fs.mkdirSync(shots, { recursive: true });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manji-fog-ui-'));
const PORT = 3105;
const DEBUG_PORT = 9338;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const env = {
  ...process.env,
  PORT: String(PORT),
  HOST: '127.0.0.1',
  DATA_DIR: path.join(tmp, 'data'),
  UPLOADS_DIR: path.join(tmp, 'uploads'),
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
  await browser.navigate(`${BASE}/`);
  await browser.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  // 全新配置不加载特效分包，不初始化画布。切换后再验证登录与刷新。
  const cold = await browser.eval(`({
    effects: document.querySelectorAll('.map-fog,.map-route,.fog-legend,.fog-btn.active,.route-main.active').length,
    chunks: performance.getEntriesByType('resource').filter(e => /fogLayer-|routeLayer-/.test(e.name)).length
  })`);
  if (cold.effects || cold.chunks) throw new Error('首屏提前加载图层 ' + JSON.stringify(cold));
  await browser.click('.fog-btn');
  await browser.waitFor("document.querySelector('canvas.map-fog')?.style.visibility === 'visible'");
  await browser.click('.route-main');
  console.log('✓ 冷启动默认关闭迷雾和连线，没有特效画布或分包下载');

  const login = await browser.eval("fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'demo@example.com',password:'demo1234'})}).then(r=>r.json())");
  if (!login?.user) throw new Error('演示账号登录失败');
  await browser.reload();
  await browser.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 15000);
  await browser.waitFor("document.querySelector('canvas.map-fog')?.style.visibility === 'visible'", 8000);
  await sleep(2800); // 等错峰点亮动画走完

  // 取画布角落一个像素的 RGBA：WebGL 画布用 readPixels（左下原点），2D 降级用 getImageData
  const readCorner = (x, y) => `(() => {
    const c = document.querySelector('canvas.map-fog');
    if (c.dataset.fogRenderer === 'webgl') {
      const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      const px = new Uint8Array(4);
      gl.readPixels(${x}, ${y}, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return [...px];
    }
    return [...c.getContext('2d').getImageData(${x}, ${y}, 1, 1).data];
  })()`;

  // 1. 开启态：画布有内容、图例为 11
  const onState = await browser.eval(`(() => {
    const c = document.querySelector('canvas.map-fog');
    return { vis: c.style.visibility, renderer: c.dataset.fogRenderer, corner: ${readCorner(8, 8)}, legend: document.querySelector('.fog-legend')?.textContent?.replace(/\\s+/g, ' ').trim(), pinned: !!document.querySelector('.fp-pin, .cluster-badge'), line: document.querySelector('canvas.map-route')?.style.visibility === 'visible' };
  })()`);
  if (onState.vis !== 'visible' || onState.corner[3] < 200 || !onState.legend?.includes('已点亮 11 处足迹') || !onState.line) {
    throw new Error(`开启态异常: ${JSON.stringify(onState)}`);
  }
  await browser.screenshot(path.join(shots, '22-fog-on.png'));
  console.log('✓ 登录后：迷雾点亮 11 处足迹，连线与标记浮在雾上');

  // 2. 拖拽平移：画布位移应为地图 pane 位移的相反数（画布钉在视口上）
  const drag = async (x1, y1, x2, y2, steps = 12) => {
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 });
    for (let i = 1; i <= steps; i += 1) {
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / steps, y: y1 + ((y2 - y1) * i) / steps, button: 'left', buttons: 1 });
      await sleep(16);
    }
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
  };
  await drag(900, 300, 760, 380);
  await sleep(600);
  const pan = await browser.eval("({ canvas: document.querySelector('canvas.map-fog').style.transform, pane: document.querySelector('.leaflet-map-pane').style.transform })");
  const num = (s) => ((s || '').match(/\(([^)]+)\)/)?.[1] || '').match(/-?\d+(\.\d+)?/g)?.map(Number) || [];
  const cv = num(pan.canvas);
  const pn = num(pan.pane);
  if (Math.abs(cv[0] + pn[0]) > 1 || Math.abs(cv[1] + pn[1]) > 1) throw new Error(`平移后画布未对齐视口: ${JSON.stringify(pan)}`);
  console.log('✓ 拖拽平移：画布始终与视口对齐');

  // 3. 关闭 → 隐藏、图例消失、写入 localStorage
  await browser.click('.fog-btn');
  await browser.waitFor("!document.querySelector('canvas.map-fog')", 5000);
  const offState = await browser.eval("({ legend: !!document.querySelector('.fog-legend'), stored: localStorage.getItem('shj-fog'), active: document.querySelector('.fog-btn').classList.contains('active') })");
  if (offState.legend || offState.stored !== '0' || offState.active) throw new Error(`关闭态异常: ${JSON.stringify(offState)}`);
  await browser.waitFor("!document.querySelector('.fog-legend')");
  await browser.screenshot(path.join(shots, '23-fog-off.png'));
  console.log('✓ 关闭迷雾：画布释放、图例收起、状态已持久化');

  // 4. 刷新后保持关闭 → 再打开恢复
  await browser.reload();
  await browser.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 15000);
  await sleep(1200);
  const reloadState = await browser.eval("({ vis: !!document.querySelector('canvas.map-fog'), active: document.querySelector('.fog-btn').classList.contains('active') })");
  if (reloadState.vis || reloadState.active) throw new Error(`刷新后未保持关闭: ${JSON.stringify(reloadState)}`);
  await browser.click('.fog-btn');
  await browser.waitFor("document.querySelector('canvas.map-fog')?.style.visibility === 'visible'", 5000);
  await sleep(2600); // 等重新开启后的错峰解锁动画走完，深色截图取稳定态
  console.log('✓ 刷新后保持关闭，再点恢复开启');

  // 5. 深色主题下重新绘制：通过界面切换主题，让 Vue 同步 :theme
  await browser.eval("[...document.querySelectorAll('.top-actions .nav-icon')].pop().click(); true");
  await sleep(1500);
  const darkState = await browser.eval(`({ dark: document.documentElement.classList.contains('dark'), vis: document.querySelector('canvas.map-fog').style.visibility, corner: ${readCorner(8, 8)} })`);
  if (!darkState.dark || darkState.vis !== 'visible' || darkState.corner[3] < 200) throw new Error(`深色主题迷雾异常: ${JSON.stringify(darkState)}`);
  await browser.screenshot(path.join(shots, '24-fog-dark.png'));
  console.log('✓ 深色主题：迷雾配色自动切换');

  // 6. 从足迹册飞行到单条足迹，雾中擦亮区域跟随
  await browser.click('.top-actions .nav-btn');
  await browser.waitFor("document.querySelector('.tl-card')", 6000);
  await browser.eval("(() => { const c=[...document.querySelectorAll('.tl-card')]; (c.find(x=>x.textContent.includes('黄山'))||c[0]).click(); return true; })()");
  await sleep(2600);
  const detailState = await browser.eval("({ detail: !!document.querySelector('.detail-panel'), vis: document.querySelector('canvas.map-fog').style.visibility, legend: !!document.querySelector('.fog-legend') })");
  if (!detailState.detail || detailState.vis !== 'visible') throw new Error(`飞行到足迹后异常: ${JSON.stringify(detailState)}`);
  console.log('✓ 飞行到黄山：近距离擦亮区域正常');

  // 构造 64 个中心点和一个偏远点，直接验证第 65 个足迹下方的像素。
  await browser.click('.route-main');
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const original = window.fetch;
    window.fetch = async (url, opts) => {
      const response = await original(url, opts);
      if (url !== '/api/footprints' || opts?.method !== 'GET') return response;
      const data = await response.json();
      data.footprints = Array.from({length:65}, (_, i) => ({
        ...data.footprints[0], photos: [], id: 65-i, lat: i === 64 ? 29 : 35.2, lng: i === 64 ? 135 : 105.5,
      }));
      return Response.json(data);
    };
    window.fogDraws = 0;
    for (const [proto, key] of [[WebGLRenderingContext.prototype, 'drawArrays'], [CanvasRenderingContext2D.prototype, 'clearRect']]) {
      const fn = proto[key];
      proto[key] = function(...args) {
        if (this.canvas.classList.contains('map-fog')) window.fogDraws++;
        return fn.apply(this, args);
      };
    }
  ` });
  await browser.reload();
  // 刷新后恢复上一站的近景，先验证视角，再把新的测试数据完整放入视口。
  await browser.waitFor("document.querySelector('.fog-legend b')?.textContent === '65' && +document.querySelector('.zoom-range').value >= 14 && window.fogDraws");
  await browser.click('.overview');
  await browser.waitFor("document.querySelector('.fp-marker') && +document.querySelector('.zoom-range').value < 10");
  await sleep(500);
  const point = await browser.eval(`(() => {
    const pin = document.querySelector('.fp-marker').getBoundingClientRect();
    const c = document.querySelector('.map-fog'), box = c.getBoundingClientRect();
    const x = (pin.x + 24 - box.x) * c.width / box.width;
    const y = (pin.y + 54 - box.y) * c.height / box.height;
    return {x:Math.round(x), y:Math.round(c.dataset.fogRenderer === 'webgl' ? c.height - y : y),
      width:c.width, height:c.height, renders:window.fogDraws};
  })()`);
  const pixel = await browser.eval(readCorner(point.x, point.y));
  if (point.x <= 0 || point.y <= 0 || point.x >= point.width || point.y >= point.height || pixel[3] > 100) {
    throw new Error('第 65 个点未点亮 ' + JSON.stringify({point, pixel}));
  }
  await sleep(400);
  if (await browser.eval('window.fogDraws') !== point.renders) throw new Error('减少动态效果后仍在重绘');
  console.log('✓ ' + onState.renderer + ' 第 65 个点已点亮，减少动态效果后停止连续绘制');
  await browser.click('.route-main');
  await browser.waitFor("document.querySelector('.route-play:not(:disabled)')");
  await browser.setViewport(320, 720, true);
  await browser.waitFor("document.querySelector('.map-tools').getBoundingClientRect().right <= innerWidth");
  console.log('✓ 320px 窄屏显示完整工具栏');

  // 模拟驱动不支持 WebGL，检验静态降级与开关回收。
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type.includes('webgl') ? null : get.call(this, type, ...args);
    };
  ` });
  await browser.reload();
  await browser.waitFor("document.querySelector('.map-fog')?.dataset.fogRenderer === '2d' && window.fogDraws");
  await browser.click('.fog-btn');
  await browser.waitFor("!document.querySelector('.map-fog')");
  await browser.click('[title="旅行统计"]');
  await browser.waitFor("document.querySelector('.medal-entry')");
  await browser.click('.medal-entry');
  await browser.waitFor("document.querySelector('.gb-canvas')?.dataset.globeRenderer === 'canvas2d'");
  console.log('✓ WebGL 不可用时迷雾与足迹徽章使用 Canvas 2D');
  if (browser.errors.length) throw new Error(`页面控制台错误: ${browser.errors.join('; ')}`);
  console.log('✓ 迷雾探索全流程通过');
} finally {
  if (browser) await browser.close();
  server.kill();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true });
}

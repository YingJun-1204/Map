// v4 抓取：默认「不开迷雾」的清晰地图素材
//  1) map-clear-bg.png   —— 完整清晰总览（隐藏界面 UI，保留真实足迹标记与连线），用于开篇圆蒙版揭示后的底图与品牌页
//  2) map-clear-close.png —— 以真实「黄山光明顶」足迹为画面中心的高清近景（隐藏界面 UI，保留足迹标记与连线），用于开场坐标特写
// 全部通过真实鼠标滚轮 / 拖拽交互完成取景，数据为仓库自带 demo 账号，不调用任何未公开接口。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../scripts/cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const promoRoot = path.resolve(here, '..');
const work = path.join(promoRoot, '.work', 'capture');
const ui = path.join(promoRoot, 'assets', 'ui');
fs.mkdirSync(work, { recursive: true });
const BASE = 'http://127.0.0.1:3101';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TITLES = ['西湖断桥残雪', '九寨沟五花海', '黄山光明顶', '外滩夜景', '宽窄巷子火锅', '故宫红墙', '西安城墙骑行', '洱海生态廊道', '鼓浪屿', '泰山日出', '漓江竹筏'];

const savePng = (name, data) => {
  const buf = Buffer.from(data, 'base64');
  fs.writeFileSync(path.join(work, name), buf);
  fs.writeFileSync(path.join(ui, name), buf);
  console.log(`  PNG ${name} ${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)} ${(buf.length / 1024).toFixed(0)}KB`);
};

// 隐藏产品界面 UI（顶栏 / 搜索 / 工具 / 图例 / 缩放控件），但保留地图上的真实足迹标记与连线
const HIDE_CHROME = `(() => {
  let st = document.querySelector('#promo-hide-ui');
  if (!st) { st = document.createElement('style'); st.id = 'promo-hide-ui'; document.head.appendChild(st); }
  st.textContent = 'header, nav, .topbar, .top-bar, .brand, .top-search, .top-actions, .fog-legend, .fog-btn, .map-tools, .fab-wrap, .zoom-slider, .side-tools, .zoom-panel, .zoom-ctl, .leaflet-control-container, .modal-mask, .auth-card, .welcome-card, .hero-card, .landing-card, .onboarding-wrap, .detail-panel, .detail-card, .place-detail, .timeline-drawer, .tl-drawer, .drawer, [class*="landing"], [class*="onboard"], [class*="welcome"], [class*="guide"], [class*="guest"], [class*="login"], [class*="hint"] { display: none !important; visibility: hidden !important; }';
  return true;
})()`;

const b = await launchBrowser({ width: 1920, height: 1080, port: 9568 });
const pinInfo = () => b.eval(`(() => [...document.querySelectorAll('.fp-pin')].map((e, i) => { const r = e.getBoundingClientRect(); return { i, text: (e.textContent || '').trim(), photo: e.classList.contains('has-photo'), cx: +(r.x + r.width / 2).toFixed(1), tipY: +(r.y + r.height).toFixed(1), cy: +(r.y + r.height / 2).toFixed(1) }; }))()`);
const waitTiles = async () => {
  await b.waitFor("document.querySelectorAll('.leaflet-tile-loaded').length > 8", 20000);
  await sleep(1200);
  // 等瓦片加载稳定（两次检查数量不再变化）
  let last = -1;
  for (let i = 0; i < 12; i += 1) {
    const n = await b.eval("document.querySelectorAll('.leaflet-tile-loaded').length - document.querySelectorAll('.leaflet-tile:not(.leaflet-tile-loaded)').length");
    if (n === last) break;
    last = n;
    await sleep(450);
  }
};
const drag = async (x0, y0, dx, dy, steps = 18) => {
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 });
  for (let i = 1; i <= steps; i += 1) {
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + dx * i / steps, y: y0 + dy * i / steps, button: 'left', buttons: 1 });
    await sleep(16);
  }
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x0 + dx, y: y0 + dy, button: 'left', clickCount: 1 });
  await sleep(900);
};

try {
  await b.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1.5, mobile: false });
  await b.navigate(`${BASE}/`);
  await b.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  await b.eval("localStorage.setItem('shj-theme','light'); localStorage.setItem('shj-fog','0'); localStorage.setItem('shj-route','1'); true");
  await b.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'demo@example.com',password:'demo1234'})}).then(r=>r.ok)`);
  await b.reload();
  await b.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 20000);
  await waitTiles();
  await sleep(1400);
  console.log('state:', await b.eval("({fog: localStorage.getItem('shj-fog'), route: localStorage.getItem('shj-route'), theme: localStorage.getItem('shj-theme'), pins: document.querySelectorAll('.fp-pin').length, clusters: document.querySelectorAll('.cluster-badge').length})"));

  // ---------- 1) 完整清晰总览（隐藏 UI） ----------
  await b.eval(HIDE_CHROME);
  await sleep(350);
  {
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('map-clear-bg.png', r.data);
  }
  // 记录此时各 pin 位置，供排查
  console.log('wide pins:', JSON.stringify(await pinInfo()));
  // 移除隐藏样式，继续真实交互
  await b.eval("document.querySelector('#promo-hide-ui')?.remove(); true");
  await sleep(200);

  // ---------- 2) 找到「黄山光明顶」：它在总览里与西湖、外滩聚成 3 点聚合徽章 ----------
  // 以聚合徽章为鼠标点做真实滚轮放大（Leaflet 保持指针下地理点不动），直到三点散开；
  // 散开后三枚照片 pin 中位置最西（x 最小）的一枚即黄山（118.17°E < 西湖 120.15°E < 外滩 121.49°E）。
  const clusters = await b.eval(`(() => [...document.querySelectorAll('.cluster-badge')].map(e => { const r = e.getBoundingClientRect(); return { text: (e.textContent || '').trim(), cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: r.width, h: r.height }; }))()`);
  console.log('clusters at overview:', JSON.stringify(clusters));
  if (!clusters.length) { console.log('no cluster found — abort'); }
  const anchor = { x: clusters[0].cx, y: clusters[0].cy };
  const clusterCount = () => b.eval("document.querySelectorAll('.cluster-badge').length");
  let zoomSteps = 0;
  while ((await clusterCount()) > 0 && zoomSteps < 10) {
    await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: anchor.x, y: anchor.y, deltaX: 0, deltaY: -30, modifiers: 0 });
    await sleep(900);
    await waitTiles();
    zoomSteps += 1;
    const cc = await b.eval(`(() => [...document.querySelectorAll('.cluster-badge')].map(e => { const r = e.getBoundingClientRect(); return { t: (e.textContent || '').trim(), cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) }; }))()`);
    console.log(`  zoom step ${zoomSteps}: clusters`, JSON.stringify(cc), 'pins', (await pinInfo()).length);
  }
  let pins = await pinInfo();
  console.log('pins after cluster split:', JSON.stringify(pins));
  // 聚集在锚点附近的照片 pin 中取最西的一枚
  const photoNear = pins.filter((p) => p.photo && Math.hypot(p.cx - anchor.x, p.tipY - anchor.y) < 330).sort((a, b) => a.cx - b.cx);
  console.log('photo pins near cluster anchor:', JSON.stringify(photoNear));
  const huangObj = photoNear[0];
  if (!huangObj) { console.log('huangshan candidate not found'); } else {
    console.log('chosen huangshan pin:', JSON.stringify(huangObj));
    // 把黄山 pin 尖端拖到画面中心 (960, 540)
    for (let k = 0; k < 4; k += 1) {
      pins = await pinInfo();
      const hs = pins.find((p) => p.i === huangObj.i);
      if (!hs) { console.log('huangshan pin lost after zoom'); break; }
      const dx = 960 - hs.cx;
      const dy = 540 - hs.tipY;
      console.log(`  center drag #${k}: pin tip (${hs.cx}, ${hs.tipY}) → move (${dx.toFixed(1)}, ${dy.toFixed(1)})`);
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) break;
      // 从画面右下空旷处起拖，避免落在 pin 上
      await drag(1560, 900, dx, dy);
      await waitTiles();
    }
    await sleep(1600);
    await waitTiles();
    pins = await pinInfo();
    console.log('final huangshan pin:', JSON.stringify(pins.find((p) => p.i === huangObj.i)));
    console.log('final pins:', JSON.stringify(pins));
    // 隐藏 UI，保留真实 pin 与连线
    await b.eval(HIDE_CHROME);
    await sleep(400);
    {
      const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      savePng('map-clear-close.png', r.data);
    }
  }
  const errs = b.errors.filter((e) => !/favicon|net::ERR_|401/.test(e));
  if (errs.length) console.log('errors:', errs);
} finally {
  await b.close();
}
// 抓取未登录首屏的纯迷雾底图（浅色 / 深色），隐藏所有 UI；同时抓取网页端江南/华东聚焦图
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../scripts/cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const promoRoot = path.resolve(here, '..');
const work = path.join(promoRoot, '.work', 'capture');
const ui = path.join(promoRoot, 'assets', 'ui');
const BASE = 'http://127.0.0.1:3101';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const savePng = (name, data) => {
  const buf = Buffer.from(data, 'base64');
  fs.writeFileSync(path.join(work, name), buf);
  console.log(`  PNG ${name} ${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)} ${(buf.length / 1024).toFixed(0)}KB`);
};

const HIDE_UI = `(() => {
  let st = document.querySelector('#promo-hide-ui');
  if (!st) { st = document.createElement('style'); st.id = 'promo-hide-ui'; document.head.appendChild(st); }
  st.textContent = 'header, nav, .topbar, .top-bar, .brand, .top-search, .top-actions, .fog-legend, .fog-btn, .map-tools, .fab-wrap, .zoom-slider, .side-tools, .zoom-panel, .zoom-ctl, .leaflet-control-container, .modal-mask, .auth-card, .welcome-card, .hero-card, .landing-card, .onboarding-wrap, [class*="landing"], [class*="onboard"], [class*="guide"], [class*="welcome"], [class*="hero"], [class*="guest"], [class*="login"], [class*="hint"] { display: none !important; visibility: hidden !important; }';
  return true;
})()`;

const b = await launchBrowser({ width: 1920, height: 1080, port: 9565 });
try {
  await b.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1.5, mobile: false });
  await b.navigate(`${BASE}/`);
  await b.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  // 看看未登录首屏有哪些 UI 元素
  const info = await b.eval(`(() => {
    const els = [...document.querySelectorAll('body > *, #app > *, #app > div > *')].filter(e => e.offsetWidth > 0 && e.offsetHeight > 0).slice(0, 40);
    return els.map(e => ({ tag: e.tagName, id: e.id, cls: String(e.className).slice(0, 80), r: (() => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; })() }));
  })()`);
  console.log('landing elements:', JSON.stringify(info, null, 1));

  // 浅色纯迷雾
  await b.eval("localStorage.setItem('shj-fog','1'); localStorage.setItem('shj-theme','light'); localStorage.setItem('shj-route','0'); true");
  await b.reload();
  await b.waitFor("document.querySelectorAll('.leaflet-tile-loaded').length > 8", 20000);
  await sleep(3400);
  await b.eval(HIDE_UI);
  await sleep(300);
  {
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('fog-light-bg.png', r.data);
  }
  // 深色纯迷雾
  await b.eval("localStorage.setItem('shj-theme','dark'); localStorage.setItem('shj-fog','1'); true");
  await b.reload();
  await b.waitFor("document.querySelectorAll('.leaflet-tile-loaded').length > 8", 20000);
  await sleep(3400);
  await b.eval(HIDE_UI);
  await sleep(300);
  {
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('fog-dark-bg.png', r.data);
  }

  // ---- 网页端登录 demo，浅色无雾，聚焦华东 ----
  await b.eval("localStorage.setItem('shj-theme','light'); localStorage.setItem('shj-fog','0'); localStorage.setItem('shj-route','1'); true");
  await b.navigate(`${BASE}/`);
  await b.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  await b.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'demo@example.com',password:'demo1234'})}).then(r=>r.ok)`);
  await b.reload();
  await b.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 20000);
  await sleep(1500);
  // 用真实滚轮缩放 + 拖拽，把网页端视图聚焦到华东（不使用任何未公开接口）
  await sleep(600);
  for (let i = 0; i < 3; i += 1) {
    await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 1120, y: 545, deltaX: 0, deltaY: -30, modifiers: 0 });
    await sleep(420);
  }
  await sleep(1800);
  // 视当前构图轻微拖拽：把华东区域拖到视觉中心
  const drag = async (x0, y0, x1, y1, steps = 14) => {
    await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 });
    for (let i = 1; i <= steps; i += 1) {
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * i / steps, y: y0 + (y1 - y0) * i / steps, button: 'left', buttons: 1 });
      await sleep(18);
    }
    await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
    await sleep(1700);
  };
  await drag(1100, 560, 1060, 590);
  await sleep(2200);
  {
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('web-east-clean.png', r.data);
  }
  console.log('  errors:', b.errors.filter((e) => !/favicon|net::ERR_|401/.test(e)));
} finally {
  await b.close();
}
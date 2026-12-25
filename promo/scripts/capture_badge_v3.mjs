// 足迹徽章 3D 地球真实序列（虚拟时钟 30fps，卡片裁剪 DPR2）
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../scripts/cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const promoRoot = path.resolve(here, '..');
const work = path.join(promoRoot, '.work', 'capture');
fs.mkdirSync(work, { recursive: true });
const BASE = 'http://127.0.0.1:3101';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const savePng = (name, data) => {
  const buf = Buffer.from(data, 'base64');
  fs.writeFileSync(path.join(work, name), buf);
  console.log(`  PNG ${name} ${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)} ${(buf.length / 1024).toFixed(0)}KB`);
};
const RECT_JS = `(() => {
  const out = {};
  const put = (key, el) => { if (!el) return; const r = el.getBoundingClientRect(); out[key] = { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
  put('card', document.querySelector('.stats-card'));
  put('gbStage', document.querySelector('.gb-stage'));
  put('gbCanvas', document.querySelector('.gb-canvas'));
  put('gbBadge', document.querySelector('.gb-badge'));
  put('gbPlaque', document.querySelector('.gb-plaque'));
  put('conquestEntry', document.querySelector('.conquest-entry'));
  put('backBtn', document.querySelector('.stats-head-actions .icon-btn[title="返回统计"]'));
  put('closeBtn', document.querySelector('.stats-head-actions .icon-btn[title="关闭"]'));
  return out;
})()`;

const b = await launchBrowser({ width: 1920, height: 1080, port: 9564 });
try {
  await b.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 2, mobile: false });
  await b.navigate(`${BASE}/`);
  await b.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  await b.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'demo@example.com',password:'demo1234'})}).then(r=>r.ok)`);
  await b.eval("localStorage.setItem('shj-fog','0'); localStorage.setItem('shj-theme','light'); localStorage.setItem('shj-route','1'); true");
  await b.reload();
  await b.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 20000);
  await b.waitFor("document.querySelectorAll('.leaflet-tile-loaded').length > 10", 20000);
  await sleep(2400);
  await b.eval("[...document.querySelectorAll('.top-actions .nav-btn')].find(x=>x.textContent.includes('统计')).click(); true");
  await b.waitFor("document.querySelector('.stats-card .stat-grid')", 6000);
  await sleep(1300);
  // 安装虚拟时钟
  await b.eval(`(() => {
    const cbs = new Map(); let id = 1; let now = performance.now();
    window.__vt = { now: () => now };
    window.__vtStep = (ms) => { now += ms; const batch = [...cbs.entries()]; for (const [i, cb] of batch) { cbs.delete(i); try { cb(now); } catch (e) { console.error('vt raf', e); } } return now; };
    window.requestAnimationFrame = (cb) => { const i = id++; cbs.set(i, cb); return i; };
    window.cancelAnimationFrame = (i) => { cbs.delete(i); };
    Object.defineProperty(performance, 'now', { value: () => now, configurable: true });
    return true;
  })()`);
  // 真实点击奖牌入口
  await b.eval("document.querySelector('.medal-entry').click(); true");
  await sleep(120);
  await b.waitFor("document.querySelector('.gb-canvas')", 4000);
  await b.eval('__vtStep(16.6667)');
  const geo = await b.eval(RECT_JS);
  fs.writeFileSync(path.join(work, 'geo_badge.json'), JSON.stringify(geo, null, 2));
  console.log('  badge card', geo.card, 'canvas', geo.gbCanvas, 'entry', geo.conquestEntry);
  const clip = { x: geo.card.x, y: geo.card.y, width: geo.card.w, height: geo.card.h };
  const seqB = path.join(work, 'badge_seq');
  fs.rmSync(seqB, { recursive: true, force: true });
  fs.mkdirSync(seqB, { recursive: true });
  const fps = 30; const stepMs = 1000 / fps; const TOTAL = 160;
  const gb = geo.gbCanvas; const cx = gb.cx; const cy = gb.cy;
  const DRAG_FROM = 40; const DRAG_TO = 124; const DRAG_DX = -1.25;
  let pressing = false;
  const t0 = Date.now();
  for (let i = 0; i < TOTAL; i += 1) {
    if (i === DRAG_FROM) {
      pressing = true;
      await b.eval(`(() => { const c = document.querySelector('.gb-canvas'); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: ${cx}, clientY: ${cy}, pointerId: 7, bubbles: false })); return true; })()`);
    } else if (i > DRAG_FROM && i <= DRAG_TO && pressing) {
      const x = cx + (i - DRAG_FROM) * DRAG_DX;
      const y = cy - (i - DRAG_FROM) * 0.35;
      await b.eval(`(() => { const c = document.querySelector('.gb-canvas'); c.dispatchEvent(new PointerEvent('pointermove', { clientX: ${x}, clientY: ${y}, pointerId: 7, bubbles: false })); return true; })()`);
    } else if (i === DRAG_TO + 1 && pressing) {
      pressing = false;
      const x = cx + (DRAG_TO - DRAG_FROM) * DRAG_DX;
      const y = cy - (DRAG_TO - DRAG_FROM) * 0.35;
      await b.eval(`(() => { const c = document.querySelector('.gb-canvas'); c.dispatchEvent(new PointerEvent('pointerup', { clientX: ${x}, clientY: ${y}, pointerId: 7, bubbles: false })); return true; })()`);
    }
    await b.eval(`__vtStep(${stepMs})`);
    const r = await b.send('Page.captureScreenshot', {
      format: 'jpeg', quality: 90, captureBeyondViewport: false,
      clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 },
    });
    const buf = Buffer.from(r.data, 'base64');
    fs.writeFileSync(path.join(seqB, `f_${String(i).padStart(3, '0')}.jpg`), buf);
    if (i % 20 === 0) console.log(`  badge ${i}/${TOTAL} ${(buf.length / 1024).toFixed(0)}KB`);
  }
  console.log(`  badge seq ${TOTAL} frames in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  fs.writeFileSync(path.join(seqB, 'meta.json'), JSON.stringify({ fps, total: TOTAL, dragFrom: DRAG_FROM, dragTo: DRAG_TO, dragDx: DRAG_DX, clipCss: clip, cardCss: geo.card, canvasCss: gb }, null, 2));
  // 干净收尾静帧
  await b.eval(`(() => { const c = document.querySelector('.gb-canvas'); c.dispatchEvent(new PointerEvent('pointerup', { clientX: ${cx}, clientY: ${cy}, pointerId: 7, bubbles: false })); return true; })()`);
  await b.eval('__vtStep(33.3333)');
  const r2 = await b.send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: false,
    clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 },
  });
  savePng('badge-card-clean.png', r2.data);
  console.log('  errors:', b.errors.filter((e) => !/favicon|net::ERR_/.test(e)));
} finally {
  await b.close();
}
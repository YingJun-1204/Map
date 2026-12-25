// 抓取新版《漫迹》宣传片的真实界面素材：
//  - 高清静帧：总览 / 统计卡 / 徽章 / 中国制霸 / 制霸战报 / 迷雾底图（浅色 & 深色）
//  - 真实动态序列（虚拟时钟逐帧 30fps）：迷雾开启·点亮·关闭、足迹徽章 3D 小球旋转
// 全部数据来自仓库自带脱敏 demo 账号，不修改任何界面。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../scripts/cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const promoRoot = path.resolve(here, '..');
const work = path.join(promoRoot, '.work', 'capture');
fs.mkdirSync(work, { recursive: true });
const ui = path.join(promoRoot, 'assets', 'ui');
fs.mkdirSync(ui, { recursive: true });

const BASE = 'http://127.0.0.1:3101';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
const savePng = (name, data) => {
  const buf = Buffer.from(data, 'base64');
  const file = path.join(work, name);
  fs.writeFileSync(file, buf);
  const s = pngSize(buf);
  console.log(`  PNG ${name} ${s.w}x${s.h} ${(buf.length / 1024).toFixed(0)}KB`);
  return { ...s, file };
};

async function loginDemo(b) {
  await b.navigate(`${BASE}/`);
  await b.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  await b.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'demo@example.com',password:'demo1234'})}).then(r=>r.ok)`);
}

async function readyMap(b, extra = 0) {
  await b.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 20000);
  await b.waitFor("document.querySelectorAll('.leaflet-tile-loaded').length > 10", 20000);
  await sleep(2200 + extra);
}

const RECT_JS = `(() => {
  const out = {};
  const put = (key, el) => { if (!el) return; const r = el.getBoundingClientRect(); out[key] = { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
  const q = (s) => document.querySelector(s);
  put('card', q('.stats-card'));
  put('head', q('.stats-card .modal-head'));
  put('medal', q('.medal-entry'));
  put('conquestEntry', q('.conquest-entry'));
  put('backBtn', q('.stats-head-actions .icon-btn[title="返回统计"]'));
  put('closeBtn', q('.stats-head-actions .icon-btn[title="关闭"]'));
  put('statGrid', q('.stat-grid'));
  document.querySelectorAll('.stat-tile').forEach((t, i) => { put('tile' + i, t); put('statNum' + i, t.querySelector('.stat-num')); put('statLabel' + i, t.querySelector('.stat-label')); });
  document.querySelectorAll('.year-col').forEach((c, i) => { put('yearCol' + i, c); put('yearVal' + i, c.querySelector('.year-val')); put('yearTrack' + i, c.querySelector('.year-track')); put('yearBar' + i, c.querySelector('.year-bar')); put('yearName' + i, c.querySelector('.year-name')); });
  document.querySelectorAll('.cat-row').forEach((c, i) => { put('catRow' + i, c); put('catName' + i, c.querySelector('.cat-row-name')); put('catTrack' + i, c.querySelector('.cat-track')); put('catBar' + i, c.querySelector('.cat-bar')); put('catVal' + i, c.querySelector('.cat-row-val')); });
  put('cqBtn', q('.cq-btn.primary'));
  put('cqReportPanel', q('.cq-report-panel'));
  put('cqReportBtn', q('.cq-report-btn.primary'));
  put('cqReportImgWrap', q('.cq-report-img-wrap'));
  put('gbStage', q('.gb-stage'));
  put('gbCanvas', q('.gb-canvas'));
  put('gbBadge', q('.gb-badge'));
  put('gbPlaque', q('.gb-plaque'));
  const cs = q('.stats-card') ? getComputedStyle(q('.stats-card')) : null;
  out._meta = { dpr: window.devicePixelRatio, vw: innerWidth, vh: innerHeight, cardRadius: cs?.borderRadius, cardBg: cs?.backgroundColor, cardPad: cs?.padding };
  return out;
})()`;

/** 用虚拟时钟抓取一段 30fps 真实画布动画 */
async function installVirtualClock(b) {
  await b.eval(`(() => {
    const cbs = new Map(); let id = 1;
    const realNow = performance.now();
    let now = realNow;
    window.__vt = { start: realNow, now: () => now };
    window.__vtStep = (ms) => {
      now += ms;
      const batch = [...cbs.entries()];
      for (const [i, cb] of batch) {
        cbs.delete(i);
        try { cb(now); } catch (e) { console.error('vt raf', e); }
      }
      return now - realNow;
    };
    window.requestAnimationFrame = (cb) => { const i = id++; cbs.set(i, cb); return i; };
    window.cancelAnimationFrame = (i) => { cbs.delete(i); };
    try { Object.defineProperty(performance, 'now', { value: () => now, configurable: true }); } catch (e) { console.error('vt now', e); }
    return true;
  })()`);
}

async function captureClipPng(b, clip) {
  const r = await b.send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: false,
    clip: { x: clip.x, y: clip.y, width: clip.w, height: clip.h, scale: 1 },
  });
  return Buffer.from(r.data, 'base64');
}

async function captureClipJpeg(b, clip, quality = 90) {
  const params = { format: 'jpeg', quality, captureBeyondViewport: false };
  if (clip) params.clip = { x: clip.x, y: clip.y, width: clip.w, height: clip.h, scale: 1 };
  const r = await b.send('Page.captureScreenshot', params);
  return Buffer.from(r.data, 'base64');
}

// ============================================================
// 1) 静态素材：DPR 2
// ============================================================
console.log('== 静态素材 DPR2 ==');
let b = await launchBrowser({ width: 1920, height: 1080, port: 9562 });
try {
  await b.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 2, mobile: false });
  await loginDemo(b);
  await b.eval("localStorage.setItem('shj-fog','0'); localStorage.setItem('shj-theme','light'); localStorage.setItem('shj-route','1'); true");
  await b.reload();
  await readyMap(b);
  console.log('  viewport', await b.eval('({w:innerWidth,h:innerHeight,dpr:devicePixelRatio})'));

  // 总览静帧（浅色、无雾、有连线）
  {
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('overview-dpr2.png', r.data);
  }
  // 总览关键坐标
  const overviewGeo = await b.eval(`(() => {
    const out = {};
    const put = (k, el) => { if (!el) return; const r = el.getBoundingClientRect(); out[k] = { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
    put('fogBtn', document.querySelector('.fog-btn'));
    put('fogLegend', document.querySelector('.fog-legend'));
    put('brand', document.querySelector('.brand'));
    put('topbar', document.querySelector('.topbar, header'));
    document.querySelectorAll('.top-actions .nav-btn').forEach((el, i) => put('navBtn' + i, el));
    document.querySelectorAll('.top-actions .nav-icon').forEach((el, i) => put('navIcon' + i, el));
    const tb = document.querySelector('.top-actions'); out._topActionsTitles = [...tb.querySelectorAll('button')].map(x => x.title || x.textContent.trim());
    out._fogBtnText = document.querySelector('.fog-btn')?.textContent.trim();
    return out;
  })()`);
  fs.writeFileSync(path.join(work, 'geo_overview.json'), JSON.stringify(overviewGeo, null, 2));
  console.log('  overview geo', JSON.stringify(overviewGeo));

  // 打开统计
  await b.eval("[...document.querySelectorAll('.top-actions .nav-btn')].find(x=>x.textContent.includes('统计')).click(); true");
  await b.waitFor("document.querySelector('.stats-card .stat-grid')", 6000);
  await sleep(900);
  {
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('stats-full-dpr2.png', r.data);
  }
  const statsGeo = await b.eval(RECT_JS);
  fs.writeFileSync(path.join(work, 'geo_stats.json'), JSON.stringify(statsGeo, null, 2));
  console.log('  stats card', statsGeo.card, 'dpr', statsGeo._meta);
  {
    const buf = await captureClipPng(b, statsGeo.card);
    savePng('stats-card.png', buf.toString('base64'));
  }

  // 打开中国制霸（真实点击）
  await b.eval("document.querySelector('.conquest-entry').click(); true");
  await b.waitFor("document.querySelector('.cq-svg')", 12000);
  await sleep(1600);
  const cqGeo = await b.eval(RECT_JS);
  fs.writeFileSync(path.join(work, 'geo_conquest.json'), JSON.stringify(cqGeo, null, 2));
  console.log('  conquest card', cqGeo.card, 'btn', cqGeo.cqBtn);
  {
    const buf = await captureClipPng(b, cqGeo.card);
    savePng('conquest-card.png', buf.toString('base64'));
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('conquest-full-dpr2.png', r.data);
  }
  // 生成战报（真实点击 + 等待 Canvas 绘制完成）
  await b.eval("document.querySelector('.cq-btn.primary').click(); true");
  await b.waitFor("document.querySelector('.cq-report-panel .cq-report-img-wrap img')?.naturalWidth > 0", 15000);
  await sleep(1200);
  const repGeo = await b.eval(RECT_JS);
  fs.writeFileSync(path.join(work, 'geo_report.json'), JSON.stringify(repGeo, null, 2));
  console.log('  report card', repGeo.cqReportPanel, 'poster wrap', repGeo.cqReportImgWrap);
  {
    const buf = await captureClipPng(b, repGeo.cqReportPanel);
    savePng('report-card.png', buf.toString('base64'));
    const bufPoster = await captureClipPng(b, repGeo.cqReportImgWrap);
    savePng('report-poster-clip.png', bufPoster.toString('base64'));
  }
  console.log('  errors:', b.errors.filter((e) => !/favicon|net::ERR_/.test(e)));
} finally {
  await b.close();
}

// ============================================================
// 2) 迷雾真实序列 DPR 1.5 + 底图
// ============================================================
console.log('== 迷雾动态序列 DPR1.5 ==');
b = await launchBrowser({ width: 1920, height: 1080, port: 9563 });
try {
  await b.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1.5, mobile: false });
  await loginDemo(b);
  await b.eval("localStorage.setItem('shj-fog','0'); localStorage.setItem('shj-theme','light'); localStorage.setItem('shj-route','1'); true");
  await b.reload();
  await readyMap(b);

  // 清晰总览 1.5x 静帧（供双端/备用）
  {
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('overview-15.png', r.data);
  }
  // 迷雾序列目录
  const seqA = path.join(work, 'fog_seq');
  fs.rmSync(seqA, { recursive: true, force: true });
  fs.mkdirSync(seqA, { recursive: true });

  await installVirtualClock(b);
  console.log('  vt installed:', await b.eval('({now: __vt.now(), start: __vt.start})'));
  const fps = 30; const stepMs = 1000 / fps;
  // 真实点击「迷雾」按钮：开启
  const fogRect = await b.eval("(()=>{const r=document.querySelector('.fog-btn').getBoundingClientRect();return {cx:r.x+r.width/2,cy:r.y+r.height/2,w:r.width,h:r.height};})()");
  console.log('  fog btn', fogRect);
  await b.eval("document.querySelector('.fog-btn').click(); true");
  await sleep(120); // 让 Vue 微任务刷新 & 注册 rAF（rAF 被虚拟时钟接管，不会真跑）
  const REVEAL_FRAMES = 93; // 3.1s
  const t0 = Date.now();
  for (let i = 0; i < REVEAL_FRAMES; i += 1) {
    await b.eval(`__vtStep(${stepMs})`);
    const buf = await captureClipJpeg(b, null, 88);
    fs.writeFileSync(path.join(seqA, `f_${String(i).padStart(3, '0')}.jpg`), buf);
    if (i % 15 === 0) console.log(`  fog reveal ${i}/${REVEAL_FRAMES} ${(buf.length / 1024).toFixed(0)}KB`);
  }
  // 真实点击「迷雾」按钮：关闭（云散）
  await b.eval(`(() => { const c = document.querySelector('.fog-btn'); const r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent('click', {bubbles:true, clientX:r.x+r.width/2, clientY:r.y+r.height/2})); return true; })()`);
  await sleep(80);
  const FADE_FRAMES = 17; // 0.567s
  for (let i = 0; i < FADE_FRAMES; i += 1) {
    await b.eval(`__vtStep(${stepMs})`);
    const buf = await captureClipJpeg(b, null, 88);
    fs.writeFileSync(path.join(seqA, `f_${String(REVEAL_FRAMES + i).padStart(3, '0')}.jpg`), buf);
  }
  console.log(`  fog seq frames=${REVEAL_FRAMES + FADE_FRAMES} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  fs.writeFileSync(path.join(seqA, 'meta.json'), JSON.stringify({ fps, revealFrames: REVEAL_FRAMES, fadeFrames: FADE_FRAMES, total: REVEAL_FRAMES + FADE_FRAMES, clickOffFrame: REVEAL_FRAMES }, null, 2));

  // -------- 未登录首屏：纯迷雾底图（浅色 + 深色），隐藏所有 UI --------
  console.log('== 迷雾底图（未登录首屏，隐藏 UI） ==');
  await b.eval("fetch('/api/auth/logout',{method:'POST'}).catch(()=>{}).then(()=>true)");
  await sleep(300);
  // 清掉虚拟时钟的影响：重载页面
  await b.send('Emulation.setScriptExecutionDisabled', { value: false }).catch(() => {});
  await b.navigate(`${BASE}/`);
  await b.waitFor("document.querySelectorAll('.leaflet-tile-loaded').length > 8", 20000);
  // 确认迷雾开启（未登录默认开）
  await sleep(3400);
  const HIDE_UI = `(() => {
    if (document.querySelector('#promo-hide-ui')) return;
    const st = document.createElement('style'); st.id = 'promo-hide-ui';
    st.textContent = '.topbar,.top-bar,.brand,.top-search,.top-actions,.fog-legend,.fog-btn,.map-tools,.map-tools *,.side-tools,.zoom-ctrl,.leaflet-control-container,.onboarding,.guide,.welcome,.hero-card,.landing-card,.auth-card,.modal-mask,.tooltip,[class*="landing"],[class*="onboard"],[class*="guide"],[class*="welcome"]{display:none!important;visibility:hidden!important}';
    document.head.appendChild(st);
  })()`;
  await b.eval(HIDE_UI);
  await sleep(250);
  {
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('fog-light-bg.png', r.data);
  }
  // 切深色
  await b.eval("localStorage.setItem('shj-theme','dark'); localStorage.setItem('shj-fog','1'); true");
  await b.reload();
  await b.waitFor("document.querySelectorAll('.leaflet-tile-loaded').length > 8", 20000);
  await sleep(3200);
  await b.eval(HIDE_UI);
  await sleep(250);
  {
    const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    savePng('fog-dark-bg.png', r.data);
  }
  console.log('  errors:', b.errors.filter((e) => !/favicon|net::ERR_|status of 401/.test(e)));
} finally {
  await b.close();
}

// ============================================================
// 3) 足迹徽章真实序列（卡片裁剪，DPR2）
// ============================================================
console.log('== 足迹徽章 3D 地球序列 ==');
b = await launchBrowser({ width: 1920, height: 1080, port: 9564 });
try {
  await b.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 2, mobile: false });
  await loginDemo(b);
  await b.eval("localStorage.setItem('shj-fog','0'); localStorage.setItem('shj-theme','light'); localStorage.setItem('shj-route','1'); true");
  await b.reload();
  await readyMap(b);
  await b.eval("[...document.querySelectorAll('.top-actions .nav-btn')].find(x=>x.textContent.includes('统计')).click(); true");
  await b.waitFor("document.querySelector('.stats-card .stat-grid')", 6000);
  await sleep(1300);
  await installVirtualClock(b);
  // 打开徽章（真实点击）
  await b.eval("document.querySelector('.medal-entry').click(); true");
  await sleep(100); // Vue flush
  await b.waitFor("document.querySelector('.gb-canvas')", 4000);
  // 等一帧让 canvas 尺寸就绪
  await b.eval('__vtStep(16.6667)');
  const badgeGeo = await b.eval(RECT_JS);
  fs.writeFileSync(path.join(work, 'geo_badge.json'), JSON.stringify(badgeGeo, null, 2));
  console.log('  badge card', badgeGeo.card, 'canvas', badgeGeo.gbCanvas, 'meta', badgeGeo._meta);
  const clip = { x: badgeGeo.card.x, y: badgeGeo.card.y, width: badgeGeo.card.w, height: badgeGeo.card.h };
  const seqB = path.join(work, 'badge_seq');
  fs.rmSync(seqB, { recursive: true, force: true });
  fs.mkdirSync(seqB, { recursive: true });

  const fps = 30; const stepMs = 1000 / fps;
  const TOTAL = 160; // 5.33s
  const gb = badgeGeo.gbCanvas;
  const cx = gb.cx; const cy = gb.cy;
  const DRAG_FROM = 40; const DRAG_TO = 124; // 1.33s -> 4.13s，匀速缓慢拖动
  const DRAG_DX = -1.25; // 每帧向左 1.25 CSS px，共约 105px ≈ 31°
  let pressing = false;
  const t0 = Date.now();
  for (let i = 0; i < TOTAL; i += 1) {
    // 合成指针事件（不冒泡到 stage，避免卡片 hover 倾斜干扰）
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
    const buf = await captureClipJpeg(b, clip, 90);
    fs.writeFileSync(path.join(seqB, `f_${String(i).padStart(3, '0')}.jpg`), buf);
    if (i % 20 === 0) console.log(`  badge ${i}/${TOTAL} ${(buf.length / 1024).toFixed(0)}KB`);
  }
  console.log(`  badge seq ${TOTAL} frames in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  fs.writeFileSync(path.join(seqB, 'meta.json'), JSON.stringify({ fps, total: TOTAL, dragFrom: DRAG_FROM, dragTo: DRAG_TO, dragDx: DRAG_DX, clipCss: clip, cardCss: badgeGeo.card, canvasCss: gb }, null, 2));
  // 一帧干净收尾静帧（不拖拽、鼠标离开）
  await b.eval(`(() => { const c = document.querySelector('.gb-canvas'); c.dispatchEvent(new PointerEvent('pointerup', { clientX: ${cx}, clientY: ${cy}, pointerId: 7, bubbles: false })); return true; })()`);
  await b.eval('__vtStep(33.3333)');
  const cleanBuf = await captureClipPng(b, clip);
  savePng('badge-card-clean.png', cleanBuf.toString('base64'));
  console.log('  errors:', b.errors.filter((e) => !/favicon|net::ERR_/.test(e)));
} finally {
  await b.close();
}

console.log('=== 抓取完成 ===');
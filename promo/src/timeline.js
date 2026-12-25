/* 漫迹 50 秒品牌片《点亮》· 确定性时间线
 * 全片所有镜头、相机、物理缓动（Apple 曲线 / Spring）、3D 透视与微交互均由 t（秒）直接计算。
 * 真实界面素材与两段 30fps 逐帧序列（水墨迷雾 / 足迹徽章）来自 MapAdv v1.1.0 实机抓取。
 * 本版开场（0–12s）使用默认「不开迷雾」的清晰地图近景与全国底图；水墨迷雾仅作为 01 号可选功能在真实界面单独演示。
 */
(async () => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const DURATION = 50;
  const W = 1920, H = 1080;
  const CIRCLE_REF = Math.hypot(W, H) / Math.SQRT2;
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const prog = (t, a, b) => clamp((t - a) / (b - a));
  const lerp = (a, b, p) => a + (b - a) * p;
  const smooth = (p) => -(Math.cos(Math.PI * clamp(p)) - 1) / 2;
  const n = (v) => Math.round(v * 1000) / 1000;

  // ---- Apple 风格 cubic-bezier(0.22, 1, 0.36, 1) ----
  function makeBezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sampleX = (u) => ((ax * u + bx) * u + cx) * u;
    const sampleY = (u) => ((ay * u + by) * u + cy) * u;
    const slopeX = (u) => (3 * ax * u + 2 * bx) * u + cx;
    return (p) => {
      const x = clamp(p, 0, 1);
      if (x === 0 || x === 1) return x;
      let u = x;
      for (let i = 0; i < 8; i += 1) {
        const dx = sampleX(u) - x;
        const d = slopeX(u);
        if (Math.abs(dx) < 1e-7 || Math.abs(d) < 1e-7) break;
        u -= dx / d;
      }
      u = clamp(u, 0, 1);
      let lo = 0, hi = 1;
      for (let i = 0; i < 14; i += 1) {
        const v = sampleX(u);
        if (Math.abs(v - x) < 1e-6) break;
        if (v < x) lo = u; else hi = u;
        u = (lo + hi) / 2;
      }
      return sampleY(clamp(u, 0, 1));
    };
  }
  const E = {
    apple: makeBezier(0.22, 1, 0.36, 1),
    outCubic: (p) => 1 - Math.pow(1 - clamp(p), 3),
    inOutCubic: (p) => { const x = clamp(p); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
    inOutSine: smooth,
  };

  // ---- 低阻尼 Spring（stiffness: 120, damping: 20） ----
  const SPRING_K = 120, SPRING_C = 20;
  function spring(p, dur = 0.78) {
    const x = clamp(p);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const omega0 = Math.sqrt(SPRING_K);
    const zeta = SPRING_C / (2 * omega0);
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    const tt = x * dur;
    return 1 - Math.exp(-zeta * omega0 * tt) * (Math.cos(omegaD * tt) + ((zeta * omega0) / omegaD) * Math.sin(omegaD * tt));
  }
  const pulse = (t, t0, d) => {
    const p = (t - t0) / d;
    return p <= 0 || p >= 1 ? 0 : Math.sin(Math.PI * p);
  };

  // ================= 时间线（50.0s） =================
  const T = {
    // 清晰地图 · 坐标开场（默认无迷雾）
    inkFadeIn: [0.00, 0.90],
    lightIn: [0.22, 0.98],
    coordIn: [0.88, 1.62],
    ripples: [1.02, 1.60, 2.18],
    otKickIn: [1.90, 2.60],
    otTitleIn: [2.05, 3.05],
    otRuleIn: [2.85, 3.45],
    otOut: [4.44, 5.12],
    // 圆蒙版揭示全国清晰地图
    reveal: [5.00, 5.88],
    inkOut: [5.36, 5.94],
    // 品牌面板
    panelIn: [6.45, 7.40],
    panelOut: [10.80, 11.80],
    bpTop: [7.00, 7.42],
    bpKick: [7.02, 7.68],
    bpTitle: [7.10, 7.92],
    bpRule: [7.48, 8.02],
    bpTag: [7.55, 8.28],
    bpWords: [8.12, 8.70],
    bpFoot: [8.12, 8.70],
    bpTextOut: [10.64, 11.12],
    // 清晰底图 → 真实界面：直接叠化，不再经过空白纸面
    wash: [11.64, 12.18],
    // 真实界面（默认清晰地图；迷雾为功能演示）
    appIn: [11.70, 12.26],
    fogClick1: 13.25,
    fogOffClick: 16.62,
    fogToStill: [17.10, 17.42],
    cap1In: [13.55, 14.25],
    cap1Out: [19.82, 20.34],
    statsClick: 22.02,
    appOut: [22.02, 22.58],
    // 纸质舞台
    paperIn: [22.00, 22.48],
    statsIn: [22.26, 22.90],
    countStart: 22.96,
    ybarStart: 23.12,
    cbarStart: 23.38,
    cap2In: [22.88, 23.55],
    cap2Out: [25.26, 25.66],
    medalClick: 25.40,
    statsOut: [25.40, 25.58],
    badgeIn: [25.48, 25.72],
    badgeSeq0: 25.60,
    badgeZoom: [25.88, 28.30],
    badgeUnzoom: [30.86, 31.55],
    cap3In: [26.10, 26.80],
    cap3Out: [30.68, 31.16],
    conquestClick: 31.46,
    badgeOut: [31.46, 31.78],
    conquestIn: [31.48, 32.02],
    cqZoom: [33.15, 35.45],
    cap4In: [32.06, 32.72],
    cap4Out: [35.30, 35.72],
    reportClick: 35.70,
    reportDim: [35.70, 36.05],
    reportIn: [35.76, 36.40],
    reportZoom: [36.35, 38.05],
    paperOut: [38.05, 38.80],
    // 双端
    dualIn: [38.80, 39.35],
    dualKick: [39.00, 39.60],
    dualTitle: [39.06, 39.82],
    dualLeft: [39.02, 39.84],
    dualRight: [39.26, 40.08],
    dualLabels: [39.92, 40.46],
    dualOut: [42.55, 43.05],
    dualHeadOut: [42.40, 42.82],
    // 终幕
    finalStart: 42.82,
    finCoord: [42.72, 43.22],
    finLogo: [42.76, 43.22],
    finSeal: [42.78, 43.40],
    finWord: [42.82, 43.55],
    finSubEn: [43.15, 43.62],
    finRule: [43.52, 43.98],
    finTag: [43.58, 44.32],
    finSite: [44.05, 44.58],
    finPlatforms: [44.26, 44.78],
    finCorners: [44.38, 44.92],
    finOut: [48.25, 49.15],
  };

  const FOG_TOTAL = 110, FOG_REVEAL = 93, BADGE_TOTAL = 160;
  const SEQ_FPS = 30;

  // ================= 元素 =================
  const el = {
    paperMap: $('paper-map'),
    inkScene: $('ink-scene'), inkBg: $('ink-bg'), inkShade: $('ink-shade'),
    inkTopline: $('ink-topline'), inkTopright: $('ink-topright'),
    inkRipples: [...document.querySelectorAll('#ink-ripples i')], inkLight: $('ink-light'),
    inkCoordBlock: $('ink-coord-block'), inkPlace: $('ink-place'), inkCoord: $('ink-coord'),
    otKicker: $('ot-kicker'), otTitle: $('ot-title'), otRule: $('ot-rule'),
    fogbgScene: $('fogbg-scene'), fogbgCam: $('fogbg-cam'), fogLight: $('fog-light'), revealRim: $('reveal-rim'),
    brandPanel: $('brand-panel'), bpTop: $('bp-top'), bpKicker: $('bp-kicker'), bpTitle: $('bp-title'),
    bpRule: $('bp-rule'), bpTagline: $('bp-tagline'), bpWords: $('bp-words'), bpFoot: $('bp-foot'), bpMain: $('bp-main'),
    appScene: $('app-scene'), appCam: $('app-cam'), appStill: $('app-still'), appSeq: $('app-seq'),
    appCursor: $('app-cursor'), appHalo: $('app-cursor').querySelector('.fc-halo'), appRipple: $('app-cursor').querySelector('.fc-ripple'),
    cap1: $('cap1'), cap1Title: $('cap1-title'), cap1Sub: $('cap1-sub'),
    cap2: $('cap2'), cap2Title: $('cap2-title'), cap2Sub: $('cap2-sub'),
    cap3: $('cap3'), cap3Title: $('cap3-title'), cap3Sub: $('cap3-sub'),
    cap4: $('cap4'), cap4Title: $('cap4-title'), cap4Sub: $('cap4-sub'),
    paperStage: $('paper-stage'), stageCam: $('stage-cam'),
    cardSlot: $('card-slot'), cardTilt: $('card-tilt'), cardZoom: $('card-zoom'),
    statsInner: $('stats-inner'), statsOverlay: $('stats-overlay'), badgeInner: $('badge-inner'), badgeImg: $('badge-seq-img'),
    ovNums: [], ovYBars: [], ovCBars: [],
    conquestWrap: $('conquest-wrap'), conquestTilt: $('conquest-tilt'), conquestZoom: $('conquest-zoom'),
    reportDim: $('report-dim'), reportWrap: $('report-wrap'), reportTilt: $('report-tilt'), reportZoom: $('report-zoom'),
    cardCursor: $('card-cursor'), cardHalo: $('card-cursor').querySelector('.fc-halo'), cardRipple: $('card-cursor').querySelector('.fc-ripple'),
    dualScene: $('dual-scene'), dualCam: $('dual-cam'), dhKicker: $('dh-kicker'), dhTitle: $('dh-title'),
    dualLeft: $('dual-left'), dualRight: $('dual-right'), dualLeftTilt: document.querySelector('#dual-left .dual-tilt'),
    dualRightTilt: document.querySelector('#dual-right .dual-tilt'), labelLeft: $('label-left'), labelRight: $('label-right'),
    finalScene: $('final-scene'), finalZoom: $('final-zoom'), finalContent: $('final-content'), finalCoord: $('final-coord'),
    finalLogo: $('final-logo'), finalSeal: $('final-seal'), finalWord: $('final-word'),
    finalSubEn: $('final-sub-en'), finalRule: $('final-rule'), finalTagline: $('final-tagline'),
    finalSite: $('final-site'), finalPlatforms: $('final-platforms'),
    corners: [...document.querySelectorAll('.corner-mark')],
  };

  // ================= 统计卡动态覆盖层（真实几何，来自 MapAdv v1.1.0 实测） =================
  const STAT_VALUES = [11, 11, 10, 6];
  const STAT_CENTERS_X = [83.5, 214.5, 345.5, 476.5];
  const YBAR_X = [68, 198, 328, 458];
  const YBAR_H = [49.375, 74.0625, 98.75, 49.375];
  const YBAR_TRACK_TOP = 297.031, YBAR_TRACK_H = 98.75;
  const CBAR_TOP = [465.906, 493.656, 521.406, 549.156];
  const CBAR_W = [394, 131.328, 131.328, 65.656];
  const CBAR_COLORS = ['#3f8f6e', '#d9703f', '#b07a3f', '#d9534f'];
  (function buildStatsOverlay() {
    for (let i = 0; i < 4; i += 1) {
      const d = document.createElement('div');
      d.className = 'ov-num';
      d.style.left = `${STAT_CENTERS_X[i] - 50}px`;
      d.style.top = '164.69px';
      d.style.width = '100px';
      d.style.height = '28.6px';
      d.textContent = '0';
      el.statsOverlay.appendChild(d);
      el.ovNums.push(d);
    }
    for (let i = 0; i < 4; i += 1) {
      const clip = document.createElement('div');
      clip.className = 'ov-yclip';
      clip.style.left = `${YBAR_X[i]}px`;
      clip.style.top = `${YBAR_TRACK_TOP + YBAR_TRACK_H - YBAR_H[i]}px`;
      clip.style.width = '34px';
      clip.style.height = `${YBAR_H[i]}px`;
      const bar = document.createElement('i');
      bar.className = 'ov-ybar';
      bar.style.height = '100%';
      bar.style.transform = 'scaleY(0)';
      clip.appendChild(bar);
      el.statsOverlay.appendChild(clip);
      el.ovYBars.push(bar);
    }
    for (let i = 0; i < 4; i += 1) {
      const bar = document.createElement('div');
      bar.className = 'ov-cbar';
      bar.style.left = '111px';
      bar.style.top = `${CBAR_TOP[i]}px`;
      bar.style.width = `${CBAR_W[i]}px`;
      bar.style.background = CBAR_COLORS[i];
      bar.style.transform = 'scaleX(0)';
      el.statsOverlay.appendChild(bar);
      el.ovCBars.push(bar);
    }
  })();

  // ================= 真实素材几何常量（来自实测 DOM 矩形） =================
  const CARD = { cx: 1238, cy: 540, w: 620, h: 648 };
  const CQ = { cx: 960, cy: 587.5, w: 1160, h: 702.87, ox: 0.555, oy: 0.52 };
  const REL_MEDAL = { x: (1122 - 680) / 560, y: (289.734 - 247.734) / 584.531 };
  const REL_CONQ_ICON = { x: (1132 - 680) / 560, y: (289.125 - 247.125) / 585.75 };
  const REL_GLOBE = { x: 0.5, y: (560.625 - 247.125) / 585.75 };
  const REL_REPORT_BTN = { x: (1396 - 360) / 1200, y: (851.047 - 176.438) / 727.109 };
  const FOG_BTN = { x: 274.83, y: 1032 };
  const STATS_BTN = { x: 1779.5, y: 37 };

  function cardZoomState(t) {
    const zi = E.apple(prog(t, T.badgeZoom[0], T.badgeZoom[1]));
    const zo = E.apple(prog(t, T.badgeUnzoom[0], T.badgeUnzoom[1]));
    let s = lerp(1, 1.36, zi);
    let x = lerp(0, -36, zi);
    let y = lerp(0, -6, zi);
    s = lerp(s, 1.035, zo);
    x = lerp(x, 0, zo);
    y = lerp(y, 0, zo);
    const press = 1 - 0.008 * pulse(t, T.medalClick, 0.18) - 0.008 * pulse(t, T.conquestClick, 0.18);
    return { s: s * press, x, y };
  }
  function cardPoint(relX, relY, t) {
    const z = cardZoomState(t);
    const px = CARD.cx + (relX - 0.5) * CARD.w;
    const py = CARD.cy + (relY - 0.5) * CARD.h;
    return { x: CARD.cx + (px - CARD.cx) * z.s + z.x, y: CARD.cy + (py - CARD.cy) * z.s + z.y };
  }
  function cqZoomState(t) {
    return { s: lerp(1, 1.075, E.apple(prog(t, T.cqZoom[0], T.cqZoom[1]))) };
  }
  function cqPoint(relX, relY, t) {
    const z = cqZoomState(t);
    const px = CQ.cx + (relX - 0.5) * CQ.w, py = CQ.cy + (relY - 0.5) * CQ.h;
    const qx = CQ.cx + (CQ.ox - 0.5) * CQ.w, qy = CQ.cy + (CQ.oy - 0.5) * CQ.h;
    return { x: qx + (px - qx) * z.s, y: qy + (py - qy) * z.s };
  }

  function appCam(t) {
    let s = lerp(1.042, 1.012, E.apple(prog(t, T.appIn[0], 12.95)));
    s = lerp(s, 1.024, E.inOutSine(prog(t, 12.95, 22.0)));
    let tx = lerp(6, -6, E.inOutSine(prog(t, 12.1, 22.0)));
    let ty = lerp(3, -2, E.inOutSine(prog(t, 12.1, 22.0)));
    const k = E.apple(prog(t, 21.62, 22.42));
    s = lerp(s, 1.06, k);
    tx = lerp(tx, -10, k);
    ty = lerp(ty, 4, k);
    return { s, tx, ty };
  }
  function appPoint(x, y, t) {
    const c = appCam(t);
    return { x: 960 + (x - 960) * c.s + c.tx, y: 540 + (y - 540) * c.s + c.ty };
  }

  // ================= 字幕入场辅助 =================
  function rise(elTitle, t, a, b, outA, outB) {
    const pin = E.apple(prog(t, a, b));
    const pout = outA === undefined ? 0 : E.apple(prog(t, outA, outB));
    const y = (1 - pin) * 112 - pout * 112;
    elTitle.style.transform = `translate3d(0, ${n(y)}%, 0)`;
  }
  function setCaption(cap, title, sub, t, a, b, oa, ob, baseY = 0) {
    const pin = E.apple(prog(t, a, b));
    const pout = E.apple(prog(t, oa, ob));
    const show = t >= a - 0.15 && t <= ob + 0.05;
    cap.style.visibility = show ? 'visible' : 'hidden';
    const o = pin * (1 - pout);
    cap.style.opacity = n(o);
    cap.style.transform = `translate3d(0, ${n((1 - pin) * 26 - pout * 16 + baseY)}px, 0)`;
    rise(title, t, a + 0.06, b + 0.10, oa, ob);
    sub.style.transform = `translate3d(0, ${n((1 - pin) * 14 - pout * 10)}px, 0)`;
    sub.style.opacity = n(E.apple(prog(t, a + 0.16, b + 0.22)) * (1 - pout));
  }

  // ================= 序列帧按需加载 =================
  const seqCache = { fog: { img: null, key: '' }, badge: { img: null, key: '' } };
  async function loadSeq(kind, img, idx) {
    const key = String(idx);
    const st = seqCache[kind];
    if (st.key === key && st.img === img && img.complete && img.naturalWidth > 0) return;
    st.key = key; st.img = img;
    const url = `../assets/seq/${kind}_seq/f_${String(idx).padStart(3, '0')}.jpg`;
    await new Promise((resolve) => {
      img.onload = () => resolve();
      img.onerror = () => resolve();
      img.src = url;
    });
    if (img.decode) { try { await img.decode(); } catch { /* ignore */ } }
  }
  function fogFrameAt(t) {
    if (t < T.fogClick1) return -1;
    if (t < T.fogOffClick) return clamp(Math.floor((t - T.fogClick1) * SEQ_FPS + 1e-6), 0, FOG_REVEAL - 1);
    if (t < T.fogOffClick + 17 / SEQ_FPS) return clamp(FOG_REVEAL + Math.floor((t - T.fogOffClick) * SEQ_FPS + 1e-6), FOG_REVEAL, FOG_TOTAL - 1);
    return FOG_TOTAL - 1;
  }
  function badgeFrameAt(t) {
    if (t < T.badgeSeq0) return 0;
    return clamp(Math.floor((t - T.badgeSeq0) * SEQ_FPS + 1e-6), 0, BADGE_TOTAL - 1);
  }

  // ================= 光标路径 =================
  function rippleState(t, clicks) {
    for (let i = clicks.length - 1; i >= 0; i -= 1) {
      const dt = t - clicks[i];
      if (dt >= 0 && dt < 0.62) {
        const p = dt / 0.62;
        return { scale: 1 + 2.15 * E.outCubic(p), opacity: 0.85 * Math.pow(1 - p, 1.25) };
      }
    }
    return { scale: 1, opacity: 0 };
  }
  function pressState(t, clicks) {
    let m = 0;
    for (const c of clicks) m = Math.max(m, pulse(t, c, 0.17));
    return 1 - 0.24 * m;
  }
  function appCursor(t) {
    let best = { x: 0, y: 0, o: 0 };
    const put = (x, y, o) => { if (o > best.o) best = { x, y, o }; };
    let o = E.apple(prog(t, 12.68, 12.88)) * (1 - E.apple(prog(t, 16.96, 17.30)));
    if (o > 0.001) {
      const p = E.apple(prog(t, 12.76, 13.20));
      const e = appPoint(FOG_BTN.x, FOG_BTN.y, t);
      put(lerp(540, e.x, p), lerp(974, e.y, p), o);
    }
    o = E.apple(prog(t, 21.02, 21.22)) * (1 - E.apple(prog(t, 22.18, 22.52)));
    if (o > 0.001) {
      const p = E.apple(prog(t, 21.10, 21.88));
      const e = appPoint(STATS_BTN.x, STATS_BTN.y, t);
      put(lerp(1428, e.x, p), lerp(752, e.y, p), o);
    }
    return best;
  }
  function cardCursor(t) {
    let best = { x: 0, y: 0, o: 0 };
    const put = (x, y, o) => { if (o > best.o) best = { x, y, o }; };
    // 1) 轻点奖牌入口
    let o = E.apple(prog(t, 24.74, 24.94)) * (1 - E.apple(prog(t, 25.86, 26.04)));
    if (o > 0.001) {
      const p = E.apple(prog(t, 24.82, 25.34));
      const e = cardPoint(REL_MEDAL.x, REL_MEDAL.y, t);
      put(lerp(1326, e.x, p), lerp(418, e.y, p), o);
    }
    // 2) 移到小地球并同步真实拖拽
    o = E.apple(prog(t, 25.96, 26.12)) * (1 - E.apple(prog(t, 30.46, 30.62)));
    if (o > 0.001) {
      const s0 = cardPoint(REL_MEDAL.x, REL_MEDAL.y, 25.98);
      const p = E.apple(prog(t, 25.98, 26.86));
      const g = cardPoint(REL_GLOBE.x, REL_GLOBE.y, t);
      let gx = lerp(s0.x, g.x, p);
      let gy = lerp(s0.y, g.y, p);
      const fi = clamp(Math.floor((t - T.badgeSeq0) * SEQ_FPS + 1e-6), 0, BADGE_TOTAL - 1);
      const dragP = clamp((fi - 40) / 84, 0, 1);
      gx -= 116.2 * dragP;
      gy -= 32.5 * dragP;
      put(gx, gy, o);
    }
    // 3) 从地球拖拽终点移向羊皮纸入口
    o = E.apple(prog(t, 30.55, 30.68)) * (1 - E.apple(prog(t, 31.76, 32.06)));
    if (o > 0.001) {
      const gEnd = cardPoint(REL_GLOBE.x, REL_GLOBE.y, T.badgeSeq0 + 124 / SEQ_FPS);
      const sx = gEnd.x - 116.2, sy = gEnd.y - 32.5;
      const e = cardPoint(REL_CONQ_ICON.x, REL_CONQ_ICON.y, t);
      const p = E.apple(prog(t, 30.56, 31.36));
      put(lerp(sx, e.x, p), lerp(sy, e.y, p), o);
    }
    // 4) 移向「生成制霸战报」
    o = E.apple(prog(t, 34.98, 35.14)) * (1 - E.apple(prog(t, 35.92, 36.22)));
    if (o > 0.001) {
      const e = cqPoint(REL_REPORT_BTN.x, REL_REPORT_BTN.y, t);
      const p = E.apple(prog(t, 35.04, 35.64));
      put(lerp(1218, e.x, p), lerp(640, e.y, p), o);
    }
    return best;
  }

  // ================= 主更新函数 =================
  async function setTime(tIn) {
    const t = clamp(tIn, 0, DURATION);

    // ---------- 纸质底 ----------
    {
      const p = E.inOutSine(prog(t, 0, DURATION));
      el.paperMap.style.transform = `translate3d(${n(lerp(-10, 10, p))}px, ${n(lerp(4, -4, p))}px, 0) scale(${n(lerp(1.055, 1.105, p))})`;
      el.paperMap.style.opacity = n(lerp(0.085, 0.045, E.apple(prog(t, 42.6, 44.2))));
    }

    // ---------- 00.00–05.94 清晰地图 · 坐标开场 ----------
    {
      const inkO = t < T.inkOut[0] ? 1 : 1 - E.apple(prog(t, T.inkOut[0], T.inkOut[1]));
      el.inkScene.style.visibility = inkO > 0.001 ? 'visible' : 'hidden';
      el.inkScene.style.opacity = n(inkO);
      if (inkO > 0.001) {
        const p = E.inOutSine(prog(t, 0, 6.0));
        // 以黄山坐标（画面正中）为原点缓慢推进，坐标光点始终落在同一处
        el.inkBg.style.transform = `translate3d(${n(lerp(-5, 5, p))}px, 0, 0) scale(${n(lerp(1.08, 1.16, p))})`;
        el.inkBg.style.opacity = n(lerp(0.62, 1, E.apple(prog(t, T.inkFadeIn[0], T.inkFadeIn[1]))));
        el.inkShade.style.opacity = n(lerp(0.84, 1, E.apple(prog(t, 0, 1.0))));
        // 顶部微文案
        const topO = E.apple(prog(t, 0.50, 1.25)) * (1 - E.apple(prog(t, 4.35, 4.95)));
        el.inkTopline.style.opacity = n(topO);
        el.inkTopright.style.opacity = n(0.8 * topO);
        // 橙色光点
        const li = E.apple(prog(t, T.lightIn[0], T.lightIn[1]));
        const lo = 1 - E.apple(prog(t, 4.76, 5.38));
        const breathe = 1 + 0.05 * Math.sin((t - 1) * 2.4);
        const burst = 1 + 1.9 * E.apple(prog(t, T.reveal[0], T.reveal[0] + 0.46));
        const ls = lerp(0.1, 1, spring(prog(t, T.lightIn[0], T.lightIn[1] + 0.05), 0.82)) * breathe * burst;
        el.inkLight.style.opacity = n(li * lo);
        el.inkLight.style.transform = `scale(${n(ls)})`;
        // 涟漪
        el.inkRipples.forEach((r, i) => {
          const s = T.ripples[i];
          const p = prog(t, s, s + 2.7);
          if (p > 0 && p < 1) {
            r.style.opacity = n(0.52 * Math.pow(1 - p, 1.35));
            r.style.transform = `scale(${n(lerp(0.12, 2.9, E.outCubic(p)))})`;
          } else r.style.opacity = '0';
        });
        // 坐标
        const ci = E.apple(prog(t, T.coordIn[0], T.coordIn[1]));
        const co = 1 - E.apple(prog(t, 4.58, 5.14));
        el.inkCoordBlock.style.opacity = n(ci * co);
        el.inkCoordBlock.style.transform = `translate3d(0, ${n((1 - ci) * 12 - (1 - co) * 8)}px, 0)`;
        // 大标题
        const ks = E.apple(prog(t, T.otKickIn[0], T.otKickIn[1]));
        const ko = 1 - E.apple(prog(t, T.otOut[0], T.otOut[0] + 0.5));
        el.otKicker.style.transform = `translate3d(0, ${n((1 - ks) * 115)}%, 0)`;
        el.otKicker.parentElement.style.opacity = n(ko);
        const ts = E.apple(prog(t, T.otTitleIn[0], T.otTitleIn[1]));
        const to = E.apple(prog(t, T.otOut[0] + 0.04, T.otOut[1]));
        el.otTitle.style.transform = `translate3d(0, ${n((1 - ts) * 114 - to * 114)}%, 0)`;
        el.otTitle.style.opacity = n(1 - 0.85 * to);
        el.otRule.style.transform = `scaleX(${n(E.apple(prog(t, T.otRuleIn[0], T.otRuleIn[1])) * (1 - E.apple(prog(t, T.otOut[0], T.otOut[0] + 0.42))))})`;
        el.otRule.style.opacity = n(1 - E.apple(prog(t, T.otOut[0], T.otOut[0] + 0.42)));
      }
    }

    // ---------- 圆蒙版揭示全国清晰地图 ----------
    {
      const rp = E.apple(prog(t, T.reveal[0], T.reveal[1]));
      // 以实测几何（画面外接圆）为单位扩张圆形蒙版，保证 0.8s 内全程可见扩张过程
      const Rpx = rp * CIRCLE_REF * 0.80;
      const rPct = 150 * rp;
      const fgO = 1 - E.apple(prog(t, T.wash[0], T.wash[1]));
      const showFog = t >= T.reveal[0] && fgO > 0.001;
      el.fogbgScene.style.visibility = showFog ? 'visible' : 'hidden';
      el.fogbgScene.style.opacity = n(fgO);
      el.fogbgScene.style.clipPath = showFog ? `circle(${n(Rpx)}px at 50% 50%)` : 'circle(0px at 50% 50%)';
      el.fogbgScene.style.webkitClipPath = el.fogbgScene.style.clipPath;
      if (showFog) {
        const p = E.inOutSine(prog(t, T.reveal[0], 12.2));
        const s = lerp(1.01, 1.14, p);
        el.fogbgCam.style.transform = `translate3d(${n(lerp(-14, 14, p))}px, ${n(lerp(2, -5, p))}px, 0) scale(${n(s)})`;
      }
      // 极细橙色光圈
      const rimShow = t >= T.reveal[0] - 0.02 && t <= T.reveal[1] + 0.10;
      if (rimShow) {
        const R = Rpx;
        el.revealRim.style.width = `${n(R * 2)}px`;
        el.revealRim.style.height = `${n(R * 2)}px`;
        const ro = clamp((t - T.reveal[0] + 0.02) / 0.10) * (1 - E.apple(prog(t, T.reveal[0] + 0.46, T.reveal[1] + 0.10)));
        el.revealRim.style.opacity = n(0.92 * ro);
      } else el.revealRim.style.opacity = '0';
    }

    // ---------- 品牌面板 ----------
    {
      const active = t >= T.panelIn[0] - 0.02 && t <= T.panelOut[1] + 0.05;
      el.brandPanel.style.visibility = active ? 'visible' : 'hidden';
      if (active) {
        const pin = E.apple(prog(t, T.panelIn[0], T.panelIn[1]));
        const pout = E.apple(prog(t, T.panelOut[0], T.panelOut[1]));
        const x = lerp(-660, 0, pin);
        el.brandPanel.style.transform = `translate3d(${n(x - 660 * pout)}px, 0, 0)`;
        const tOut = 1 - E.apple(prog(t, T.bpTextOut[0], T.bpTextOut[1]));
        el.bpTop.style.opacity = n(E.apple(prog(t, T.bpTop[0], T.bpTop[1])) * tOut);
        el.bpTop.style.transform = `translate3d(0, ${n((1 - E.apple(prog(t, T.bpTop[0], T.bpTop[1]))) * 8)}px, 0)`;
        el.bpMain.style.opacity = n(tOut);
        const ks = E.apple(prog(t, T.bpKick[0], T.bpKick[1]));
        el.bpKicker.style.transform = `translate3d(0, ${n((1 - ks) * 115)}%, 0)`;
        el.bpKicker.parentElement.style.opacity = n(ks);
        rise(el.bpTitle, t, T.bpTitle[0], T.bpTitle[1]);
        el.bpRule.style.transform = `scaleX(${n(E.apple(prog(t, T.bpRule[0], T.bpRule[1])))})`;
        el.bpRule.style.opacity = n(E.apple(prog(t, T.bpRule[0], T.bpRule[0] + 0.25)));
        rise(el.bpTagline, t, T.bpTag[0], T.bpTag[1]);
        const wo = E.apple(prog(t, T.bpWords[0], T.bpWords[1]));
        el.bpWords.style.opacity = n(wo);
        el.bpWords.style.transform = `translate3d(0, ${n((1 - wo) * 10)}px, 0)`;
        const fo = E.apple(prog(t, T.bpFoot[0], T.bpFoot[1]));
        el.bpFoot.style.opacity = n(fo);
        el.bpFoot.style.transform = `translate3d(0, ${n((1 - fo) * 8)}px, 0)`;
      }
    }

    // ---------- 真实界面：默认清晰地图 → 点开「迷雾」单独演示 → 关闭回到清晰地图 ----------
    {
      const appO = E.apple(prog(t, T.appIn[0], T.appIn[1])) * (1 - E.apple(prog(t, T.appOut[0], T.appOut[1])));
      const appActive = appO > 0.001;
      el.appScene.style.visibility = appActive ? 'visible' : 'hidden';
      el.appScene.style.opacity = n(appO);
      if (appActive) {
        const c = appCam(t);
        el.appCam.style.transform = `translate3d(${n(c.tx)}px, ${n(c.ty)}px, 0) scale(${n(c.s)})`;
        const seqVisible = t >= T.fogClick1 && t < T.fogToStill[1] + 0.02;
        const fi = fogFrameAt(t);
        if (fi >= 0 && seqVisible) {
          await loadSeq('fog', el.appSeq, fi);
          const so = t < T.fogToStill[0] ? 1 : 1 - E.apple(prog(t, T.fogToStill[0], T.fogToStill[1]));
          el.appSeq.style.opacity = n(so);
          el.appSeq.style.visibility = so > 0.001 ? 'visible' : 'hidden';
        } else {
          el.appSeq.style.opacity = '0';
          el.appSeq.style.visibility = 'hidden';
        }
      }
    }
    // 字幕 01
    setCaption(el.cap1, el.cap1Title, el.cap1Sub, t, T.cap1In[0], T.cap1In[1], T.cap1Out[0], T.cap1Out[1]);

    // app 光标
    {
      const c = appCursor(t);
      const clicks = [T.fogClick1, T.fogOffClick, T.statsClick];
      const show = c.o > 0.001;
      el.appCursor.style.visibility = show ? 'visible' : 'hidden';
      el.appCursor.style.opacity = n(c.o);
      if (show) {
        el.appCursor.style.transform = `translate3d(${n(c.x)}px, ${n(c.y)}px, 0)`;
        el.appHalo.style.transform = `scale(${n(pressState(t, clicks))})`;
        const rr = rippleState(t, clicks);
        el.appRipple.style.transform = `scale(${n(rr.scale)})`;
        el.appRipple.style.opacity = n(rr.opacity);
      }
    }

    // ---------- 纸质舞台 ----------
    {
      const stageO = E.apple(prog(t, T.paperIn[0], T.paperIn[1])) * (1 - E.apple(prog(t, T.paperOut[0], T.paperOut[1])));
      const paperActive = t >= T.paperIn[0] - 0.01 && t < T.paperOut[1] + 0.02 && stageO > 0.001;
      el.paperStage.style.visibility = paperActive ? 'visible' : 'hidden';
      el.paperStage.style.opacity = n(stageO);
      el.cardCursor.style.visibility = 'hidden';
      if (paperActive) {
        // 舞台相机：极缓推进，退场时微推
        const push = E.inOutSine(prog(t, T.paperIn[0], T.paperOut[0]));
        let s = lerp(1.0, 1.022, push);
        s = lerp(s, 1.038, E.apple(prog(t, T.paperOut[0], T.paperOut[1])));
        const tx = lerp(0, -8, push);
        const ty = lerp(0, -3, push);
        el.stageCam.style.transform = `translate3d(${n(tx)}px, ${n(ty)}px, 0) scale(${n(s)})`;

        // ---- 统计 / 徽章 同一卡位 ----
        const statsIn = E.apple(prog(t, T.statsIn[0], T.statsIn[1]));
        const statsOut = E.apple(prog(t, T.statsOut[0], T.statsOut[1]));
        const badgeIn = E.apple(prog(t, T.badgeIn[0], T.badgeIn[1]));
        const badgeOut = E.apple(prog(t, T.badgeOut[0], T.badgeOut[1]));
        const statsO = statsIn * (1 - statsOut);
        const badgeO = badgeIn * (1 - badgeOut);
        const slotO = statsIn * (1 - badgeOut);
        el.cardSlot.style.opacity = n(slotO);
        el.cardSlot.style.visibility = slotO > 0.001 ? 'visible' : 'hidden';
        el.statsInner.style.opacity = n(statsO);
        el.badgeInner.style.opacity = n(badgeO);
        if (slotO > 0.001) {
          // 2.5D 透视倾斜，随时间缓慢回正
          let ry, rx;
          if (t < T.statsOut[0]) {
            const p = E.apple(prog(t, T.statsIn[0], 26.0));
            ry = lerp(-5.2, -1.4, p);
            rx = lerp(2.0, 0.55, p);
          } else {
            const p1 = E.apple(prog(t, T.statsOut[0], 26.25));
            const p2 = E.apple(prog(t, 26.25, T.badgeOut[0]));
            ry = lerp(lerp(-1.4, -3.6, p1), -0.9, p2);
            rx = lerp(lerp(0.55, 1.35, p1), 0.35, p2);
          }
          el.cardTilt.style.transform = `perspective(1400px) rotateY(${n(ry)}deg) rotateX(${n(rx)}deg)`;
          const z = cardZoomState(t);
          const enterY = (1 - statsIn) * 34;
          el.cardZoom.style.transform = `translate3d(${n(z.x)}px, ${n(z.y + enterY)}px, 0) scale(${n(z.s)})`;
        }
        // 统计数字计数 & 柱状图生长
        if (statsO > 0.001) {
          for (let i = 0; i < 4; i += 1) {
            const p = E.apple(prog(t, T.countStart + i * 0.075, T.countStart + i * 0.075 + 0.74));
            el.ovNums[i].textContent = String(Math.round(STAT_VALUES[i] * p));
            const py = spring(prog(t, T.ybarStart + i * 0.065, T.ybarStart + i * 0.065 + 0.78), 0.78);
            el.ovYBars[i].style.transform = `scaleY(${n(Math.max(0.0001, py))})`;
            const px = spring(prog(t, T.cbarStart + i * 0.065, T.cbarStart + i * 0.065 + 0.78), 0.78);
            el.ovCBars[i].style.transform = `scaleX(${n(Math.max(0.0001, px))})`;
          }
        }
        // 徽章真实序列帧
        if (badgeO > 0.001) {
          const bf = badgeFrameAt(t);
          await loadSeq('badge', el.badgeImg, bf);
        }

        // ---- 中国制霸 ----
        const cqIn = E.apple(prog(t, T.conquestIn[0], T.conquestIn[1]));
        const cqO = E.apple(prog(t, T.conquestIn[0], T.conquestIn[1]));
        el.conquestWrap.style.opacity = n(cqO);
        el.conquestWrap.style.visibility = cqO > 0.001 ? 'visible' : 'hidden';
        if (cqO > 0.001) {
          const pc = E.apple(prog(t, T.conquestIn[0], 35.9));
          const ry = lerp(-3.3, -0.5, pc);
          const rx = lerp(1.25, 0.25, pc);
          const press = 1 - 0.006 * pulse(t, T.reportClick, 0.2);
          const enterY = (1 - cqIn) * 36;
          const enterS = lerp(0.93, 1, cqIn) * press;
          el.conquestTilt.style.transform = `perspective(1400px) rotateY(${n(ry)}deg) rotateX(${n(rx)}deg)`;
          el.conquestZoom.style.transform = `translate3d(0, ${n(enterY)}px, 0) scale(${n(enterS * cqZoomState(t).s)})`;
        }

        // ---- 制霸战报 ----
        const dimO = E.apple(prog(t, T.reportDim[0], T.reportDim[1]));
        el.reportDim.style.opacity = n(dimO);
        const rpIn = spring(prog(t, T.reportIn[0], T.reportIn[1]), 0.82);
        const rpOp = E.apple(prog(t, T.reportIn[0], T.reportIn[0] + 0.34));
        el.reportWrap.style.opacity = n(rpOp);
        el.reportWrap.style.visibility = rpOp > 0.001 ? 'visible' : 'hidden';
        if (rpOp > 0.001) {
          const pr = E.apple(prog(t, T.reportIn[0], 38.0));
          const ry = lerp(-2.6, 0.3, pr);
          const rx = lerp(1.1, 0.15, pr);
          const zs = lerp(1, 1.055, E.apple(prog(t, T.reportZoom[0], T.reportZoom[1])));
          el.reportTilt.style.transform = `perspective(1400px) rotateY(${n(ry)}deg) rotateX(${n(rx)}deg)`;
          el.reportZoom.style.transform = `translate3d(0, ${n((1 - rpIn) * 44)}px, 0) scale(${n(lerp(0.86, 1, rpIn) * zs)})`;
        }
      }
    }
    // 字幕 02 / 03 / 04
    setCaption(el.cap2, el.cap2Title, el.cap2Sub, t, T.cap2In[0], T.cap2In[1], T.cap2Out[0], T.cap2Out[1]);
    setCaption(el.cap3, el.cap3Title, el.cap3Sub, t, T.cap3In[0], T.cap3In[1], T.cap3Out[0], T.cap3Out[1]);
    setCaption(el.cap4, el.cap4Title, el.cap4Sub, t, T.cap4In[0], T.cap4In[1], T.cap4Out[0], T.cap4Out[1]);

    // 纸质舞台光标
    {
      const c = cardCursor(t);
      const clicks = [T.medalClick, T.conquestClick, T.reportClick];
      const show = c.o > 0.001 && t < T.paperOut[0] + 0.05;
      el.cardCursor.style.visibility = show ? 'visible' : 'hidden';
      if (show) {
        el.cardCursor.style.opacity = n(c.o);
        el.cardCursor.style.transform = `translate3d(${n(c.x)}px, ${n(c.y)}px, 0)`;
        el.cardHalo.style.transform = `scale(${n(pressState(t, clicks))})`;
        const rr = rippleState(t, clicks);
        el.cardRipple.style.transform = `scale(${n(rr.scale)})`;
        el.cardRipple.style.opacity = n(rr.opacity);
      }
    }

    // ---------- 双端 ----------
    {
      const dualO = E.apple(prog(t, T.dualIn[0], T.dualIn[1])) * (1 - E.apple(prog(t, T.dualOut[0], T.dualOut[1])));
      const active = t >= T.dualIn[0] - 0.01 && t <= T.dualOut[1] + 0.03 && dualO > 0.001;
      el.dualScene.style.visibility = active ? 'visible' : 'hidden';
      el.dualScene.style.opacity = n(dualO);
      if (active) {
        const p = E.inOutSine(prog(t, T.dualIn[0], T.dualOut[1]));
        el.dualCam.style.transform = `translate3d(0, ${n(lerp(6, -4, p))}px, 0) scale(${n(lerp(1.0, 1.03, p))})`;
        // 标题
        const ko = 1 - E.apple(prog(t, T.dualHeadOut[0], T.dualHeadOut[1]));
        const ks = E.apple(prog(t, T.dualKick[0], T.dualKick[1]));
        el.dhKicker.style.transform = `translate3d(0, ${n((1 - ks) * 115 - (1 - ko) * 30)}%, 0)`;
        el.dhKicker.parentElement.style.opacity = n(ko);
        const ts = E.apple(prog(t, T.dualTitle[0], T.dualTitle[1]));
        el.dhTitle.style.transform = `translate3d(0, ${n((1 - ts) * 114 - (1 - ko) * 30)}%, 0)`;
        el.dhTitle.parentElement.style.opacity = n(ko);
        // 双窗
        const outP = E.apple(prog(t, T.dualOut[0] - 0.05, T.dualOut[1]));
        const side = (item, tiltEl, t0, t1, dir, tiltSign) => {
          const pin = E.apple(prog(t, t0, t1));
          const o = E.apple(prog(t, t0, t0 + 0.55));
          item.style.opacity = n(o);
          item.style.transform = `translate3d(${n(dir * 46 * (1 - pin))}px, ${n(30 * (1 - pin) - 14 * outP)}px, 0) scale(${n(1 - 0.012 * outP)})`;
          const pt = E.apple(prog(t, t0, 42.85));
          const ry = lerp(tiltSign * 5.4, tiltSign * 1.1, pt);
          const rx = lerp(1.5, 0.3, pt);
          tiltEl.style.transform = `perspective(1600px) rotateY(${n(ry)}deg) rotateX(${n(rx)}deg)`;
        };
        side(el.dualLeft, el.dualLeftTilt, T.dualLeft[0], T.dualLeft[1], -1, 1);
        side(el.dualRight, el.dualRightTilt, T.dualRight[0], T.dualRight[1], 1, -1);
        const lo = E.apple(prog(t, T.dualLabels[0], T.dualLabels[1]));
        for (const lab of [el.labelLeft, el.labelRight]) {
          lab.style.opacity = n(lo);
          lab.style.transform = `translate3d(0, ${n((1 - lo) * 8)}px, 0)`;
        }
      }
    }

    // ---------- 收束终幕 ----------
    {
      const active = t >= T.finalStart - 0.01;
      el.finalScene.style.visibility = active ? 'visible' : 'hidden';
      if (active) {
        const pz = E.inOutSine(prog(t, T.finalStart, 48.9));
        el.finalZoom.style.transform = `scale(${n(lerp(1.0, 1.035, pz))})`;
        el.finalContent.style.opacity = n(1 - E.apple(prog(t, T.finOut[0], T.finOut[1])));

        const co = E.apple(prog(t, T.finCoord[0], T.finCoord[1]));
        el.finalCoord.style.opacity = n(co);
        el.finalCoord.style.transform = `translate3d(0, ${n((1 - co) * 9)}px, 0)`;

        const lo = E.apple(prog(t, T.finLogo[0], T.finLogo[1]));
        el.finalLogo.style.opacity = n(lo);
        const ps = E.apple(prog(t, T.finSeal[0], T.finSeal[1]));
        el.finalSeal.style.opacity = n(ps);
        el.finalSeal.style.transform = `translate3d(0, ${n((1 - ps) * 10)}px, 0) scale(${n(lerp(0.86, 1, ps))})`;
        rise(el.finalWord, t, T.finWord[0], T.finWord[1]);

        const eo = E.apple(prog(t, T.finSubEn[0], T.finSubEn[1]));
        el.finalSubEn.style.opacity = n(eo);
        el.finalRule.style.transform = `scaleX(${n(E.apple(prog(t, T.finRule[0], T.finRule[1])))})`;
        el.finalRule.style.opacity = n(E.apple(prog(t, T.finRule[0], T.finRule[0] + 0.22)));
        // 遮罩内元素：入场前隐藏，避免文字从遮罩下方露出
        const maskHide = (elNode, start, dur = 0.26) => { elNode.parentElement.style.opacity = n(E.apple(prog(t, start, start + dur))); };
        maskHide(el.finalWord, T.finWord[0]);
        maskHide(el.finalTagline, T.finTag[0]);
        maskHide(el.finalSite, T.finSite[0]);
        rise(el.finalTagline, t, T.finTag[0], T.finTag[1]);
        rise(el.finalSite, t, T.finSite[0], T.finSite[1]);
        el.finalPlatforms.style.opacity = n(E.apple(prog(t, T.finPlatforms[0], T.finPlatforms[1])));
        el.corners.forEach((c) => { c.style.opacity = n(E.apple(prog(t, T.finCorners[0], T.finCorners[1]))); });
      }
    }
    return t;
  }

  // ================= 初始化与预加载 =================
  window.__setTime = setTime;
  window.__DURATION = DURATION;
  window.__READY = false;
  el.appSeq.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  el.badgeImg.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  async function preload() {
    if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch { /* ignore */ } }
    const imgs = [...document.querySelectorAll('img')].filter((im) => !im.id.includes('seq') && !im.id.includes('badge-seq'));
    await Promise.all(imgs.map((im) => {
      if (im.complete && im.naturalWidth > 0) return Promise.resolve();
      return new Promise((resolve) => { im.onload = () => resolve(); im.onerror = () => resolve(); });
    }));
    // 预取两段序列的首帧，保证首帧切换顺滑
    await Promise.all([
      new Promise((resolve) => { const i = new Image(); i.onload = resolve; i.onerror = resolve; i.src = '../assets/seq/fog_seq/f_000.jpg'; }),
      new Promise((resolve) => { const i = new Image(); i.onload = resolve; i.onerror = resolve; i.src = '../assets/seq/badge_seq/f_000.jpg'; }),
    ]);
    // 预取首帧后清掉占位 src
    el.appSeq.removeAttribute('src');
    el.badgeImg.removeAttribute('src');
    seqCache.fog.key = ''; seqCache.badge.key = '';
  }

  function setupPreview() {
    const params = new URLSearchParams(location.search);
    if (!params.has('preview')) return;
    document.body.classList.add('preview');
    const scrub = $('scrub'); const tc = $('timecode'); const btn = $('playBtn');
    let playing = false; let cur = 0; let startWall = 0; let startT = 0;
    const fmt = (x) => `${String(Math.floor(x / 60)).padStart(2, '0')}.${String(Math.floor(x % 60)).padStart(2, '0')}`;
    const render = async (x) => {
      cur = clamp(x, 0, DURATION);
      scrub.value = String(cur);
      tc.textContent = `${fmt(cur)} / ${fmt(DURATION)}`;
      await setTime(cur);
    };
    window.__previewSetTime = render;
    const tick = async () => {
      if (!playing) return;
      const t = startT + (performance.now() - startWall) / 1000;
      if (t >= DURATION) { playing = false; btn.textContent = '播放'; await render(DURATION); return; }
      await render(t);
      requestAnimationFrame(tick);
    };
    btn.onclick = async () => {
      playing = !playing;
      btn.textContent = playing ? '暂停' : '播放';
      if (playing) { startWall = performance.now(); startT = cur >= DURATION - 0.02 ? 0 : cur; requestAnimationFrame(tick); }
    };
    scrub.oninput = async () => { playing = false; btn.textContent = '播放'; await render(Number(scrub.value)); };
    render(0);
  }

  setupPreview();
  await preload();
  await setTime(0);
  window.__READY = true;
})();
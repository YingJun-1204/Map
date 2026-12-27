<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { observeMotion } from '../motion.js';
import { createGlobeGL } from '../globeGl.js';

const props = defineProps({
  footprints: { type: Array, default: () => [] },
});

const stageEl = ref(null);
const badgeEl = ref(null);
const apertureEl = ref(null);
const canvasEl = ref(null);

const validPoints = computed(() => (props.footprints || []).filter(
  (f) => Number.isFinite(Number(f.lat)) && Number.isFinite(Number(f.lng)),
));
const count = computed(() => validPoints.value.length);
const level = computed(() => {
  if (count.value >= 18) return { n: 3, lv: 'LV.3', name: '环宇客' };
  if (count.value >= 8) return { n: 2, lv: 'LV.2', name: '远行者' };
  return { n: 1, lv: 'LV.1', name: '初行者' };
});

/* ===================== 世界陆地掩码（160 × 76 位图） ===================== */
const RAD = Math.PI / 180;
const TAU = Math.PI * 2;
const COLS = 160;
const ROWS = 76;
const LAND_B64 = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAID/8/8/AwAAAAAAAAAAAAAAAAAAgD/4//8A4AEAAAAMAAAAAAAAAAwgH////wCAAAAAAOAAAAAAAAAAYAAPgP9/AAAAAALA/wEAAAAAAAD/GS+A/x8AAACAgf7//8EDAAD/4fF3+AP/PwAAPgDA/v///38Q/P///////////z8AFAABAAAAAAD7////////////HwYDAAAAAAAAAID///9/CAIcAAD4/v//////////gK///z/AARAAAPzs////////Hw8ABPD/f8APAAAAYPj//////z/AAAAB4P//wx8AAEAg/v//////H+AAAACA///nfwAA0Pz/////////YAAAAID///8/AADA/v///////78AAAAAAP7//8UAAMD/////////PwAAAAAA/v//BwAAgP+/Pv////8fAAAAAAD+//8BAACArx+c/////48BAAAAAP7//wAAAPBB3jz/////AwAAAAAA/v9/AAAA8IDyP////w9BAAAAAAD8/z8AAABgHnD/////P2MAAAAAAPj/PwAAAOAfAP////8fFAAAAAAA8P8PAAAA8H+G/////z8AAAAAAADAvwgAAADw///f////PwAAAAAAAKAfCAAAAPz/fz////8/AAAAAAAAQB8AAAAA/v//fsH//x8AAAAAAAAAHhAAAAD+///+h//+BwAAAAAAAAAeQQAAAP7///wDP34AAAAAAAAAAPgBAAAA/v//+QEefAAAAAAAAAAAgAcAAAD+//97AA74IAAAAAAAAAAABgAAAP7//w8ADuABAAAAAAAAAADEAwAA/v//fwAEwIAAAAAAAAAAAOg/AAD8//8/AAwQgAAAAAAAAAAAwP8AAPj8/z8AACCAAAAAAAAAAADA/wEAAPD/HwAAKAwAAAAAAAAAAOD/AwAA8P8PAAAwnwAAAAAAAAAA8P8PAADw/wcAACBuDAAAAAAAAADw/38AAOD/AwAAYAj5AAAAAAAAAPD//wAA4P8BAAAAAOAFAAAAAAAA4P//AADA/wEAAABU4AIAAAAAAADg//8AAMD/AwAAAAAAAAAAAAAAAMD/fwAAwP8DAAAAAJwAAAAAAAAAgP9/AADg/yMAAACAjwEAAAAAAAAA/38AAOD/MQAAAMD/AQAAAAAAAAD+PwAAwH8wAAAA4P8DAAAAAAAAAP4fAADA/xgAAAD4/wcAAAAAAAAA/gcAAIB/EAAAAPj/DwAAAAAAAAD+AwAAgH8AAAAA+P8PAAAAAAAAAP8DAAAAPwAAAAD4/w8AAAAAAAAA/wEAAAAfAAAAAPj5DwAAAAAAAAD/AAAAAAEAAAAAGPAHAAAAAAAAAH8AAAAAAAAAAAAAwAcgAAAAAACADwAAAAAAAAAAAAAAAGAAAAAAAIAHAAAAAAAAAAAAAAADEAAAAAAAAAcAAAAAAAAAAAAAAAAYAAAAAACAAwAAAAAAAAAAAAAAAAwAAAAAAMADAAAAAAAAAAAAAAAAAAAAAAAAgAEAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAA4Bfw////AQAAAAAAAAANAAAAAMD/f/7///9/AAAAAAAYAB0AAPj///////////8PAAD4f/j/DwAA/v///////////wMAwP///z8AAPj/////////////AQDh////PwAc+/////////////8AAPj/////D+D//////////////wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

function decodeDots() {
  const bin = atob(LAND_B64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const xs = [];
  const ys = [];
  const zs = [];
  for (let r = 0; r < ROWS; r += 1) {
    const lat = (90 - (r + 0.5) * (180 / ROWS)) * RAD;
    const cl = Math.cos(lat);
    const sl = Math.sin(lat);
    for (let c = 0; c < COLS; c += 1) {
      const bit = r * COLS + c;
      if (!(bytes[bit >> 3] & (1 << (bit & 7)))) continue;
      const lon = (-180 + (c + 0.5) * (360 / COLS)) * RAD;
      xs.push(cl * Math.sin(lon));
      ys.push(sl);
      zs.push(cl * Math.cos(lon));
    }
  }
  return { xs: Float32Array.from(xs), ys: Float32Array.from(ys), zs: Float32Array.from(zs), n: xs.length };
}

/** 160×76 的 0/255 陆地掩码（给 WebGL 纹理用，行序同点阵解码：北 → 南） */
function buildLandMask() {
  const bin = atob(LAND_B64);
  const mask = new Uint8Array(COLS * ROWS);
  for (let i = 0; i < mask.length; i += 1) {
    const b = bin.charCodeAt(i >> 3);
    mask[i] = (b & (1 << (i & 7))) ? 255 : 0;
  }
  return mask;
}

function unitVec(lat, lon) {
  const la = lat * RAD;
  const lo = lon * RAD;
  const cl = Math.cos(la);
  return { x: cl * Math.sin(lo), y: Math.sin(la), z: cl * Math.cos(lo) };
}

function buildModel(fps) {
  const list = (fps || [])
    .filter((f) => Number.isFinite(Number(f.lat)) && Number.isFinite(Number(f.lng)))
    .map((f, i) => ({
      lat: Number(f.lat),
      lng: Number(f.lng),
      date: f.visitDate || '',
      order: i,
      id: f.id ?? i,
    }));
  // 按到访日期先后连线（同日期保持接口原顺序）
  list.sort((a, b) => {
    if (a.date && b.date && a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.date && !b.date) return -1;
    if (!a.date && b.date) return 1;
    return a.order - b.order;
  });
  const trimmed = list.slice(0, 64);
  const pins = trimmed.map((p) => unitVec(p.lat, p.lng));
  const arcs = [];
  for (let i = 0; i + 1 < pins.length; i += 1) {
    const a = pins[i];
    const b = pins[i + 1];
    const d = clamp(a.x * b.x + a.y * b.y + a.z * b.z, -1, 1);
    const om = Math.acos(d);
    if (om < 0.012) continue; // 同一地点重复打卡不画弧
    arcs.push({ a, b, om, so: Math.sin(om) || 1 });
  }
  // 视角中心：足迹单位向量的平均方向；区域视角按分布范围自动拉近
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const v of pins) { cx += v.x; cy += v.y; cz += v.z; }
  let len = Math.sqrt(cx * cx + cy * cy + cz * cz);
  if (len < 1e-6) { const d = unitVec(30, 106); cx = d.x; cy = d.y; cz = d.z; len = 1; }
  cx /= len; cy /= len; cz /= len;
  const centerLat = Math.asin(clamp(cy, -1, 1)) / RAD;
  const centerLon = Math.atan2(cx, cz) / RAD;
  let spread = 0;
  for (const v of pins) {
    const ang = Math.acos(clamp(v.x * cx + v.y * cy + v.z * cz, -1, 1));
    if (ang > spread) spread = ang;
  }
  const k = clamp(0.30 / Math.max(spread, 0.06), 1.0, 1.85);
  return { pins, arcs, centerLat, centerLon, k };
}

let cleanup = null;

onMounted(() => {
  let canvas = canvasEl.value;
  const stage = stageEl.value;
  const badge = badgeEl.value;
  const aperture = apertureEl.value;
  if (!canvas || !canvas.getContext) return;

  // 优先用 WebGL 片元着色器渲染整颗地球；环境不支持（无 WebGL / 无导数扩展 / 无 highp）时沿用 Canvas 2D 版
  let glRenderer;
  try {
    glRenderer = createGlobeGL(canvas, { land: buildLandMask() });
  } catch (error) {
    console.warn('足迹徽章将使用 Canvas 2D', error);
  }
  const glMode = Boolean(glRenderer);
  let ctx = null;
  if (!glMode) {
    // 着色器编译失败时原画布仍可能绑定着 WebGL，换用干净的 2D 画布。
    const fallback = canvas.cloneNode(false);
    canvas.replaceWith(fallback);
    canvas = fallback;
    ctx = canvas.getContext('2d');
    if (!ctx) return;
  }
  canvas.dataset.globeRenderer = glMode ? 'webgl' : 'canvas2d';

  const dots = glMode
    ? { xs: new Float32Array(0), ys: new Float32Array(0), zs: new Float32Array(0), n: 0 }
    : decodeDots();
  const dotN = dots.n;
  const dotSX = new Float32Array(dotN);
  const dotSY = new Float32Array(dotN);
  const dotR = new Float32Array(dotN);
  const dotB = new Uint8Array(dotN);
  const BUCKET_COLORS = ['rgba(212,186,138,0.36)', 'rgba(230,205,156,0.70)', 'rgba(246,226,184,0.97)'];
  const TMP = { x: 0, y: 0, z: 0 };

  let reducedMotion = false;
  let lost = false;
  let yaw = -106 * RAD;
  let pitch = 30 * RAD;
  let viewK = 1.4;
  let targetK = 1.4;
  let tween = null;
  let vyaw = 0;
  let dragging = false;
  let lastPX = 0;
  let lastPY = 0;
  let lastPT = 0;
  let autoResumeAt = 0;
  let levelChangedAt = performance.now();
  let pinVectors = [];
  let arcInfos = [];

  /* 镶嵌窗星尘 */
  const stars = [];
  {
    let seed = 20261224;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 52; i += 1) {
      const ang = rnd() * TAU;
      const dist = 0.30 + rnd() * 0.17;
      stars.push({ x: Math.cos(ang) * dist, y: Math.sin(ang) * dist, r: 0.6 + rnd() * 1.1, ph: rnd() * TAU });
    }
  }

  /* 画布尺寸 */
  let W = 0;
  let H = 0;
  let DPR = 1;
  const resize = () => {
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (!cw || !ch) return;
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = cw;
    H = ch;
    if (glMode) {
      // WebGL 由渲染器自己按设备像素比设置 drawingBuffer
      glRenderer.resize();
      return;
    }
    canvas.width = Math.max(1, Math.round(W * DPR));
    canvas.height = Math.max(1, Math.round(H * DPR));
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  };
  const ensureSize = () => {
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (!cw || !ch) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cw !== W || ch !== H || dpr !== DPR) resize();
  };

  /* 投影 */
  let cyv = 1; let syv = 0; let cpv = 1; let spv = 0;
  const syncTrig = () => {
    cyv = Math.cos(yaw); syv = Math.sin(yaw);
    cpv = Math.cos(pitch); spv = Math.sin(pitch);
  };
  const projUnit = (x, y, z, out) => {
    const x1 = x * cyv + z * syv;
    const z1 = z * cyv - x * syv;
    out.x = x1;
    out.y = y * cpv - z1 * spv;
    out.z = y * spv + z1 * cpv;
    return out;
  };
  const projLL = (latDeg, lonDeg, out) => {
    const la = latDeg * RAD;
    const lo = lonDeg * RAD;
    const cl = Math.cos(la);
    return projUnit(cl * Math.sin(lo), Math.sin(la), cl * Math.cos(lo), out);
  };

  /* ---------------- 绘制 ---------------- */
  const draw = (now) => {
    if (!W || !H) return;
    if (glMode) {
      glRenderer.render({ now, yaw, pitch, viewK, appearAt: levelChangedAt });
      return;
    }
    const S = Math.min(W, H);
    const cx = W / 2;
    const cy = H / 2;
    const R = S * 0.415;
    const K = viewK;
    const RS = R * K;
    const haloA = clamp(1.2 - K, 0.18, 1);

    ctx.clearRect(0, 0, W, H);

    const bg = ctx.createRadialGradient(cx - S * 0.1, cy - S * 0.14, S * 0.04, cx, cy, S * 0.7);
    bg.addColorStop(0, '#1e3644');
    bg.addColorStop(0.55, '#0f1f2a');
    bg.addColorStop(1, '#060d12');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    for (let si = 0; si < stars.length; si += 1) {
      const st = stars[si];
      if (Math.sqrt(st.x * st.x + st.y * st.y) * S < R * 1.02) continue;
      const sa = 0.16 + 0.34 * (0.5 + 0.5 * Math.sin(now * 0.0015 + st.ph));
      ctx.fillStyle = `rgba(216,232,242,${sa.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(cx + st.x * S, cy + st.y * S, st.r, 0, TAU);
      ctx.fill();
    }

    const haloR0 = Math.max(R * 0.88, RS);
    const halo = ctx.createRadialGradient(cx, cy, haloR0, cx, cy, RS * 1.22);
    halo.addColorStop(0, 'rgba(255,190,124,0)');
    halo.addColorStop(0.34, `rgba(255,186,116,${(0.24 * haloA).toFixed(3)})`);
    halo.addColorStop(1, 'rgba(255,170,100,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(R * 1.24, RS * 1.24), 0, TAU);
    ctx.fill();

    const sea = ctx.createRadialGradient(cx - RS * 0.38, cy - RS * 0.42, RS * 0.06, cx, cy, RS * 1.03);
    sea.addColorStop(0, '#2d5061');
    sea.addColorStop(0.44, '#17323f');
    sea.addColorStop(0.8, '#0b1b25');
    sea.addColorStop(1, '#07121a');
    ctx.beginPath();
    ctx.arc(cx, cy, RS, 0, TAU);
    ctx.fillStyle = sea;
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, RS * 1.002, 0, TAU);
    ctx.clip();

    /* 经纬网 */
    ctx.lineWidth = Math.max(0.6, R * 0.006);
    ctx.strokeStyle = 'rgba(174,208,222,0.085)';
    let latL; let lonL; let pen; let ss; let X; let Y;
    for (latL = -60; latL <= 60; latL += 30) {
      ctx.beginPath();
      pen = false;
      for (lonL = -180; lonL <= 180; lonL += 6) {
        projLL(latL, lonL, TMP);
        if (TMP.z <= 0.035) { pen = false; continue; }
        ss = RS * (1 + 0.075 * TMP.z);
        X = cx + TMP.x * ss; Y = cy - TMP.y * ss;
        if (!pen) { ctx.moveTo(X, Y); pen = true; } else ctx.lineTo(X, Y);
      }
      ctx.stroke();
    }
    for (lonL = -180; lonL < 180; lonL += 30) {
      ctx.beginPath();
      pen = false;
      for (latL = -78; latL <= 78; latL += 6) {
        projLL(latL, lonL, TMP);
        if (TMP.z <= 0.035) { pen = false; continue; }
        ss = RS * (1 + 0.075 * TMP.z);
        X = cx + TMP.x * ss; Y = cy - TMP.y * ss;
        if (!pen) { ctx.moveTo(X, Y); pen = true; } else ctx.lineTo(X, Y);
      }
      ctx.stroke();
    }

    /* 点阵陆地 */
    const dxa = dots.xs; const dya = dots.ys; const dza = dots.zs;
    let i; let x1; let z1; let y2; let z2; let sc;
    for (i = 0; i < dotN; i += 1) {
      x1 = dxa[i] * cyv + dza[i] * syv;
      z1 = dza[i] * cyv - dxa[i] * syv;
      y2 = dya[i] * cpv - z1 * spv;
      z2 = dya[i] * spv + z1 * cpv;
      if (z2 <= 0.035) { dotB[i] = 3; continue; }
      sc = RS * (1 + 0.075 * z2);
      dotSX[i] = cx + x1 * sc;
      dotSY[i] = cy - y2 * sc;
      dotR[i] = RS * (0.0052 + 0.0036 * z2);
      dotB[i] = z2 > 0.55 ? 2 : (z2 > 0.24 ? 1 : 0);
    }
    for (let b = 0; b < 3; b += 1) {
      ctx.beginPath();
      for (i = 0; i < dotN; i += 1) {
        if (dotB[i] !== b) continue;
        const rr = dotR[i];
        ctx.moveTo(dotSX[i] + rr, dotSY[i]);
        ctx.arc(dotSX[i], dotSY[i], rr, 0, TAU);
      }
      ctx.fillStyle = BUCKET_COLORS[b];
      ctx.fill();
    }

    /* 足迹连线 */
    const SEG = 42;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (i = 0; i < arcInfos.length; i += 1) {
      const arc = arcInfos[i];
      pen = false;
      for (let k = 0; k <= SEG; k += 1) {
        const t = k / SEG;
        const w0 = Math.sin((1 - t) * arc.om) / arc.so;
        const w1 = Math.sin(t * arc.om) / arc.so;
        const lift = 1 + 0.085 * Math.sin(Math.PI * t);
        projUnit((arc.a.x * w0 + arc.b.x * w1) * lift,
          (arc.a.y * w0 + arc.b.y * w1) * lift,
          (arc.a.z * w0 + arc.b.z * w1) * lift, TMP);
        if (TMP.z <= 0.015) { pen = false; continue; }
        ss = RS * (1 + 0.075 * TMP.z);
        X = cx + TMP.x * ss; Y = cy - TMP.y * ss;
        if (pen) ctx.lineTo(X, Y); else { ctx.moveTo(X, Y); pen = true; }
      }
    }
    ctx.strokeStyle = 'rgba(255,166,98,0.5)';
    ctx.lineWidth = Math.max(1, R * 0.011);
    ctx.shadowColor = 'rgba(255,120,52,0.6)';
    ctx.shadowBlur = R * 0.11;
    ctx.stroke();
    ctx.shadowBlur = 0;

    /* 弧线上流动的微光 */
    for (i = 0; i < arcInfos.length; i += 1) {
      const a2 = arcInfos[i];
      const tt = (now * 0.00017 + i * 0.271) % 1;
      const wa = Math.sin((1 - tt) * a2.om) / a2.so;
      const wb = Math.sin(tt * a2.om) / a2.so;
      const lf = 1 + 0.085 * Math.sin(Math.PI * tt);
      projUnit((a2.a.x * wa + a2.b.x * wb) * lf,
        (a2.a.y * wa + a2.b.y * wb) * lf,
        (a2.a.z * wa + a2.b.z * wb) * lf, TMP);
      if (TMP.z <= 0.08) continue;
      ss = RS * (1 + 0.075 * TMP.z);
      X = cx + TMP.x * ss; Y = cy - TMP.y * ss;
      const gr = R * 0.05 * (0.75 + 0.4 * TMP.z);
      const cg = ctx.createRadialGradient(X, Y, 0, X, Y, gr);
      cg.addColorStop(0, 'rgba(255,242,214,0.95)');
      cg.addColorStop(0.35, 'rgba(255,164,96,0.7)');
      cg.addColorStop(1, 'rgba(255,130,60,0)');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(X, Y, gr, 0, TAU);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,248,230,0.95)';
      ctx.beginPath();
      ctx.arc(X, Y, gr * 0.28, 0, TAU);
      ctx.fill();
    }

    /* 足迹点 */
    for (i = 0; i < pinVectors.length; i += 1) {
      const ap = clamp((now - levelChangedAt - Math.min(i, 36) * 45) / 460, 0, 1);
      if (ap <= 0) continue;
      const ease = 1 - Math.pow(1 - ap, 3);
      const pv = pinVectors[i];
      const q = projUnit(pv.x, pv.y, pv.z, TMP);
      if (q.z <= 0.05) continue;
      ss = RS * (1 + 0.075 * q.z);
      X = cx + q.x * ss; Y = cy - q.y * ss;
      const isLast = i === pinVectors.length - 1;
      const glowR = R * (0.052 + 0.024 * q.z) * (isLast ? 1.24 : 1);
      const pg = ctx.createRadialGradient(X, Y, 0, X, Y, glowR * 1.9);
      pg.addColorStop(0, `rgba(255,152,88,${(0.58 * ease).toFixed(3)})`);
      pg.addColorStop(1, 'rgba(255,120,60,0)');
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.arc(X, Y, glowR * 1.9, 0, TAU);
      ctx.fill();

      const ph = (now * 0.00055 + i * 0.173) % 1;
      const pr = R * (0.016 + ph * 0.062) * ease;
      ctx.strokeStyle = `rgba(255,182,116,${((1 - ph) * 0.72 * ease).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.8, R * 0.006);
      ctx.beginPath();
      ctx.arc(X, Y, pr, 0, TAU);
      ctx.stroke();

      const cr = R * (0.0155 + 0.006 * q.z) * ease * (isLast ? 1.16 : 1);
      ctx.fillStyle = 'rgba(255,122,66,0.98)';
      ctx.beginPath();
      ctx.arc(X, Y, cr, 0, TAU);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,238,212,0.98)';
      ctx.beginPath();
      ctx.arc(X - cr * 0.16, Y - cr * 0.2, cr * 0.46, 0, TAU);
      ctx.fill();
    }

    ctx.restore();

    /* 球缘压暗与冷月反光 */
    const limb = ctx.createRadialGradient(cx, cy, RS * 0.6, cx, cy, RS);
    limb.addColorStop(0, 'rgba(0,0,0,0)');
    limb.addColorStop(0.82, 'rgba(4,10,14,0.16)');
    limb.addColorStop(1, 'rgba(3,8,12,0.66)');
    ctx.fillStyle = limb;
    ctx.beginPath();
    ctx.arc(cx, cy, RS, 0, TAU);
    ctx.fill();

    const spec = ctx.createRadialGradient(cx - RS * 0.42, cy - RS * 0.48, 0, cx - RS * 0.42, cy - RS * 0.48, RS * 0.6);
    spec.addColorStop(0, 'rgba(196,232,255,0.24)');
    spec.addColorStop(1, 'rgba(196,232,255,0)');
    ctx.fillStyle = spec;
    ctx.beginPath();
    ctx.arc(cx, cy, RS, 0, TAU);
    ctx.fill();

    ctx.strokeStyle = `rgba(255,224,184,${(0.34 * haloA).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, RS * 0.011);
    ctx.beginPath();
    ctx.arc(cx, cy, RS * 0.992, 0, TAU);
    ctx.stroke();
  };

  /* ---------------- 视图 ---------------- */
  const setView = (lon, lat, animate) => {
    const targetYaw = -lon * RAD;
    const targetPitch = lat * RAD;
    if (!animate) {
      yaw = targetYaw;
      pitch = targetPitch;
      tween = null;
      return;
    }
    let dyaw = targetYaw - yaw;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    tween = { t0: performance.now(), dur: 780, y0: yaw, y1: yaw + dyaw, p0: pitch, p1: targetPitch };
  };

  const applyFootprints = (fps, animate) => {
    const model = buildModel(fps);
    pinVectors = model.pins;
    arcInfos = model.arcs;
    if (glMode) glRenderer.setModel({ pins: model.pins, arcs: model.arcs });
    levelChangedAt = reducedMotion ? -3000 : performance.now() + 120;
    vyaw = 0;
    targetK = model.k;
    if (!animate) viewK = model.k;
    setView(model.centerLon, model.centerLat, animate);
  };

  /* ---------------- 主循环 ---------------- */
  let raf = 0;
  let lastFrame = 0;
  const frame = (now) => {
    raf = 0;
    if (lost || document.hidden) return;
    if (!dragging && !tween && !reducedMotion && now - lastFrame < 32) return wake();
    const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0.016;
    lastFrame = now;
    ensureSize();
    viewK += (targetK - viewK) * Math.min(1, dt * 4.2);
    if (tween) {
      const tk = clamp((now - tween.t0) / tween.dur, 0, 1);
      const te = 1 - Math.pow(1 - tk, 3);
      yaw = tween.y0 + (tween.y1 - tween.y0) * te;
      pitch = tween.p0 + (tween.p1 - tween.p0) * te;
      if (tk >= 1) tween = null;
    } else if (!dragging) {
      if (Math.abs(vyaw) > 0.00015) {
        yaw += vyaw;
        vyaw *= Math.exp(-2.9 * dt);
      } else {
        vyaw = 0;
      }
      if (!reducedMotion && now > autoResumeAt) yaw += 0.045 * dt;
    }
    syncTrig();
    draw(reducedMotion ? 0 : now);
    if (!reducedMotion) wake();
  };

  /* ---------------- 交互 ---------------- */
  const onPointerDown = (e) => {
    dragging = true;
    tween = null;
    vyaw = 0;
    autoResumeAt = Infinity;
    lastPX = e.clientX;
    lastPY = e.clientY;
    lastPT = performance.now();
    canvas.classList.add('is-dragging');
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  const onPointerMove = (e) => {
    if (!dragging) return;
    const now = performance.now();
    const dx = e.clientX - lastPX;
    const dy = e.clientY - lastPY;
    const dt = Math.max(8, now - lastPT);
    yaw += dx * 0.0052;
    pitch = clamp(pitch + dy * 0.0038, -1.1, 1.3);
    vyaw = reducedMotion ? 0 : vyaw * 0.12 + (dx * 0.0052) * (16.7 / dt) * 0.88;
    lastPX = e.clientX;
    lastPY = e.clientY;
    lastPT = now;
    wake();
  };
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    canvas.classList.remove('is-dragging');
    autoResumeAt = performance.now() + 2200;
  };
  const onStageMove = (e) => {
    if (reducedMotion || dragging || !badge || !aperture) return;
    const rect = stage.getBoundingClientRect();
    const nx = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    const ny = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
    badge.style.setProperty('--ry', `${(nx * 9).toFixed(2)}deg`);
    badge.style.setProperty('--rx', `${(-ny * 7).toFixed(2)}deg`);
    aperture.style.setProperty('--gx', `${(34 + nx * 22).toFixed(1)}%`);
    aperture.style.setProperty('--gy', `${(24 + ny * 20).toFixed(1)}%`);
  };
  const onStageLeave = () => {
    if (!badge || !aperture) return;
    badge.style.setProperty('--ry', '0deg');
    badge.style.setProperty('--rx', '0deg');
    aperture.style.setProperty('--gx', '34%');
    aperture.style.setProperty('--gy', '24%');
  };
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  stage.addEventListener('pointermove', onStageMove);
  stage.addEventListener('pointerleave', onStageLeave);

  const wake = () => {
    if (!raf && !document.hidden && !lost) raf = requestAnimationFrame(frame);
  };
  const onLost = () => {
    lost = true;
    cancelAnimationFrame(raf);
    raf = 0;
  };
  const onRestored = () => {
    lost = false;
    wake();
  };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  const unobserve = observeMotion((hidden, reduced) => {
    reducedMotion = reduced;
    lastFrame = 0;
    if (reduced) {
      vyaw = 0;
      tween = null;
      viewK = targetK;
      levelChangedAt = -3000;
      onStageLeave();
    }
    if (hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else wake();
  });
  const refreshSize = () => { resize(); wake(); };
  const ro = new ResizeObserver(refreshSize);
  ro.observe(canvas);
  window.addEventListener('resize', refreshSize);
  resize();
  applyFootprints(props.footprints, false);
  const stopWatch = watch(() => props.footprints, fps => {
    applyFootprints(fps, !reducedMotion);
    wake();
  });

  cleanup = () => {
    cancelAnimationFrame(raf);
    stopWatch();
    unobserve();
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
    if (glRenderer) glRenderer.destroy();
    ro.disconnect();
    window.removeEventListener('resize', refreshSize);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', endDrag);
    canvas.removeEventListener('pointercancel', endDrag);
    stage.removeEventListener('pointermove', onStageMove);
    stage.removeEventListener('pointerleave', onStageLeave);
  };
});

onBeforeUnmount(() => { if (cleanup) cleanup(); });
</script>

<template>
  <div ref="stageEl" class="gb-stage" :data-level="level.n">
    <div class="gb-ribbon">{{ level.name }}</div>
    <div ref="badgeEl" class="gb-badge">
      <div class="gb-rim"></div>
      <div class="gb-ticks"></div>
      <svg class="gb-ring" viewBox="0 0 400 400" aria-hidden="true">
        <defs>
          <path id="gbArcTop" d="M 200,200 m -169,0 a 169,169 0 1 1 338,0"></path>
          <path id="gbArcBottom" d="M 200,200 m -174,0 a 174,174 0 1 0 348,0"></path>
        </defs>
        <text class="gb-ring-top"><textPath href="#gbArcTop" startOffset="50%" text-anchor="middle">漫迹 · 足迹徽章 · MANJI</textPath></text>
        <text class="gb-ring-bottom"><textPath href="#gbArcBottom" startOffset="50%" text-anchor="middle">已点亮 {{ count }} 处 · TRAVEL FOOTPRINTS</textPath></text>
      </svg>
      <div ref="apertureEl" class="gb-aperture">
        <canvas ref="canvasEl" class="gb-canvas" aria-label="可拖拽旋转的足迹地球"></canvas>
        <div class="gb-gloss"></div>
        <div class="gb-shade"></div>
      </div>
    </div>
    <div class="gb-plaque">
      <span class="lv">{{ level.lv }}</span><i></i>
      <b>{{ level.name }}</b><i></i>
      <span>{{ count }} 处足迹</span>
    </div>
  </div>
</template>

<style scoped>
.gb-stage {
  --rim1: #7d5a35; --rim2: #f0d4a4; --rim3: #c79a5c; --rim4: #8f6a3e;
  --engrave: rgba(52, 34, 14, .78);
  --rib1: #b8694a; --rib2: #8f4a30;
  position: relative;
  width: min(336px, 74vw);
  aspect-ratio: 1;
  margin: 56px auto 58px;
  perspective: 1300px;
  user-select: none;
  -webkit-user-select: none;
}
.gb-stage[data-level="1"] {
  --rim1: #6f4a2b; --rim2: #e6c18d; --rim3: #b98450; --rim4: #7d5633;
  --engrave: rgba(44, 26, 10, .8);
  --rib1: #a8684c; --rib2: #7e4834;
}
.gb-stage[data-level="2"] {
  --rim1: #6f7880; --rim2: #f4f6f7; --rim3: #c3cbd1; --rim4: #7b848c;
  --engrave: rgba(42, 48, 54, .82);
  --rib1: #d9703f; --rib2: #b2502a;
}
.gb-stage[data-level="3"] {
  --rim1: #99701f; --rim2: #fff0be; --rim3: #e0b24c; --rim4: #a67c2b;
  --engrave: rgba(64, 42, 6, .84);
  --rib1: #c9502f; --rib2: #8c2f1a;
}
.gb-stage::before {
  content: "";
  position: absolute; left: 8%; right: 8%; bottom: -14px; height: 38px;
  border-radius: 50%;
  background: radial-gradient(closest-side, rgba(46, 33, 18, .34), rgba(46, 33, 18, 0));
  filter: blur(6px);
  z-index: 0;
}
.gb-badge {
  position: absolute; inset: 0; border-radius: 50%;
  transform: rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg));
  transition: transform .2s ease-out;
  transform-style: preserve-3d;
  z-index: 2;
}
.gb-rim {
  position: absolute; inset: 0; border-radius: 50%;
  background: conic-gradient(from 214deg,
    var(--rim1) 0deg, var(--rim2) 34deg, var(--rim3) 74deg, var(--rim1) 118deg,
    var(--rim2) 158deg, var(--rim3) 202deg, var(--rim4) 244deg,
    var(--rim1) 286deg, var(--rim2) 328deg, var(--rim1) 360deg);
  box-shadow:
    0 22px 40px -16px rgba(46, 33, 18, .5),
    0 6px 12px -5px rgba(46, 33, 18, .3),
    inset 0 3px 3px rgba(255, 255, 255, .55),
    inset 0 -5px 10px rgba(0, 0, 0, .38);
}
.gb-rim::before {
  content: ""; position: absolute; inset: 3.6%; border-radius: 50%;
  background: conic-gradient(from 42deg,
    var(--rim4), var(--rim3) 60deg, var(--rim2) 118deg, var(--rim1) 172deg,
    var(--rim3) 238deg, var(--rim2) 300deg, var(--rim4) 360deg);
  box-shadow:
    inset 0 0 0 1.5px rgba(255, 255, 255, .38),
    0 0 0 1.5px rgba(40, 24, 8, .32),
    inset 0 0 14px rgba(40, 24, 8, .28);
}
.gb-rim::after {
  content: ""; position: absolute; inset: 1%; border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, .34);
  box-shadow: inset 0 -2px 3px rgba(40, 24, 8, .35);
}
.gb-ticks {
  position: absolute; inset: 0; border-radius: 50%; pointer-events: none;
  background: repeating-conic-gradient(from 0deg, rgba(38, 24, 8, .5) 0deg .55deg, transparent .55deg 3deg);
  -webkit-mask: radial-gradient(circle, transparent 0 47.1%, #000 47.3% 48.9%, transparent 49.1%);
  mask: radial-gradient(circle, transparent 0 47.1%, #000 47.3% 48.9%, transparent 49.1%);
  opacity: .55;
}
.gb-ring {
  position: absolute; inset: 0; width: 100%; height: 100%;
  pointer-events: none; overflow: visible; z-index: 2;
}
.gb-ring text {
  font-family: "Noto Serif SC", "Songti SC", "STSong", "SimSun", serif;
  font-weight: 700; font-size: 11px; letter-spacing: 1.8px;
  fill: var(--engrave);
  paint-order: stroke; stroke: rgba(255, 255, 255, .34); stroke-width: .7px;
}
.gb-ring .gb-ring-top { font-size: 11.8px; letter-spacing: 2.6px; }
.gb-aperture {
  position: absolute; inset: 12.4%; border-radius: 50%; overflow: hidden;
  background: #0a141b;
  box-shadow:
    0 0 0 2.5px rgba(44, 28, 12, .62),
    0 0 0 4.2px rgba(255, 255, 255, .22),
    0 0 0 6px rgba(40, 24, 8, .34),
    inset 0 10px 22px rgba(0, 0, 0, .7),
    inset 0 -8px 16px rgba(0, 0, 0, .45),
    inset 0 0 0 1px rgba(255, 255, 255, .1);
  z-index: 3;
}
.gb-canvas {
  display: block; width: 100%; height: 100%;
  cursor: grab; touch-action: none;
}
.gb-canvas.is-dragging { cursor: grabbing; }
.gb-gloss {
  position: absolute; inset: 0; border-radius: 50%; pointer-events: none; z-index: 4;
  background:
    radial-gradient(circle at var(--gx, 34%) var(--gy, 24%), rgba(255, 255, 255, .26), rgba(255, 255, 255, .05) 30%, transparent 54%),
    linear-gradient(128deg, rgba(255, 255, 255, .16) 0%, rgba(255, 255, 255, .02) 26%, transparent 42%, transparent 72%, rgba(255, 255, 255, .05) 100%);
  mix-blend-mode: screen;
}
.gb-shade {
  position: absolute; inset: 0; border-radius: 50%; pointer-events: none; z-index: 5;
  box-shadow:
    inset 0 10px 24px rgba(0, 0, 0, .52),
    inset 0 -8px 17px rgba(0, 0, 0, .38),
    inset 0 0 0 1.5px rgba(255, 255, 255, .08);
}
.gb-ribbon {
  position: absolute; top: -46px; left: 50%; transform: translateX(-50%);
  z-index: 6; min-width: 140px; height: 50px; padding: 0 22px 9px;
  display: grid; place-items: center;
  font-family: "Noto Serif SC", "Songti SC", "STSong", "SimSun", serif;
  font-weight: 700; font-size: 13.5px; letter-spacing: .42em; text-indent: .42em;
  color: #fff8ec; text-shadow: 0 1px 1px rgba(60, 20, 8, .45);
  background: linear-gradient(180deg, var(--rib1), var(--rib2));
  clip-path: polygon(0 0, 100% 0, 100% 100%, calc(100% - 15px) 56%, 50% 100%, 15px 56%, 0 100%);
  filter: drop-shadow(0 6px 8px rgba(46, 33, 18, .3));
}
.gb-plaque {
  position: absolute; left: 50%; bottom: -34px; transform: translateX(-50%);
  z-index: 6; display: inline-flex; align-items: center; gap: 9px;
  padding: 8px 18px; border-radius: 999px; white-space: nowrap;
  background: linear-gradient(180deg, #fdf9ef, #eee3cf);
  border: 1px solid rgba(116, 84, 44, .38);
  box-shadow: 0 12px 22px -12px rgba(46, 33, 18, .6), inset 0 1px 0 rgba(255, 255, 255, .95), inset 0 -2px 4px rgba(140, 108, 66, .16);
  font-size: 12px; color: #5a4630; letter-spacing: .08em;
}
.gb-plaque b {
  font-family: "Noto Serif SC", "Songti SC", "STSong", "SimSun", serif;
  font-size: 14.5px; color: #3a2d1e; letter-spacing: .12em;
}
.gb-plaque i { width: 4px; height: 4px; border-radius: 50%; background: #d9703f; opacity: .8; }
.gb-plaque .lv {
  font-family: "Noto Serif SC", "Songti SC", "STSong", "SimSun", serif;
  font-weight: 700; font-size: 11.5px; color: #c25a2b; letter-spacing: .1em;
}
@media (prefers-reduced-motion: reduce) {
  .gb-badge { transition: none; }
}
</style>

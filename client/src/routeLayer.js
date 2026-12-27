import L from 'leaflet';
import { observeMotion } from './motion.js';
import {
  ROUTE_MODES, haversineKm, normalizeRouteMode, resolveRouteMode, greatCirclePoints, groundCurveScreenPts,
} from './routes.js';

const DPR_CAP = 1.5;
const MAX_IDLE_LEGS = 100; // 超过百段时保留完整路线与图标，静止时无需连续重绘。
const IDLE_INTERVAL = 33; // 空闲时约 30fps，足够柔顺且更省电
const PLAY_INTERVAL = 16; // 播放旅程时 60fps
const TAU = Math.PI * 2;

const PALETTES = {
  light: {
    casing: 'rgba(255, 252, 245, 0.9)',
    flow: 'rgba(255, 249, 238, 0.92)',
    badgeBg: '#fcf8ef',
    badgeShadow: 'rgba(40, 30, 15, 0.24)',
    colors: {
      plane: [ROUTE_MODES.plane.color, ROUTE_MODES.plane.color2],
      train: [ROUTE_MODES.train.color, ROUTE_MODES.train.color2],
      drive: [ROUTE_MODES.drive.color, ROUTE_MODES.drive.color2],
      ferry: [ROUTE_MODES.ferry.color, ROUTE_MODES.ferry.color2],
    },
  },
  dark: {
    casing: 'rgba(22, 19, 14, 0.86)',
    flow: 'rgba(255, 248, 235, 0.9)',
    badgeBg: '#221d16',
    badgeShadow: 'rgba(0, 0, 0, 0.5)',
    colors: {
      plane: [ROUTE_MODES.plane.darkColor, ROUTE_MODES.plane.darkColor2],
      train: [ROUTE_MODES.train.darkColor, ROUTE_MODES.train.darkColor2],
      drive: [ROUTE_MODES.drive.darkColor, ROUTE_MODES.drive.darkColor2],
      ferry: [ROUTE_MODES.ferry.darkColor, ROUTE_MODES.ferry.darkColor2],
    },
  },
};

let cachedIcons = null;
function iconPaths() {
  if (cachedIcons) return cachedIcons;
  cachedIcons = {};
  for (const key of Object.keys(ROUTE_MODES)) {
    cachedIcons[key] = new Path2D(ROUTE_MODES[key].iconPath);
  }
  return cachedIcons;
}

function rgbOf(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  return [n >> 16 & 255, n >> 8 & 255, n & 255];
}

function rgba(hex, alpha) {
  const [r, g, b] = rgbOf(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export class RouteLayer {
  constructor(map, { theme = 'light', onPlaybackChange = null } = {}) {
    this.map = map;
    this.theme = theme === 'dark' ? 'dark' : 'light';
    this.onPlaybackChange = onPlaybackChange;

    // 借助 Leaflet 原生缩放过渡：.leaflet-zoom-anim .leaflet-zoom-animated 会给 transform 加上 0.25s 缓动
    const canvas = L.DomUtil.create('canvas', 'map-route leaflet-zoom-animated');
    canvas.setAttribute('aria-hidden', 'true');
    let pane = map.getPane('routePane');
    if (!pane) {
      pane = map.createPane('routePane');
      pane.style.zIndex = '400'; // 与旧连线所在 overlayPane 同层：迷雾(350) 之上、标记(600) 之下
      pane.style.pointerEvents = 'none';
    }
    pane.appendChild(canvas);
    this.pane = pane;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.icons = iconPaths();

    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.origin = null;

    this.stops = [];
    this.stopSig = '';
    this.legs = [];
    this.enabled = false;

    this.playing = false;
    this.playIndex = 0;
    this.playT = 0;
    this.playStart = 0;
    this.playPerLeg = 2200;

    this.raf = 0;
    this.lastDraw = 0;
    this.forceDraw = true;
    this.viewDirty = true;
    this.zoomTransform = null;
    this.startedAt = performance.now();
    let pausedAt = null;
    this.unobserve = observeMotion((hidden, reduced) => {
      this.reduceMotion = reduced;
      if (hidden) {
        pausedAt ??= performance.now();
        cancelAnimationFrame(this.raf);
        this.raf = 0;
        return;
      }
      if (pausedAt !== null) {
        const elapsed = performance.now() - pausedAt;
        this.startedAt += elapsed;
        if (this.playing) this.playStart += elapsed;
        pausedAt = null;
      }
      this.request(true);
    });

    this.onMove = () => {
      if (this.zoomTransform) return;
      this.syncOrigin();
      this.viewDirty = true;
      this.request(true);
    };
    this.onZoomAnim = (e) => this.beginZoomAnim(e);
    this.onZoomEnd = () => {
      // Leaflet 在触发 zoomend 前已移除 leaflet-zoom-anim 并切到目标视图：
      // 立刻按新视图同步重绘一帧，避免过渡结束到下一帧 rAF 之间闪出旧画面。
      this.zoomTransform = null;
      this.syncOrigin();
      this.resize();
      this.viewDirty = true;
      this.forceDraw = true;
      this.lastDraw = performance.now();
      if (!document.hidden && this.enabled && this.legs.length && this.ctx) {
        this.draw(performance.now());
        this.forceDraw = false;
      }
      this.request(true);
    };
    this.onResize = () => {
      this.zoomTransform = null;
      this.syncOrigin();
      this.resize();
      this.viewDirty = true;
      this.request(true);
    };

    map.on('move', this.onMove);
    map.on('zoomanim', this.onZoomAnim);
    map.on('zoomend', this.onZoomEnd);
    map.on('resize', this.onResize);
    this.resize();
    this.syncOrigin();
    this.canvas.style.visibility = 'hidden';
  }

  /* ------------------------------ 对外接口 ------------------------------ */

  setStops(stops) {
    const list = [];
    for (const fp of stops || []) {
      if (!fp || !Number.isFinite(fp.lat) || !Number.isFinite(fp.lng)) continue;
      list.push({
        id: fp.id,
        lat: fp.lat,
        lng: fp.lng,
        routeMode: normalizeRouteMode(fp.routeMode),
      });
    }
    const sig = list.map((s) => `${s.id}:${s.lat}:${s.lng}:${s.routeMode}`).join('|');
    if (sig === this.stopSig) return;
    this.stopSig = sig;
    this.stop();
    this.stops = list;
    this.legs = [];
    for (let i = 1; i < list.length; i++) {
      const from = list[i - 1];
      const to = list[i];
      const km = haversineKm(from, to);
      const mode = resolveRouteMode(to.routeMode, km);
      this.legs.push({
        index: i - 1,
        from,
        to,
        km,
        mode,
        geo: mode === 'plane' ? greatCirclePoints(from, to, 48) : null,
        copies: null,
      });
    }
    this.viewDirty = true;
    this.forceDraw = true;
    if (!this.legs.length) {
      this.stop(false);
      this.clear();
      this.canvas.style.visibility = 'hidden';
      if (this.raf) {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
      }
      return;
    }
    if (this.enabled) {
      this.canvas.style.visibility = 'visible';
      this.resize();
      this.syncOrigin();
      this.request(true);
    }
  }

  setEnabled(on) {
    const next = Boolean(on);
    if (this.enabled === next) return;
    this.enabled = next;
    if (!next) {
      this.stop();
      this.clear();
      this.canvas.style.visibility = 'hidden';
      if (this.raf) {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
      }
      return;
    }
    if (!this.legs.length) {
      this.canvas.style.visibility = 'hidden';
      return;
    }
    this.canvas.style.visibility = 'visible';
    this.resize();
    this.syncOrigin();
    this.viewDirty = true;
    this.forceDraw = true;
    this.lastDraw = 0;
    this.request(true);
  }

  setTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    if (this.theme === next) return;
    this.theme = next;
    for (const leg of this.legs) leg.copies = null;
    this.viewDirty = true;
    this.forceDraw = true;
    this.request(true);
  }

  isPlaying() {
    return this.playing;
  }

  play() {
    if (!this.enabled || !this.legs.length) return false;
    this.playing = true;
    this.playIndex = 0;
    this.playT = 0;
    this.playStart = performance.now();
    const total = 24000;
    this.playPerLeg = Math.max(1100, Math.min(2400, Math.round(total / Math.max(1, this.legs.length))));
    this.emitPlayback(true);
    this.forceDraw = true;
    this.lastDraw = 0;
    this.request(true);
    return true;
  }

  stop(emit = true) {
    if (!this.playing) return false;
    this.playing = false;
    this.playIndex = 0;
    this.playT = 0;
    this.forceDraw = true;
    if (emit) this.emitPlayback(false);
    this.request(true);
    return true;
  }

  togglePlay() {
    return this.playing ? (this.stop(), false) : this.play();
  }

  destroy() {
    this.unobserve();
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.enabled = false;
    this.stop(false);
    this.map.off('move', this.onMove);
    this.map.off('zoomanim', this.onZoomAnim);
    this.map.off('zoomend', this.onZoomEnd);
    this.map.off('resize', this.onResize);
    this.zoomTransform = null;
    this.canvas.remove();
    // Leaflet 持有 pane，下一次开启直接复用。
    this.canvas.width = this.canvas.height = 1;
    this.legs = [];
    this.stops = [];
  }

  emitPlayback(playing) {
    try {
      this.onPlaybackChange?.(playing);
    } catch { /* 回调异常不影响绘制 */ }
  }

  /* ------------------------------ 尺寸与坐标 ------------------------------ */

  resize() {
    if (!this.map) return false;
    const size = this.map.getSize();
    const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    const w = Math.max(1, Math.round(size.x));
    const h = Math.max(1, Math.round(size.y));
    if (this.w === w && this.h === h && this.dpr === dpr) return false;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.viewDirty = true;
    this.forceDraw = true;
    return true;
  }

  syncOrigin() {
    if (!this.map) return;
    this.origin = this.map.containerPointToLayerPoint([0, 0]);
    if (!this.zoomTransform) this.applyCanvasTransform(0, 0, 1);
  }

  applyCanvasTransform(tx, ty, scale) {
    if (!this.origin || !this.canvas) return;
    const x = this.origin.x + tx;
    const y = this.origin.y + ty;
    this.canvas.style.transform = scale === 1 && tx === 0 && ty === 0
      ? `translate3d(${x}px, ${y}px, 0)`
      : `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
  }

  /** Leaflet 离散缩放动画期间不重绘，直接把画布按同一锚点做 CSS 缩放，结束后再按新视图重绘 */
  beginZoomAnim(e) {
    if (!this.enabled || !this.legs.length || !this.w || !this.h) return;
    const map = this.map;
    const z0 = map.getZoom();
    const z1 = e && e.zoom;
    if (!(z1 > 0) || Math.abs(z1 - z0) < 1e-4) return;
    const scale = map.getZoomScale(z1, z0);
    if (!Number.isFinite(scale) || Math.abs(scale - 1) < 1e-4) return;
    if (this.zoomTransform) return; // 连续捏合缩放时沿用已建立的变换，松手后统一重绘
    let p;
    try {
      p = map.latLngToContainerPoint(e.center);
    } catch {
      return;
    }
    const tx = this.w / 2 - scale * p.x;
    const ty = this.h / 2 - scale * p.y;
    this.zoomTransform = { tx, ty, scale };
    this.applyCanvasTransform(tx, ty, scale);
  }

  project(latlng) {
    const lp = this.map.latLngToLayerPoint(latlng);
    return { x: lp.x - this.origin.x, y: lp.y - this.origin.y };
  }

  makeCopy(basePts, shift, bbox, pal, mode, ctx) {
    const pts = shift === 0 ? basePts : basePts.map((p) => ({ x: p.x + shift, y: p.y }));
    const path = new Path2D();
    path.moveTo(pts[0].x, pts[0].y);
    const cum = new Array(pts.length);
    cum[0] = 0;
    for (let i = 1; i < pts.length; i++) {
      path.lineTo(pts[i].x, pts[i].y);
      cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    const p0 = pts[0];
    const p1 = pts[pts.length - 1];
    const colors = pal.colors[mode];
    let grad;
    if (ctx.createLinearGradient && Math.hypot(p1.x - p0.x, p1.y - p0.y) > 0.5) {
      grad = ctx.createLinearGradient(p0.x, p0.y, p1.x, p1.y);
      grad.addColorStop(0, colors[0]);
      grad.addColorStop(1, colors[1]);
    } else {
      grad = colors[0];
    }
    return {
      pts,
      path,
      cum,
      total: cum[cum.length - 1],
      p0,
      p1,
      grad,
      bbox: { minX: bbox.minX + shift, maxX: bbox.maxX + shift, minY: bbox.minY, maxY: bbox.maxY },
      // 固定按整段起终点方向确定朝向：飞机不随曲线切线来回摆动
      heading: Math.atan2(p1.y - p0.y, p1.x - p0.x),
      flipGround: p1.x < p0.x,
    };
  }

  rebuildView() {
    if (!this.map || !this.origin || !this.w || !this.h) return;
    const ctx = this.ctx;
    const pal = PALETTES[this.theme];
    const zoom = this.map.getZoom();
    const worldSize = 256 * Math.pow(2, zoom);
    const margin = 80;

    for (const leg of this.legs) {
      let basePts;
      if (leg.mode === 'plane') {
        basePts = new Array(leg.geo.length);
        for (let i = 0; i < leg.geo.length; i++) {
          const g = leg.geo[i];
          basePts[i] = this.project([g.lat, g.lng]);
        }
      } else {
        const a = this.project([leg.from.lat, leg.from.lng]);
        const b = this.project([leg.to.lat, leg.to.lng]);
        let dx = b.x - a.x;
        if (dx > worldSize / 2) b.x -= worldSize;
        else if (dx < -worldSize / 2) b.x += worldSize;
        basePts = groundCurveScreenPts(a, b, leg.index, leg.mode, 28);
      }

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of basePts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const bbox = { minX, maxX, minY, maxY };
      const copies = [];
      if (maxY >= -margin && minY <= this.h + margin) {
        const kLo = Math.ceil((-margin - maxX) / worldSize);
        const kHi = Math.floor((this.w + margin - minX) / worldSize);
        // 正常范围内最多 2~3 个世界副本；异常极端数据时限制数量，避免一次生成过多路径
        const lo = Math.max(kLo, kHi - 3);
        for (let k = lo; k <= kHi; k++) {
          const shift = k * worldSize;
          const copy = this.makeCopy(basePts, shift, bbox, pal, leg.mode, ctx);
          if (copy.bbox.maxX < -margin || copy.bbox.minX > this.w + margin) continue;
          copies.push(copy);
        }
      }
      leg.copies = copies;
    }
    this.viewDirty = false;
    this.forceDraw = true;
  }

  /* ------------------------------ 动画循环 ------------------------------ */

  request(force = false) {
    if (force) this.forceDraw = true;
    if (!this.enabled || !this.legs.length) return;
    if (document.hidden || this.zoomTransform) return;
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  updatePlayback(now) {
    if (!this.playing) return;
    const count = this.legs.length;
    const elapsed = now - this.playStart;
    const total = this.playPerLeg * count;
    if (elapsed >= total) {
      this.playing = false;
      this.playIndex = 0;
      this.playT = 0;
      this.forceDraw = true;
      this.emitPlayback(false);
      return;
    }
    const per = this.playPerLeg;
    this.playIndex = Math.min(count - 1, Math.floor(elapsed / per));
    this.playT = (elapsed - this.playIndex * per) / per;
  }

  tick = (now) => {
    this.raf = 0;
    if (!this.enabled || !this.legs.length) return;
    if (document.hidden || this.zoomTransform) return;
    this.resize();
    this.updatePlayback(now);
    const interval = this.playing ? PLAY_INTERVAL : IDLE_INTERVAL;
    const still = this.reduceMotion || this.legs.length > MAX_IDLE_LEGS;
    if (this.forceDraw || this.viewDirty || ((this.playing || !still) && now - this.lastDraw >= interval)) {
      this.draw(now);
      this.lastDraw = now;
      this.forceDraw = false;
    }
    if (!this.playing && (still || !this.inView)) {
      // 长路线、视野外路线及减少动态效果模式按需刷新，用户仍可主动播放。
      return;
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  clear() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  /* ------------------------------ 绘制 ------------------------------ */

  pointOnCopy(cp, t) {
    const pts = cp.pts;
    if (cp.total <= 0) return { x: pts[0].x, y: pts[0].y };
    const target = Math.max(0, Math.min(1, t)) * cp.total;
    let lo = 0;
    let hi = cp.cum.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (cp.cum[mid] <= target) lo = mid;
      else hi = mid;
    }
    const seg = cp.cum[hi] - cp.cum[lo] || 1;
    const f = (target - cp.cum[lo]) / seg;
    const a = pts[lo];
    const b = pts[hi];
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  }

  drawLeg(leg, cp, alpha, isCurrent, tSec, pal) {
    const ctx = this.ctx;
    const colors = pal.colors[leg.mode];
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 纸色 / 墨色描边，保证在浅色、深色和卫星底图上都清晰
    ctx.strokeStyle = pal.casing;
    ctx.lineWidth = isCurrent ? 8.4 : 6.6;
    ctx.stroke(cp.path);

    // 当前段的光晕
    if (isCurrent) {
      ctx.strokeStyle = rgba(colors[0], 0.22);
      ctx.lineWidth = 12.5;
      ctx.stroke(cp.path);
    }

    // 主色线
    ctx.strokeStyle = cp.grad;
    ctx.lineWidth = isCurrent ? 3.7 : 2.9;
    if (leg.mode === 'ferry') {
      ctx.setLineDash([9, 6]);
      ctx.lineDashOffset = -((tSec * 8) % 15);
    }
    ctx.stroke(cp.path);
    ctx.setLineDash([]);

    // 沿着线路流动的细节纹理
    ctx.strokeStyle = pal.flow;
    ctx.lineWidth = isCurrent ? 1.55 : 1.3;
    if (leg.mode === 'plane') {
      ctx.setLineDash([2, 14]);
      ctx.lineDashOffset = -((tSec * 24 + leg.index * 5) % 16);
    } else if (leg.mode === 'train') {
      ctx.setLineDash([8, 8]);
      ctx.lineDashOffset = -((tSec * 5) % 16);
    } else if (leg.mode === 'drive') {
      ctx.setLineDash([7, 9]);
      ctx.lineDashOffset = -((tSec * 6) % 16);
    } else {
      ctx.setLineDash([1.5, 13.5]);
      ctx.lineDashOffset = -((tSec * 12) % 15);
    }
    ctx.stroke(cp.path);
    ctx.setLineDash([]);
    ctx.restore();
  }

  drawBadge(leg, cp, x, y, alpha, big, pal) {
    const ctx = this.ctx;
    const color = pal.colors[leg.mode][0];
    const r = big ? 11 : 8.8;
    ctx.save();
    ctx.globalAlpha = alpha;

    // 轻量投影（不用 shadowBlur，批量绘制更省性能）
    ctx.beginPath();
    ctx.arc(x, y + 1.7, r + 0.5, 0, TAU);
    ctx.fillStyle = pal.badgeShadow;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fillStyle = pal.badgeBg;
    ctx.fill();
    ctx.lineWidth = big ? 1.8 : 1.4;
    ctx.strokeStyle = color;
    ctx.stroke();

    ctx.translate(x, y);
    if (leg.mode === 'plane') {
      // 固定航向（整段起点 → 终点），沿弧线飞行时不会左右摇摆
      ctx.rotate(cp.heading + Math.PI / 2);
    } else if (cp.flipGround) {
      ctx.scale(-1, 1);
    }
    const s = big ? 0.6 : 0.5;
    ctx.scale(s, s);
    ctx.translate(-12, -12);
    ctx.fillStyle = color;
    ctx.fill(this.icons[leg.mode]);
    ctx.restore();
  }

  drawIdleVehicles(leg, cp, tSec, pal) {
    const cycle = 10 + Math.min(6, cp.total * 0.006);
    const phase = (leg.index * 0.173) % 1;
    let t;
    let fade;
    if (this.reduceMotion || this.legs.length > MAX_IDLE_LEGS) {
      t = 0.5;
      fade = 0.92;
    } else {
      t = ((tSec / cycle + phase) % 1 + 1) % 1;
      fade = Math.min(1, t / 0.07) * Math.min(1, (1 - t) / 0.07);
      if (fade <= 0.03) return;
    }
    const p = this.pointOnCopy(cp, t);
    const alpha = fade * 0.94;
    // 图标越过线路时稍微抬起，避免被纸色描边盖住
    this.drawBadge(leg, cp, p.x, p.y, alpha, false, pal);
  }

  drawPlayToken(leg, cp, tSec, pal) {
    const ctx = this.ctx;
    const color = pal.colors[leg.mode][0];
    const p = this.pointOnCopy(cp, this.playT);

    // 后方拖尾
    for (let k = 4; k >= 1; k--) {
      const q = this.pointOnCopy(cp, Math.max(0, this.playT - k * 0.02));
      ctx.beginPath();
      ctx.arc(q.x, q.y, 4.2 - k * 0.65, 0, TAU);
      ctx.fillStyle = rgba(color, 0.14 * (5 - k) / 4);
      ctx.fill();
    }

    const rr = 16 + Math.sin(tSec * 5.5) * 2.1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, rr, 0, TAU);
    ctx.fillStyle = rgba(color, 0.16);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p.x, p.y, rr - 3.5, 0, TAU);
    ctx.strokeStyle = rgba(color, 0.5);
    ctx.lineWidth = 1.3;
    ctx.stroke();

    this.drawBadge(leg, cp, p.x, p.y, 1, true, pal);
  }

  draw(now) {
    if (!this.ctx || !this.w || !this.h) return;
    if (this.viewDirty) this.rebuildView();
    const ctx = this.ctx;
    const pal = PALETTES[this.theme];
    const tSec = (now - this.startedAt) / 1000;
    const playing = this.playing;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);

    const current = playing ? this.legs[this.playIndex] : null;
    const offscreen = (cp) => cp.bbox.maxX < -20 || cp.bbox.minX > this.w + 20 || cp.bbox.maxY < -20 || cp.bbox.minY > this.h + 20;

    this.inView = false;
    // 1) 先画非当前段，让当前段压在最上层
    for (const leg of this.legs) {
      if (leg === current) continue;
      const alpha = playing ? 0.2 : 1;
      for (const cp of leg.copies) {
        if (offscreen(cp)) continue;
        this.drawLeg(leg, cp, alpha, false, tSec, pal);
      }
    }
    // 2) 当前播放段
    if (current) {
      for (const cp of current.copies) {
        if (offscreen(cp)) continue;
        this.drawLeg(current, cp, 1, true, tSec, pal);
      }
    }

    // 3) 交通工具
    if (playing && current) {
      for (const cp of current.copies) {
        if (offscreen(cp)) continue;
        this.drawPlayToken(current, cp, tSec, pal);
      }
    } else {
      for (const leg of this.legs) {
        for (const cp of leg.copies) {
          if (offscreen(cp)) continue;
          this.inView = true;
          this.drawIdleVehicles(leg, cp, tSec, pal);
        }
      }
    }
  }
}

export default RouteLayer;

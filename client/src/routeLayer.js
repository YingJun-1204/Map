import L from 'leaflet';
import { observeMotion } from './motion.js';
import { haversineKm, normalizeRouteMode, resolveRouteMode, greatCirclePoints } from './routes.js';
import { RoutePainter, iconPaths, PALETTES, DPR_CAP, IDLE_INTERVAL, PLAY_INTERVAL, MAX_IDLE_LEGS } from './routePainter.js';

export class RouteLayer extends RoutePainter {
  constructor(map, { theme = 'light', onPlaybackChange = null } = {}) {
    super();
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

    this.speed = 1;
    this.position = 0;
    this.frameId = 0;
    this.onSettle = () => {
      if (!this.worker) return;
      this.moving = false;
      this.viewDirty = true;
      this.request(true);
    };
    this.onMove = () => {
      // 平移期间画布跟随 Leaflet pane，保留上一帧至后台完成下一张。
      if (this.worker) {
        this.moving = true;
        if (this.zoomTransform || !this.rendered) return;
        const scale = map.getZoomScale(map.getZoom(),this.rendered.zoom);
        const origin = map.getPixelOrigin();
        this.canvas.style.transform = 'translate3d(' + (this.rendered.left*scale-origin.x)+'px,'+
          (this.rendered.top*scale-origin.y)+'px,0) scale('+scale+')';
        return;
      }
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
      if (this.worker) return;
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
    map.on('moveend', this.onSettle);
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
    this.dropWorker();
    this.clear();
    if (list.length > MAX_IDLE_LEGS+1 && window.Worker && window.OffscreenCanvas) {
      try {
        this.worker = new Worker(new URL('./route.worker.js', import.meta.url), {type:'module'});
        this.worker.onmessage = e => this.acceptFrame(e.data);
        this.worker.onerror = e => {
          e.preventDefault();
          this.dropWorker();
          this.syncOrigin();
          this.viewDirty = true;
          this.request(true);
        };
      } catch { this.dropWorker(); }
    }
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
        get geo() {
          const value = mode === 'plane' ? greatCirclePoints(from, to, 48) : null;
          Object.defineProperty(this, 'geo', {value});
          return value;
        },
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

  seek(fraction) {
    if (!this.playing) return;
    this.playStart = performance.now()-Math.min(0.999999, Math.max(0,fraction))*this.playPerLeg*this.legs.length;
    this.request(true);
  }

  setSpeed(speed) {
    this.speed = speed;
    if (this.playing) {
      this.playPerLeg = this.duration / this.legs.length / speed;
      this.seek(this.position);
    }
  }

  play() {
    if (!this.enabled || !this.legs.length) return false;
    this.playing = true;
    this.playIndex = 0;
    this.playT = 0;
    this.playStart = performance.now();
    const n = this.legs.length;
    this.duration = Math.min(90000, Math.max(1100, Math.min(2400, Math.round(24000/n)))*n);
    this.playPerLeg = this.duration/n/this.speed;
    this.position = 0;
    if (this.worker) this.viewDirty = true;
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
    if (this.worker) this.viewDirty = true;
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
    this.dropWorker();
    this.map.off('moveend', this.onSettle);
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
    const elapsed = Math.max(0,now - this.playStart);
    const total = this.playPerLeg * count;
    this.position = Math.min(1, Math.max(0,elapsed/total));
    this.onProgress?.(this.position);
    if (elapsed >= total) {
      if (this.worker) this.viewDirty = true;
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
    if (document.hidden || this.zoomTransform || this.moving) return;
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

  dropWorker() {
    this.frameId++;
    this.worker?.terminate();
    this.worker = null;
    this.bitmap?.close();
    this.bitmap = this.rendered = this.overlay = null;
    this.sentGeometry = this.moving = false;
  }

  acceptFrame({id,bitmap}) {
    if (id !== this.frameId || !this.worker || this.moving || this.zoomTransform || !this.enabled) {
      bitmap.close();
      return;
    }
    this.bitmap?.close();
    this.bitmap = bitmap;
    this.rendered = this.requested;
    this.overlay = null;
    this.syncOrigin();
    this.request(true);
  }

  draw(now) {
    if (!this.worker) return super.draw(now);
    if (this.viewDirty) {
      const origin = this.map.getPixelOrigin().add(this.map.containerPointToLayerPoint([0,0]));
      const {w,h,dpr,theme,playing} = this;
      this.requested = {id:++this.frameId, left:origin.x, top:origin.y, zoom:this.map.getZoom(), w,h,dpr,theme,playing};
      const legs = this.sentGeometry ? undefined : this.legs.map(({from,to,index,mode})=>({from,to,index,mode}));
      this.worker.postMessage({...this.requested,legs});
      this.sentGeometry = true;
      this.viewDirty = false;
    }
    if (!this.bitmap || this.rendered !== this.requested) return;
    this.clear();
    this.ctx.drawImage(this.bitmap,0,0,this.w,this.h);
    if (!this.playing || !this.rendered.playing) return;
    const leg=this.legs[this.playIndex];
    if (!leg) return;
    if (leg !== this.overlay) {
      if (this.overlay) this.overlay.copies=null;
      this.overlay=leg;
      this.visibleLegs=[leg];
      this.rebuildView();
      this.visibleLegs=null;
    }
    const pal=PALETTES[this.theme];
    for(const cp of leg.copies) {
      this.drawLeg(leg,cp,1,true,now/1000,pal);
      this.drawPlayToken(leg,cp,now/1000,pal);
    }
  }

  clear() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  /* ------------------------------ 绘制 ------------------------------ */

}
export default RouteLayer;

import L from 'leaflet';

const desktop = window.manjiDesktop?.isDesktop === true;
const RETRY = [350, 1200];
function limits() {
  const net = navigator.connection;
  if (desktop) return [6,6];
  if (net?.saveData || /2g/.test(net?.effectiveType || '')) return [4,6];
  if (net?.effectiveType==='3g'||net?.rtt>350) return [6,10];
  if (net?.rtt>=150 || net?.downlink<=3) return [6,14];
  return [12,20];
}
const SLOW_MS = 2200;
const FAILURE_LIMIT = 6;

// 只保留当前图层最近显示的少量 img，供短时间来回缩放复用。跨页面仍遵循浏览器缓存策略。
export const MapTiles = L.TileLayer.extend({
  onAdd(map) {
    this.jobs = new Map();
    this.failedTiles = new Set();
    [this.capacity,this.maximum]=limits();
    this.probing = false;
    this.recent = new Map();
    this.running = this.failures = 0;
    this.paused = this.zooming = this.scheduled = false;
    this.reconnect = () => this.retryMissing();
    this.on('tileabort tileunload', this.cancelTile, this);
    map.on('zoomstart', this.startZoom, this);
    map.on('zoomend', this.endZoom, this);
    map.on('moveend', this.reprioritize, this);
    window.addEventListener('online', this.reconnect);
    return L.TileLayer.prototype.onAdd.call(this, map);
  },

  onRemove(map) {
    window.removeEventListener('online', this.reconnect);
    map.off('zoomstart', this.startZoom, this);
    map.off('zoomend', this.endZoom, this);
    map.off('moveend', this.reprioritize, this);
    clearTimeout(this.zoomTimer);
    clearTimeout(this.probeTimer);
    clearTimeout(this.slowTimer);
    this.slowTimer = null;
    this.closing = true;
    L.TileLayer.prototype.onRemove.call(this, map);
    this.off('tileabort tileunload', this.cancelTile, this);
    this.recent.clear();
    this.failedTiles.clear();
    this.jobs.clear();
    this.closing = false;
    this.fire('mapstatus', { message: '' });
  },

  startZoom() {
    clearTimeout(this.zoomTimer);
    this.zooming = true;
  },

  endZoom() {
    clearTimeout(this.zoomTimer);
    this.zoomTimer = setTimeout(() => {
      this.zooming = false;
      this.schedule();
    }, 90);
  },

  // Leaflet 仅中止已有 src 的网络请求。尚未派发和等待重试的图片也要退出队列。
  _abortLoading() {
    for (const [key, entry] of Object.entries(this._tiles)) {
      if (entry.coords.z !== this._tileZoom && this.jobs.has(entry.el)) this._removeTile(key);
    }
    L.TileLayer.prototype._abortLoading.call(this);
  },

  _removeTile(key) {
    const tile = this._tiles[key]?.el;
    if (!desktop && !this.closing && tile?.naturalWidth && tile.classList.contains('leaflet-tile-loaded')) {
      // 不让 TileLayer 把仍可见的已解码图替换成空白 GIF。
      L.GridLayer.prototype._removeTile.call(this, key);
      if (this.recent.size >= 48) this.recent.delete(this.recent.keys().next().value);
      this.recent.set(tile.mapUrl, { tile, time: performance.now() });
    } else L.TileLayer.prototype._removeTile.call(this, key);
  },

  reprioritize() {
    if (this._tileZoom == null) return;
    const visible = this._pxBoundsToTileRange(this._getTiledPixelBounds(this._map.getCenter()));
    const center = visible.getCenter();
    for (const [key, { el, coords }] of Object.entries(this._tiles)) {
      const job = this.jobs.get(el);
      if (!job) continue;
      if (coords.z !== this._tileZoom || !visible.contains(coords)) this._removeTile(key);
      else job.distance = coords.distanceTo(center);
    }
    this.schedule();
  },

  cancelTile({ tile }) {
    this.failedTiles.delete(tile);
    const job = this.jobs.get(tile);
    if (job) this.release(job);
    this.schedule();
  },

  release(job) {
    clearTimeout(job.timer);
    job.tile.onload = job.tile.onerror = null;
    if (job.active) this.running--;
    job.active = false;
    this.jobs.delete(job.tile);
  },

  createTile(coords, done) {
    const url = desktop
      ? (window.manjiDesktop.mediaOrigin || '') + '/api/local/tiles/' + [this.options.tileStyle || 'vector', coords.z, coords.x, coords.y].join('/')
      : this.getTileUrl(coords);
    const hit = this.recent.get(url);
    this.recent.delete(url);
    if (hit && performance.now() - hit.time < 30000) {
      const { tile } = hit;
      tile.classList.remove('leaflet-tile-loaded');
      tile.style.opacity = '';
      queueMicrotask(() => { if (tile.isConnected) done(null, tile); });
      return tile;
    }

    const tile = document.createElement('img');
    const center = this._map.project(this._map.getCenter(), coords.z).divideBy(this.getTileSize().x);
    const distance = Math.hypot(coords.x + 0.5 - center.x, coords.y + 0.5 - center.y);
    tile.alt = '';
    tile.decoding = 'async';
    tile.mapUrl = url;
    tile.fetchPriority = distance < 1.5 ? 'high' : distance < 3 ? 'auto' : 'low';
    this.jobs.set(tile, { tile, url, done, distance, attempt: 0 });
    this.schedule();
    return tile;
  },

  schedule() {
    if (this.scheduled || this.closing) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this._map || this.zooming || this.paused) return;
      this.pump();
    });
  },

  pump() {
    const limit = this.probing ? 1 : this.capacity;
    if (this.running >= limit) return;
    const queue = [...this.jobs.values()].filter(j => !j.active && !j.timer)
      .sort((a, b) => a.distance - b.distance);
    while (queue.length && this.running < limit) {
      const job = queue.shift();
      const { tile, url, attempt } = job;
      job.active = true;
      job.started = performance.now();
      this.running++;
      tile.onload = () => this.finish(job, null);
      tile.onerror = e => this.finish(job, e);
      job.timer = setTimeout(() => {
        tile.onerror = tile.onload = null;
        tile.removeAttribute('src');
        this.finish(job, new Error('底图请求超时'));
      }, desktop ? 9000 : 6500);
      tile.src = !attempt ? url : desktop ? url + '?retry=' + attempt
        : url.replace(/0([1-4])\.is\./, (_, n) => '0' + ((Number(n) - 1 + attempt) % 4 + 1) + '.is.');
    }
    this.status();
  },

  finish(job, error) {
    if (!this.jobs.has(job.tile)) return;
    this.release(job);
    if (!error) {
      // 首批中心瓦片成功后再逐渐放开外围吞吐，不让慢连接把后续请求切成多轮。
      const elapsed=performance.now()-job.started;
      this.capacity=elapsed>1800 ? Math.max(limits()[0],this.capacity-1) :
        Math.min(this.maximum,this.capacity+1);
      this.failures = 0;
      this.probing = this.paused = false;
      clearTimeout(this.probeTimer);
      job.done(null, job.tile);
    } else {
      if (++this.failures >= FAILURE_LIMIT && !(desktop && !navigator.onLine)) this.pause();
      if (job.attempt < RETRY.length && !(desktop && !navigator.onLine)) {
        this.jobs.set(job.tile, job);
        job.timer = setTimeout(() => {
          job.timer = null;
          this.schedule();
        }, RETRY[job.attempt++]);
      } else {
        this.failedTiles.add(job.tile);
        job.done(error, job.tile);
      }
    }
    this.schedule();
    this.status();
  },

  pause() {
    if (this.paused) return;
    this.paused = true;
    [this.capacity,this.maximum]=limits();
    // 连续失败只放一个探测请求，恢复后才继续批量下载。
    this.probeTimer = setTimeout(() => {
      if (!this._map || !this.paused) return;
      this.paused = false;
      this.probing = true;
      this.schedule();
    }, 4000);
  },

  retryMissing() {
    if (!this._map) return;
    clearTimeout(this.probeTimer);
    this.paused = this.probing = false;
    this.failures = 0;
    clearTimeout(this.slowTimer);
    this.slowTimer = null;
    this.fire('mapstatus', { message: '' });
    for (const [key, { el }] of Object.entries(this._tiles)) {
      const job = this.jobs.get(el);
      if (this.failedTiles.has(el) || (job?.active && performance.now() - job.started >= SLOW_MS)) {
        this._removeTile(key);
      }
    }
    this._update();
    this.schedule();
  },

  status() {
    const failed = this.paused || (this.probing && this.jobs.size > 0) ||
      (this.failedTiles.size > 0 && Object.values(this._tiles).some(t => t.current && this.failedTiles.has(t.el)));
    if (failed || !this.jobs.size) {
      clearTimeout(this.slowTimer);
      this.slowTimer = null;
      this.fire('mapstatus', { message: failed ? '部分底图未能加载' : '' });
    } else if (!this.slowTimer) {
      this.slowTimer = setTimeout(() => {
        if (this.jobs.size) this.fire('mapstatus', { message: '底图加载较慢' });
      }, SLOW_MS);
    }
  },
});

import L from 'leaflet';

const desktop = window.manjiDesktop?.isDesktop === true;

// Leaflet 已按距视口中心的距离排序。再把优先级交给浏览器，避免外围瓦片抢占首批连接。
export const MapTiles = L.TileLayer.extend({
  onAdd(map) {
    if (desktop) {
      this.reloadOnline = () => this.redraw();
      window.addEventListener('online', this.reloadOnline);
    }
    return L.TileLayer.prototype.onAdd.call(this, map);
  },
  onRemove(map) {
    if (desktop) window.removeEventListener('online', this.reloadOnline);
    return L.TileLayer.prototype.onRemove.call(this, map);
  },
  createTile(coords, done) {
    const tile = document.createElement('img');
    const center = this._map.project(this._map.getCenter(), coords.z).divideBy(this.getTileSize().x);
    const distance = Math.hypot(coords.x + 0.5 - center.x, coords.y + 0.5 - center.y);
    tile.alt = '';
    tile.decoding = 'async';
    tile.fetchPriority = distance < 1.5 ? 'high' : distance < 3 ? 'auto' : 'low';
    const url = desktop
      ? '/api/local/tiles/' + [this.options.tileStyle || 'vector', coords.z, coords.x, coords.y].join('/')
      : this.getTileUrl(coords);
    const delays = [350, 1200];
    let attempt = 0;
    let timer;
    function stop() {
      clearTimeout(timer);
      tile.onload = tile.onerror = null;
    }
    function finish(error) {
      stop();
      done(error, tile);
    }
    tile.onload = () => finish(null);
    tile.onerror = (error) => {
      if (attempt === delays.length || (desktop && !navigator.onLine)) return finish(error);
      const delay = delays[attempt++];
      timer = setTimeout(() => {
        if (!tile.isConnected) return;
        // 换同一瓦片服务的子域重试，不添加破坏缓存的时间戳。
        tile.src = desktop ? url + '?retry=' + attempt : url.replace(/0([1-4])\.is\./, (_, n) => '0' + ((Number(n) - 1 + attempt) % 4 + 1) + '.is.');
      }, delay);
    };
    tile.cancelRetry = stop;
    tile.src = url;
    return tile;
  },
});

<script setup>
import { bindPhoto, previewUrl, unbindPhoto } from '../photos.js';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import L from 'leaflet';
import { mountLargeMarkers } from '../largeMarkers.js';
import { FIRST, LAST, RADIUS } from '../clusterIndex.js';
import { MapTiles } from '../mapTiles.js';
import 'leaflet.markercluster';
import { categoryMeta, escapeHtml, wgs84ToGcj02 } from '../utils.js';

const props = defineProps({
  footprints: { type: Array, default: () => [] },
  selectedId: { type: Number, default: null },
  mapStyle: { type: String, default: 'vector' },
  theme: { type: String, default: 'light' },
  fog: { type: Boolean, default: false },
  showRoute: { type: Boolean, default: false },
  addMode: { type: Boolean, default: false },
  tempPin: { type: Object, default: null }, // { lng, lat, name, address, city, province, category, source?, scope?, ... }
  flyTarget: { type: Object, default: null }, // { lng, lat, zoom, keepZoom, padLeft, padRight, ts }
});

const emit = defineEmits(['view-change','map-mounted','map-ready', 'select', 'map-click', 'temp-confirm', 'temp-detail', 'temp-refine', 'temp-close', 'route-play-change', 'effect-error']);

const MIN_ZOOM = FIRST;
const MAX_ZOOM = 18;

const el = ref(null);
const progress = ref(null);
const speed = ref(1);
const playing = ref(false);
const desktop = window.manjiDesktop?.isDesktop === true;
const offline = ref(desktop && !navigator.onLine);
function updateNetwork() { offline.value = !navigator.onLine; }
const mapNotice = ref('');
const initialZoom = window.innerWidth >= 1280 && window.innerHeight >= 760 ? 4.75 : 4.5;
const zoomLevel = ref(initialZoom);
const zoomPercent = computed(() => {
  const pct = ((zoomLevel.value - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)) * 100;
  return `${Math.min(100, Math.max(0, pct))}%`;
});

let map = null;
const tileLayers = {}; // 标准/卫星两个瓦片层各保留一份，切换时不重新创建、切回可复用缓存
let initialFrame;
let clusterGroup = null;
let tempMarker = null;
let fogLayer = null;
let routeLayer = null;
let meMarker = null;
let meCircle = null;
const markers = new Map(); // id → L.Marker
const markerSig = new Map(); // id → 标记内容签名（照片/类型/坐标），没变就不重建
const fpById = new Map(); // id → footprint 对象
let appliedSelectedId = props.selectedId ?? null; // 当前已应用到标记上的选中项，避免每次全量遍历

// 高德栅格瓦片（GCJ-02）：标准矢量 / 卫星影像，无需 Key
const TILE_URLS = {
  vector: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}',
  satellite: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
};

function setTiles(style) {
  if (!map) return;
  const key = style === 'satellite' ? 'satellite' : 'vector';
  for (const [k, layer] of Object.entries(tileLayers)) {
    if (k !== key && map.hasLayer(layer)) map.removeLayer(layer);
  }
  if (!tileLayers[key]) {
    tileLayers[key] = new MapTiles(TILE_URLS[key], {
      tileStyle: key,
      subdomains: '1234',
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      className: 'amap-tiles',
      updateWhenZooming: false,
      keepBuffer: 3,
    });
    tileLayers[key].on('mapstatus', ({ message }) => { mapNotice.value = message; });
    tileLayers[key].once('tileload', () => emit('map-ready'));
  }
  if (!map.hasLayer(tileLayers[key])) tileLayers[key].addTo(map);
}

function retryTiles() {
  tileLayers[props.mapStyle]?.retryMissing();
}

/* ---------------------------- markers ---------------------------- */

// 无照片时同分类的图标配置完全一致。Leaflet 为每个标记创建独立 DOM。
const dotIcons = new Map();
function iconFor(fp, selected = fp.id === props.selectedId) {
  const meta = categoryMeta(fp.category);
  const first = fp.photos?.[0];
  const photo = previewUrl(first);
  const key = meta.color + meta.emoji + Number(selected);
  if (!photo && dotIcons.has(key)) return dotIcons.get(key);
  const inner = photo
    ? `<div class="fp-pin-photo"><img alt="" draggable="false" decoding="async" /></div>`
    : `<div class="fp-pin-dot" style="background:${meta.color}"><span>${meta.emoji}</span></div>`;
  const html = `<div class="fp-pin ${photo ? 'has-photo' : 'no-photo'}${selected ? ' is-selected' : ''}" style="--pin-color:${meta.color}">${inner}<div class="fp-pin-tip"></div></div>`;
  const icon = L.divIcon({ className: 'fp-marker', html, iconSize: [48, 56], iconAnchor: [24, 54] });
  if (!photo) dotIcons.set(key, icon);
  return icon;
}

const sigOf = (fp) => `${fp.lat},${fp.lng}|${fp.category}|${previewUrl(fp.photos?.[0])}`;

// 大册分批挂载，切册、筛选或卸载时取消旧队列。尚未挂载的点不写入增量索引。
let markerFrame = 0;
function attachMarker(fp) {
  const marker = L.marker([fp.lat, fp.lng], {
    icon: iconFor(fp),
    riseOnHover: true,
    zIndexOffset: fp.id === props.selectedId ? 1000 : 0,
  });
  const id = fp.id;
  marker.on('click', () => emit('select', id));
  const url = previewUrl(fp.photos?.[0]);
  if (url) {
    let image;
    marker.on('add', () => {
      image = marker.getElement()?.querySelector('.fp-pin-photo img');
      if (image) bindPhoto(image, url);
    });
    marker.on('remove', () => {
      if (image) unbindPhoto(image);
      image = null;
    });
  }
  markers.set(fp.id, marker);
  fpById.set(fp.id, fp);
  markerSig.set(fp.id, sigOf(fp));
  return marker;
}

function clusterIcon(count) {
  return L.divIcon({
    className: 'cluster-wrap',
    html: `<div class="cluster-badge"><span>${count}</span></div>`,
    iconSize: [44, 44],
  });
}

function forgetMarker(id) {
  markers.delete(id);
  markerSig.delete(id);
  fpById.delete(id);
}

let disposeLarge;
let workerFailed = false;

/** 增量同步标记：只为新增 / 内容有变化的足迹创建标记，其余保留原实例 */
function syncMarkers() {
  if (!map || !clusterGroup) return;
  cancelAnimationFrame(initialFrame);
  cancelAnimationFrame(markerFrame);
  const previewId = props.tempPin?.footprintId ?? null; // 新建足迹预览期间由预览标记代替原标记，避免重叠
  if (disposeLarge && props.footprints.length>=1500 && !previewId && disposeLarge.refresh?.(props.footprints, sigOf)) return;
  disposeLarge?.();
  disposeLarge = null;
  if (props.footprints.length >= 1500 && !workerFailed && window.Worker) {
    // 清掉上一册的真实标记。大册只对视口中的单点创建同款标记及照片绑定。
    if (markers.size) {
      clusterGroup.clearLayers();
      markers.clear();
      markerSig.clear();
      fpById.clear();
    }
    const points = props.footprints.filter(fp =>
      fp.id !== previewId && Number.isFinite(fp.lat) && Number.isFinite(fp.lng));
    el.value.dataset.markerCount = '0';
    disposeLarge = mountLargeMarkers({
      map, points, spider: clusterGroup, pin: attachMarker, forget: forgetMarker, clusterIcon,
      ready(count) { el.value.dataset.markerCount = String(count); },
      fallback() {
        workerFailed = true;
        disposeLarge = null;
        syncMarkers();
      },
    });
    return;
  }
  const nextIds = new Set();
  const toAdd = [];
  const toRemove = [];
  for (const fp of props.footprints) {
    if (!Number.isFinite(fp.lat) || !Number.isFinite(fp.lng)) continue;
    if (fp.id === previewId) continue;
    nextIds.add(fp.id);
    if (fpById.get(fp.id) === fp) continue;
    if (markerSig.get(fp.id) === sigOf(fp) && markers.has(fp.id)) {
      fpById.set(fp.id, fp);
      continue;
    }
    const old = markers.get(fp.id);
    if (old) {
      toRemove.push(old);
      markers.delete(fp.id);
      markerSig.delete(fp.id);
      fpById.delete(fp.id);
    }
    toAdd.push(fp);
  }
  for (const [id, marker] of markers) {
    if (nextIds.has(id)) continue;
    toRemove.push(marker);
    markers.delete(id);
    markerSig.delete(id);
    fpById.delete(id);
  }
  if (toRemove.length) clusterGroup.removeLayers(toRemove);
  let offset = 0;
  // addLayers 每次会重算聚类边界，大册限制为约 8 批，单批最多 1600 个。
  const batchSize = Math.max(1200, Math.min(1600, Math.ceil(toAdd.length / 8)));
  function append() {
    if (!map || !el.value) return;
    const batch = toAdd.slice(offset, offset + batchSize);
    if (batch.length) clusterGroup.addLayers(batch.map(attachMarker), true);
    offset += batch.length;
    el.value.dataset.markerCount = String(markers.size);
    if (offset < toAdd.length) markerFrame = requestAnimationFrame(append);
  }
  append();
}

function updateSelection() {
  const nextId = props.selectedId ?? null;
  const prevId = appliedSelectedId;
  appliedSelectedId = nextId;
  if (prevId === nextId) return;
  // 只需更新「上一次选中」与「当前选中」两个标记（O(1)），不必遍历全部足迹
  for (const id of new Set([prevId, nextId])) {
    if (id == null) continue;
    const marker = markers.get(id);
    const fp = fpById.get(id);
    if (!marker || !fp) continue;
    const selected = id === nextId;
    const pin = marker.getElement()?.querySelector('.fp-pin');
    if (pin) {
      pin.classList.toggle('is-selected', selected);
    } else {
      // 标记还在聚合簇里，DOM 不存在，直接更新图标，等散开时就是选中态
      marker.setIcon(iconFor(fp, selected));
    }
    marker.setZIndexOffset(selected ? 1000 : 0);
  }
}

/* ----------------------------- route ----------------------------- */

/** 父组件已按日期、id 倒序排列，逆向遍历即为连线顺序（最早 → 最晚）。 */
function buildRouteStops() {
  const stops = [];
  for (let i = props.footprints.length - 1; i >= 0; i--) {
    const f = props.footprints[i];
    if (f.inRoute === false || !f.visitDate || !Number.isFinite(f.lat) || !Number.isFinite(f.lng)) continue;
    stops.push({
      id: f.id,
      lat: f.lat,
      lng: f.lng,
      routeMode: f.routeMode || 'auto',
    });
  }
  return stops;
}

// 按需加载。等待分包时用户可能已经关掉效果、切册或离开页面，挂载前再读当前状态。
let loadingFog = false;
let loadingRoute = false;
const routeReady = ref(false);

function syncCorridor() {
  fogLayer?.setRoute(routeLayer?.legs ?? null);
}

function removeFog() {
  fogLayer?.destroy();
  fogLayer = null;
}

async function syncFog() {
  if (!map || loadingFog) return;
  if (!props.fog) {
    fogLayer?.setEnabled(false);
    return;
  }
  if (!fogLayer) {
    loadingFog = true;
    try {
      const { FogLayer } = await import('../fogLayer.js');
      if (!map || !props.fog) return;
      fogLayer = new FogLayer(map, {
        theme: props.theme,
        onHidden: removeFog,
        onError: () => emit('effect-error', 'fog'),
      });
      syncCorridor();
    } catch (error) {
      console.warn('迷雾加载失败', error);
      if (map && props.fog) emit('effect-error', 'fog');
      return;
    } finally {
      loadingFog = false;
    }
  }
  fogLayer.setPoints(props.footprints);
  fogLayer.setEnabled(true);
}

function removeRoute() {
  routeReady.value = false;
  routeLayer?.stop();
  routeLayer?.destroy();
  routeLayer = null;
  syncCorridor();
}

async function syncRoute() {
  if (!map || loadingRoute) return;
  if (!props.showRoute) {
    if (routeLayer) removeRoute();
    return;
  }
  let stops = buildRouteStops();
  if (!routeLayer) {
    if (stops.length < 2) return;
    loadingRoute = true;
    try {
      const { RouteLayer } = await import('../routeLayer.js');
      if (!map || !props.showRoute) return;
      stops = buildRouteStops();
      if (stops.length < 2) return;
      routeLayer = new RouteLayer(map, {
        theme: props.theme,
        onPlaybackChange: value => { playing.value=value; emit('route-play-change', value); },
      });
    } catch (error) {
      console.warn('连线加载失败', error);
      if (map && props.showRoute) emit('effect-error', 'route');
      return;
    } finally {
      loadingRoute = false;
    }
  }
  routeLayer.onProgress = value => { if (progress.value) progress.value.value = value; };
  routeLayer.setStops(stops);
  routeLayer.setEnabled(true);
  routeReady.value = routeLayer.legs.length > 0;
  syncCorridor();
}

/** 播放旅行连线：播放前若整条线路没有完全在视野内，先温和地把镜头带到能看到全程的位置 */
function toggleRoutePlayback() {
  if (!routeLayer || !props.showRoute) return false;
  if (routeLayer.isPlaying()) {
    routeLayer.stop();
    return false;
  }
  const stops = buildRouteStops();
  if (stops.length < 2) return false;
  const bounds = L.latLngBounds(stops.map((s) => [s.lat, s.lng]));
  const nw = map.latLngToContainerPoint(bounds.getNorthWest());
  const se = map.latLngToContainerPoint(bounds.getSouthEast());
  const span = Math.max(Math.abs(se.x - nw.x), Math.abs(se.y - nw.y));
  // 线路出界，或缩得太小（例如相邻两站被图钉盖住）时，先把镜头带到能看清整段旅程的位置
  if (!map.getBounds().contains(bounds) || span < 150) {
    const narrow = window.innerWidth < 720;
    map.fitBounds(bounds, {
      paddingTopLeft: L.point(narrow ? 28 : 56, 92),
      paddingBottomRight: L.point(narrow ? 28 : 420, narrow ? 150 : 84),
      maxZoom: 10,
      animate: true,
    });
  }
  routeLayer.setSpeed(speed.value);
  return routeLayer.play();
}

function stopRoutePlayback() {
  routeLayer?.stop();
}

/* --------------------------- temp search pin --------------------------- */

function renderTempPin() {
  if (!map) return;
  if (tempMarker) { map.removeLayer(tempMarker); tempMarker = null; }
  const tp = props.tempPin;
  if (!tp) return;

  const isCreated = tp.footprintId != null; // 新建足迹预览（使用足迹自己的标记样式）
  if (isCreated) {
    const fp = props.footprints.find((f) => f.id === tp.footprintId);
    if (fp) {
      tempMarker = L.marker([tp.lat, tp.lng], {
        icon: iconFor(fp, false),
        zIndexOffset: 2000,
      });
    }
  }
  if (!tempMarker) {
    const html = '<div class="search-pin"><div class="sp-ring"></div><div class="sp-body">＋</div></div>';
    tempMarker = L.marker([tp.lat, tp.lng], {
      icon: L.divIcon({ className: 'search-marker', html, iconSize: [44, 52], iconAnchor: [22, 50] }),
      zIndexOffset: 2000,
    });
  }
  const isLoading = Boolean(tp.loading);
  const isMapDraft = tp.source === 'map';
  const metaParts = [];
  if (!isLoading) {
    if (tp.category) metaParts.push(`<span class="tmp-popup-tag">${escapeHtml(categoryMeta(tp.category).label || tp.category)}</span>`);
    // 地图标点的地址已含省市区，不再重复展示 region
    const region = isMapDraft ? '' : [tp.province, tp.city].filter((v) => v && v !== tp.name).join(' · ');
    if (region) metaParts.push(`<span class="tmp-popup-region">${escapeHtml(region)}</span>`);
    if (tp.visitDate) metaParts.push(`<span class="tmp-popup-date">${escapeHtml(tp.visitDate)}</span>`);
    const coords = `${Number(tp.lat).toFixed(4)}, ${Number(tp.lng).toFixed(4)}`;
    metaParts.push(`<span class="tmp-popup-coord" title="经纬度（GCJ-02）">${coords}</span>`);
  }
  let actions = '';
  if (!isLoading) {
    if (isCreated) {
      actions = `<button type="button" class="tmp-popup-btn ghost tmp-popup-close">关闭</button>
                 <button type="button" class="tmp-popup-btn tmp-popup-detail">查看详情</button>`;
    } else if (isMapDraft) {
      actions = tp.canRefine
        ? `<button type="button" class="tmp-popup-btn ghost tmp-popup-refine">放大看精确位置</button>
           <button type="button" class="tmp-popup-btn tmp-popup-add">${escapeHtml(tp.confirmLabel || '按当前尺度记录')}</button>`
        : `<button type="button" class="tmp-popup-btn ghost tmp-popup-close">关闭</button>
           <button type="button" class="tmp-popup-btn tmp-popup-add">${escapeHtml(tp.confirmLabel || '在这里添加足迹')}</button>`;
    } else {
      actions = `<button type="button" class="tmp-popup-btn ghost tmp-popup-detail">查看详情</button>
                 <button type="button" class="tmp-popup-btn tmp-popup-add">在这里添加足迹</button>`;
    }
  }
  const title = isLoading ? '正在识别位置…' : (tp.name || '这里');
  const popupHtml = `<div class="tmp-popup${isMapDraft ? ' tmp-popup-map' : ''}"${tp.scope ? ` data-scope="${escapeHtml(tp.scope)}"` : ''}>
      <div class="tmp-popup-title">${escapeHtml(title)}</div>
      ${!isLoading && tp.address ? `<div class="tmp-popup-addr">${escapeHtml(tp.address)}</div>` : ''}
      ${!isLoading && tp.scopeHint ? `<div class="tmp-popup-hint">${escapeHtml(tp.scopeHint)}</div>` : ''}
      ${metaParts.length ? `<div class="tmp-popup-meta">${metaParts.join('')}</div>` : ''}
      ${actions ? `<div class="tmp-popup-actions">${actions}</div>` : ''}
    </div>`;
  tempMarker.bindPopup(popupHtml, {
    closeButton: false,
    offset: L.point(0, isCreated ? -50 : -46),
    autoPanPadding: [30, 100],
    minWidth: 226,
    maxWidth: 292,
  });
  tempMarker.on('popupopen', (e) => {
    const root = e.popup.getElement();
    const detailBtn = root?.querySelector('.tmp-popup-detail');
    const addBtn = root?.querySelector('.tmp-popup-add');
    const refineBtn = root?.querySelector('.tmp-popup-refine');
    const closeBtn = root?.querySelector('.tmp-popup-close');
    if (detailBtn && !detailBtn.dataset.bound) {
      detailBtn.dataset.bound = '1';
      detailBtn.addEventListener('click', () => emit('temp-detail'));
    }
    if (addBtn && !addBtn.dataset.bound) {
      addBtn.dataset.bound = '1';
      addBtn.addEventListener('click', () => {
        emit('temp-confirm');
        map.closePopup();
      });
    }
    if (refineBtn && !refineBtn.dataset.bound) {
      refineBtn.dataset.bound = '1';
      refineBtn.addEventListener('click', () => emit('temp-refine'));
    }
    if (closeBtn && !closeBtn.dataset.bound) {
      closeBtn.dataset.bound = '1';
      closeBtn.addEventListener('click', () => {
        emit('temp-close');
        map.closePopup();
      });
    }
  });
  tempMarker.addTo(map);
  tempMarker.openPopup();
}

/* ----------------------------- flying ----------------------------- */

function flyToTarget(t) {
  if (!t || !map) return;
  const zoom = t.keepZoom ? map.getZoom() : (t.zoom != null ? t.zoom : Math.min(Math.max(map.getZoom(), 14), 16));
  const opts = { duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.01 : 0.9 };
  const target = L.latLng(t.lat,t.lng);
  // flyTo 忽略 bounds padding，直接将可见区域中心的偏移换算到目标层级。
  const top = t.padBottom ? 112 : t.padLeft ? 96 : 0;
  const offset = L.point(((t.padRight||0)-(t.padLeft||0))/2, ((t.padBottom||0)-top)/2);
  map.flyTo(map.unproject(map.project(target,zoom).add(offset),zoom),zoom,opts);
}

/* ----------------------------- zoom slider ----------------------------- */

function syncZoom() {
  if (map) zoomLevel.value = map.getZoom();
}

function setZoom(z) {
  if (!map) return;
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 4) / 4));
  if (Math.abs(next - map.getZoom()) < 0.01) return;
  map.setZoom(next, { animate: true });
  zoomLevel.value = next;
}

function onZoomInput(e) {
  setZoom(Number(e.target.value));
}

function zoomBy(delta) {
  if (!map) return;
  setZoom(map.getZoom() + delta);
}

/* ----------------------------- locate ----------------------------- */

function locateUser() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('当前浏览器不支持定位'));
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const [lng, lat] = wgs84ToGcj02(pos.coords.longitude, pos.coords.latitude);
        if (meCircle) map.removeLayer(meCircle);
        if (meMarker) map.removeLayer(meMarker);
        meCircle = L.circle([lat, lng], {
          radius: Math.min(Math.max(pos.coords.accuracy || 60, 30), 500),
          color: '#2f7f78', weight: 1, fillColor: '#2f7f78', fillOpacity: 0.12, interactive: false,
        }).addTo(map);
        meMarker = L.marker([lat, lng], {
          icon: L.divIcon({ className: 'me-marker', html: '<div class="me-dot"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
          interactive: false,
          zIndexOffset: 1500,
        }).addTo(map);
        map.flyTo([lat, lng], Math.max(map.getZoom(), 13), { duration: 0.9 });
        resolve({ lat, lng });
      },
      (err) => {
        const msg = err.code === 1 ? '定位权限被拒绝，请在浏览器设置中允许定位'
          : err.code === 3 ? '定位超时，请稍后再试'
          : '暂时无法获取当前位置';
        reject(new Error(msg));
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
    );
  });
}

/* ----------------------------- lifecycle ----------------------------- */

onMounted(() => {
  if (desktop) {
    window.addEventListener('online', updateNetwork);
    window.addEventListener('offline', updateNetwork);
  }
  map = L.map(el.value, {
    center: [35.2, 105.5],
    zoom: initialZoom,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    zoomSnap: 0.25,
    zoomDelta: 0.5,
    wheelPxPerZoomLevel: 90,
    zoomControl: false,
    attributionControl: false, // 去掉右下角「© 高德地图」常驻标识
  });
  zoomLevel.value = map.getZoom();
  map.on('zoom', syncZoom);
  map.on('zoomend', syncZoom);
  map.on('moveend', syncZoom);
  map.on('moveend', () => {
    const {lat,lng}=map.getCenter();
    emit('view-change',{lat,lng,zoom:map.getZoom()});
  });

  setTiles(props.mapStyle);

  syncFog();
  syncRoute();

  clusterGroup = L.markerClusterGroup({
    showCoverageOnHover: false,
    spiderfyOnMaxZoom: true,
    disableClusteringAtZoom: LAST + 1,
    maxClusterRadius: RADIUS,
    iconCreateFunction: cluster => clusterIcon(cluster.getChildCount()),
  });
  map.addLayer(clusterGroup);

  map.on('click', (e) => {
    if (props.addMode) emit('map-click', { lat: e.latlng.lat, lng: e.latlng.lng, zoom: map.getZoom() });
  });

  // 先让底图和控件进入绘制队列，再批量挂载已有足迹。
  initialFrame = requestAnimationFrame(() => {
    syncMarkers();
  });
  renderTempPin();
  if (props.flyTarget) flyToTarget(props.flyTarget);

  emit('map-mounted');
  setTimeout(() => map?.invalidateSize(), 60);
});

onBeforeUnmount(() => {
  window.removeEventListener('online', updateNetwork);
  window.removeEventListener('offline', updateNetwork);
  cancelAnimationFrame(initialFrame);
  cancelAnimationFrame(markerFrame);
  disposeLarge?.();
  removeFog();
  removeRoute();
  markers.clear();
  markerSig.clear();
  fpById.clear();
  if (map) {
    map.remove();
    map = null;
  }
});

watch(() => props.mapStyle, (s) => setTiles(s));
watch([() => props.fog, () => props.footprints], syncFog);
watch([() => props.showRoute, () => props.footprints], syncRoute);
watch(() => props.theme, (t) => {
  fogLayer?.setTheme(t);
  routeLayer?.setTheme(t);
});
// 足迹数组每次变化都是新数组（新增/更新/删除/筛选都会替换），不必 deep 遍历；syncMarkers 内部再做增量 diff
watch([() => props.footprints, () => props.tempPin?.footprintId ?? null], syncMarkers);
watch(() => props.selectedId, updateSelection);
watch(() => props.tempPin, renderTempPin);
watch(() => props.flyTarget, (t) => flyToTarget(t));

function focusVisible(fp,height) {
  if (!map || !fp || innerWidth>720) return;
  const usableBottom = innerHeight-height-10;
  const desiredY = Math.max(140, (108+usableBottom)/2+22);
  const pin = map.latLngToContainerPoint([fp.lat,fp.lng]);
  if (Math.abs(pin.y-desiredY)>3) map.panBy([pin.x-innerWidth/2, pin.y-desiredY],{animate:true,duration:0.24});
}
function overview(points=props.footprints, animate=true) {
  if (!map) return;
  if (!points.length) { map.setView([35.2,105.5], initialZoom,{animate});return; }
  const bounds=L.latLngBounds(points.map(p=>[p.lat,p.lng]));
  const mobile=innerWidth<=720;
  map.fitBounds(bounds,{maxZoom:12,animate,paddingTopLeft:L.point(mobile?35:76,mobile?160:120),
    paddingBottomRight:L.point(mobile?58:112,mobile?165:106)});
}
function restoreView(view) {
  if (!map) return;
  map.stop();
  if (view && Number.isFinite(view.lat) && Number.isFinite(view.lng) && Number.isFinite(view.zoom)) {
    map.setView([view.lat,view.lng],view.zoom,{animate:false});
  } else overview(props.footprints,false);
}
defineExpose({ routeReady, overview, restoreView, focusVisible, locateUser, toggleRoutePlayback, stopRoutePlayback });
</script>

<template>
  <div ref="el" class="map-root" :class="{ 'is-adding': addMode }"></div>
  <div v-if="offline" class="offline-map-note glass" role="status">已离线 · 仅显示缓存的地图区域和缩放级别</div>
  <div v-else-if="mapNotice" class="offline-map-note map-notice glass" role="status">
    {{ mapNotice }} <button type="button" @click="retryTiles">重试</button>
  </div>
  <div v-if="playing" class="play-controls glass">
    <input ref="progress" type="range" aria-label="旅程进度" min="0" max="1" step="0.001" value="0" @input="routeLayer?.seek(+$event.target.value)" />
    <select v-model.number="speed" aria-label="播放速度" @change="routeLayer?.setSpeed(+$event.target.value)">
      <option v-for="v in [0.5,1,2,4]" :value="v" :key="v">{{ v }}×</option>
    </select>
  </div>
  <div class="zoom-slider glass" role="group" aria-label="地图缩放">
    <button type="button" class="zoom-step" title="放大" aria-label="放大" :disabled="zoomLevel >= MAX_ZOOM" @click="zoomBy(0.5)">+</button>
    <div class="zoom-track">
      <input
        class="zoom-range"
        type="range"
        :min="MIN_ZOOM"
        :max="MAX_ZOOM"
        step="0.25"
        :value="zoomLevel"
        :style="{ '--zoom-pct': zoomPercent }"
        aria-label="地图缩放级别"
        @input="onZoomInput"
      />
    </div>
    <button type="button" class="zoom-step" title="缩小" aria-label="缩小" :disabled="zoomLevel <= MIN_ZOOM" @click="zoomBy(-0.5)">−</button>
    <span class="zoom-level" aria-hidden="true">{{ Math.round(zoomLevel) }}</span>
  </div>
</template>

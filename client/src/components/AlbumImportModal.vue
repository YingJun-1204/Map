<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import L from 'leaflet';
import { api } from '../api.js';
import { MapTiles } from '../mapTiles.js';
import { CATEGORIES, categoryMeta, compressImage, escapeHtml, todayStr } from '../utils.js';
import {
  MAX_CLUSTER_PHOTOS,
  analyzeAlbum,
  buildCluster,
  draftFromReverse,
  loadSampleFiles,
  suggestClusterForPhoto,
} from '../exifImport.js';

const TILE_URL = 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}';

const props = defineProps({
  reverseEnabled: { type: Boolean, default: true },
  existingStops: {type:Array,default:()=>[]},
  saveCluster: { type: Function, required: true },
});
const emit = defineEmits(['close', 'done', 'busy']);

/* ------------------------------ state ------------------------------ */

const step = ref(1); // 1 选择照片；2 确认并生成
const fileInput = ref(null);
const mapEl = ref(null);
const listEl = ref(null);
const dragActive = ref(false);

const photos = ref([]); // 解析成功（可读）的照片
const clusters = ref([]); // 可编辑的候选足迹
const pending = ref([]); // 没有 GPS 的照片
const parseWarnings = ref([]);
const activeKey = ref(null);

const recognize = ref(false);
const mergeSource = ref(null);
const analyzing = ref(false);
const analyzingTotal = ref(0);
const analyzingDone = ref(0);
const analyzingLabel = ref('正在读取照片 EXIF…');
const analyzeError = ref('');

const importing = ref(false);
const importTotal = ref(0);
const importDone = ref(0);
const preparingIndex = ref(0);
const importLabel = ref('');
const importError = ref('');
const prepPercent = ref(0);
const errorText = ref('');

let disposed = false;
let parseRun = 0;
let map = null;
let tileLayer = null;
let markersLayer = null;
let resizeObs = null;
const markerById = new Map();
const objectUrls = new Set();
const timers = [];
let savedFootprints = [];
let savedPhotoTotal = 0;

/* ---------------------------- computed ---------------------------- */

const gpsCount = computed(() => photos.value.filter((p) => p.hasGps).length);
const remainingClusters = computed(() => clusters.value.filter((c) => c.include && c.savedId == null));
const savedClusters = computed(() => clusters.value.filter((c) => c.savedId != null));
const includedForMap = computed(() => clusters.value.filter((c) => c.include));
const activePhotoCount = computed(() =>
  remainingClusters.value.reduce((n, c) => n + clusterPhotoList(c).length, 0));
const skippedPhotoCount = computed(() => {
  return Math.max(0, photos.value.length - savedPhotoTotal - activePhotoCount.value);
});
const progressPct = computed(() => {
  if (!importing.value || !importTotal.value) return 0;
  const p = (preparingIndex.value + prepPercent.value) / importTotal.value;
  return Math.min(98, Math.max(4, Math.round(p * 100)));
});
const canPrimary = computed(() =>
  !importing.value && !remainingClusters.value.some(invalidCount) && (remainingClusters.value.length > 0 || savedClusters.value.length > 0));
const primaryText = computed(() => {
  if (importing.value) {
    return `已保存 ${importDone.value} / ${importTotal.value} · 剩余 ${importTotal.value-importDone.value} 站`;
  }
  if (!remainingClusters.value.length) return '完成';
  return savedClusters.value.length
    ? `继续生成剩余 ${remainingClusters.value.length} 个`
    : `确认生成 ${remainingClusters.value.length} 个足迹`;
});

const markerSig = computed(() =>
  clusters.value.map((c) => `${c.id}:${c.index}:${c.include ? 1 : 0}:${c.category}:${activeKey.value === c.id ? 1 : 0}`).join('|'));
const titleSig = computed(() => clusters.value.map((c) => `${c.id}:${c.title}`).join('|'));

watch(markerSig, () => {
  if (step.value === 2 && map) renderMarkers();
});
watch(titleSig, () => {
  for (const c of clusters.value) {
    const marker = markerById.get(c.id);
    if (marker) marker.setTooltipContent(markerTip(c));
  }
});

/* ----------------------------- helpers ----------------------------- */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatPhotoTime(ts) {
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatSpan(meters) {
  if (!Number.isFinite(meters) || meters <= 0) return '';
  return meters < 1000 ? `${Math.max(1, Math.round(meters))} m` : `${(meters / 1000).toFixed(1)} km`;
}

function fileLabel(name) {
  return String(name || '照片').replace(/\.[^.]+$/, '');
}

function photoTip(p) {
  return [fileLabel(p.name), p.device, p.hasTime ? formatPhotoTime(p.time) : '无拍摄时间'].filter(Boolean).join(' · ');
}

function placeLine(c) {
  if (c.address) return c.address;
  return `${Number(c.lat).toFixed(4)}, ${Number(c.lng).toFixed(4)}`;
}

const assignedByCluster = computed(() => {
  const groups = new Map();
  for (const p of pending.value) {
    if (!p.assignTo) continue;
    if (!groups.has(p.assignTo)) groups.set(p.assignTo, []);
    groups.get(p.assignTo).push(p);
  }
  return groups;
});

function assignedPending(c) {
  return assignedByCluster.value.get(c.id) || [];
}

function allPhotos(c) {
  return [...c.photos, ...assignedPending(c)];
}

function clusterPhotoList(c) {
  return allPhotos(c).filter(p => !p.skip);
}

function invalidCount(c) {
  const count = clusterPhotoList(c).length;
  return count === 0 || count > MAX_CLUSTER_PHOTOS;
}

let splitId = 0;
function rearranged() {
  clusters.value.forEach((c,i) => { c.index = i + 1; });
  for (const p of pending.value) p.suggestionId = suggestClusterForPhoto(p, remainingClusters.value);
  errorText.value = '';
}

function splitPhotos(c) {
  const moved = c.photos.filter(p => p.skip);
  if (!moved.length || moved.length === c.photos.length) return;
  const retained = buildCluster(c.photos.filter(p => !p.skip));
  moved.forEach(p => { p.skip = false; });
  const separate = buildCluster(moved);
  // 保留用户对原足迹的修改，新组按自己的时间和位置重新识别。
  const sameDate = c.visitDate === c.dateStr;
  Object.assign(c, retained, { id: c.id, visitDate: sameDate ? retained.dateStr : c.visitDate });
  const at = clusters.value.indexOf(c) + 1;
  clusters.value.splice(at, 0, editableCluster({ ...separate, id: 'split-' + ++splitId }, at));
  rearranged();
  const added = clusters.value[at];
  void resolvePlace(added);
  selectCluster(added, { pan: true });
}

function mergeInto(c, targetId) {
  const target = remainingClusters.value.find(item => item.id === targetId);
  if (!target || c === target || c.savedId != null) return;
  // 合并使用目标的日期、名称与位置，所有图片仍可逐张取舍。
  target.photos = [...target.photos, ...c.photos];
  const combined = buildCluster(target.photos);
  for (const key of ['count', 'spanMeters', 'timeStart', 'timeEnd']) target[key] = combined[key];
  for (const p of assignedPending(c)) p.assignTo = target.id;
  clusters.value = clusters.value.filter(item => item !== c);
  rearranged();
  selectCluster(target, { pan: true, scroll: true });
}

function clusterLabel(id) {
  const c = clusters.value.find((x) => x.id === id);
  return c ? (c.title || `地点 ${c.index}`) : '';
}

function suggestionTarget(p) {
  if (!p.suggestionId) return null;
  return remainingClusters.value.find((c) => c.id === p.suggestionId) || null;
}

function countText(c) {
  const total = clusterPhotoList(c).length;
  const parts = [`已选 ${total} / ${allPhotos(c).length} 张`];
  if (c.count > 1 && c.spanMeters > 0) parts.push(`组内相距 ${formatSpan(c.spanMeters)}`);
  return parts.join(' · ');
}

/* --------------------------- object URLs --------------------------- */

function trackUrl(url) {
  if (url) objectUrls.add(url);
}

function cleanupUrls() {
  for (const url of objectUrls) {
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
  }
  objectUrls.clear();
}

/* ------------------------------- map ------------------------------- */

function markerTip(c) {
  return `<b>${escapeHtml(c.title || '未命名地点')}</b>${c.title ? '' : ` <span>#${c.index}</span>`}`;
}

function initMap() {
  if (map || !mapEl.value) return;
  map = L.map(mapEl.value, {
    zoomControl: false,
    attributionControl: false,
    minZoom: 3,
    maxZoom: 18,
    zoomSnap: 0.5,
    zoomDelta: 0.5,
    doubleClickZoom: true,
    scrollWheelZoom: true,
  }).setView([35.2, 105.5], 4);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  tileLayer = new MapTiles(TILE_URL, {
    subdomains: '1234',
    minZoom: 3,
    maxZoom: 18,
    className: 'amap-tiles',
    updateWhenZooming: false,
    keepBuffer: 2,
  });
  tileLayer.addTo(map);
  markersLayer = L.layerGroup().addTo(map);
  map.on('click', () => {
    if (activeKey.value != null) activeKey.value = null;
  });
  renderMarkers();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObs = new ResizeObserver(() => map?.invalidateSize({ animate: false }));
    resizeObs.observe(mapEl.value);
  }
  requestAnimationFrame(() => {
    if (!map) return;
    map.invalidateSize({ animate: false });
    fitMap();
  });
  timers.push(setTimeout(() => {
    if (!map) return;
    map.invalidateSize({ animate: false });
    fitMap();
  }, 180));
}

function teardownMap() {
  resizeObs?.disconnect();
  resizeObs = null;
  markerById.clear();
  markersLayer = null;
  tileLayer = null;
  if (map) {
    map.remove();
    map = null;
  }
}

function renderMarkers() {
  if (!map || !markersLayer) return;
  markersLayer.clearLayers();
  markerById.clear();
  for (const c of clusters.value) {
    if (!c.include) continue;
    const meta = categoryMeta(c.category);
    const active = activeKey.value === c.id;
    const icon = L.divIcon({
      className: 'album-marker',
      html: `<div class="album-pin${active ? ' is-active' : ''}" style="--ap-color:${meta.color}"><span>${c.index}</span></div>`,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
    });
    const marker = L.marker([c.lat, c.lng], {
      icon,
      keyboard: false,
      riseOnHover: true,
      zIndexOffset: active ? 1000 : 0,
    });
    marker.bindTooltip(markerTip(c), {
      direction: 'top',
      offset: [0, -15],
      opacity: 1,
      className: 'album-map-tip',
    });
    marker.on('click', () => selectFromMarker(c));
    marker.addTo(markersLayer);
    markerById.set(c.id, marker);
  }
}

function fitMap() {
  if (!map) return;
  const list = includedForMap.value.length ? includedForMap.value : clusters.value;
  if (!list.length) return;
  if (list.length === 1) {
    map.setView([list[0].lat, list[0].lng], 13, { animate: false });
    return;
  }
  const bounds = L.latLngBounds(list.map((c) => [c.lat, c.lng]));
  map.fitBounds(bounds, { padding: [46, 46], maxZoom: 12, animate: false });
}

function selectCluster(c, { pan = true, scroll = false } = {}) {
  activeKey.value = c.id;
  if (pan && map && c.include) {
    map.flyTo([c.lat, c.lng], Math.max(map.getZoom(), 12.5), { duration: 0.55, easeLinearity: 0.25 });
  }
  if (scroll && listEl.value) {
    const node = document.getElementById(`album-cluster-${c.id}`);
    node?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function selectFromMarker(c) {
  selectCluster(c, { pan: false, scroll: true });
}

function onCardClick(e, c) {
  if (e.target?.closest?.('input, select, button, label, a, option')) return;
  selectCluster(c, { pan: true });
}

/* ---------------------------- photo pick ---------------------------- */

function openPicker() {
  if (analyzing.value || importing.value) return;
  fileInput.value?.click();
}

function onPick(e) {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (files.length) startIngest(files);
}

function onDragLeave(e) {
  if (!e.currentTarget?.contains(e.relatedTarget)) dragActive.value = false;
}

function onDrop(e) {
  dragActive.value = false;
  if (analyzing.value || importing.value) return;
  const files = Array.from(e.dataTransfer?.files || []);
  if (files.length) startIngest(files);
}

function resetParsed() {
  cancelParse?.();
  mergeSource.value = null;
  parseRun += 1;
  teardownMap();
  cleanupUrls();
  photos.value = [];
  clusters.value = [];
  pending.value = [];
  parseWarnings.value = [];
  activeKey.value = null;
  errorText.value = '';
  importError.value = '';
  importDone.value = 0;
  importTotal.value = 0;
  prepPercent.value = 0;
  savedFootprints = [];
  savedPhotoTotal = 0;
}

function resetAll() {
  if (importing.value) return;
  analyzing.value = false;
  resetParsed();
  step.value = 1;
  analyzeError.value = '';
  if (fileInput.value) fileInput.value.value = '';
}

async function startIngest(files) {
  if (analyzing.value || importing.value) return;
  analyzeError.value = '';
  resetParsed();
  const run = parseRun;
  analyzing.value = true;
  analyzingTotal.value = files.length;
  analyzingDone.value = 0;
  analyzingLabel.value = `正在读取 ${files.length} 张照片的 EXIF…`;
  step.value = 1;
  try {
    await ingestFiles(files, run);
  } catch (err) {
    if (disposed || run !== parseRun) return;
    analyzing.value = false;
    analyzeError.value = err?.message || '读取照片失败，请重试';
  }
}

async function useSamples() {
  if (analyzing.value || importing.value) return;
  analyzeError.value = '';
  if (step.value !== 1) resetAll();
  resetParsed();
  const run = parseRun;
  analyzing.value = true;
  analyzingLabel.value = '正在加载示例相册…';
  analyzingTotal.value = 0;
  analyzingDone.value = 0;
  try {
    const files = await loadSampleFiles();
    if (disposed || run !== parseRun) return;
    analyzingTotal.value = files.length;
    analyzingDone.value = 0;
    analyzingLabel.value = `正在读取 ${files.length} 张照片的 EXIF…`;
    await ingestFiles(files, run);
  } catch (err) {
    if (disposed || run !== parseRun) return;
    analyzing.value = false;
    analyzeError.value = err?.message || '示例照片加载失败，请改选本地照片';
  }
}

function editableCluster(c, idx) {
  return {
    ...c,
    index: idx + 1,
    title: '',
    address: '',
    city: '',
    province: '',
    category: '城市',
    visitDate: c.dateStr,
    include: true,
    reverseState: props.reverseEnabled && recognize.value ? 'loading' : 'off',
    placeNote: '',
    titleTouched: false,
    addressTouched: false,
    categoryTouched: false,
    titleError: false,
    savedId: null,
  };
}

let cancelParse;
async function readAlbum(files, run) {
  const progress = done => { if (!disposed && run === parseRun) analyzingDone.value = done; };
  if (window.Worker && !window.manjiDesktop?.exif) {
    let worker;
    try {
      worker = new Worker(new URL('../album.worker.js', import.meta.url), { type: 'module' });
      return await new Promise((resolve, reject) => {
        cancelParse = () => resolve(null);
        worker.onmessage = ({ data }) => {
          if (data.done) progress(data.done);
          else if (data.error) reject(new Error(data.error));
          else resolve(data.result);
        };
        worker.onerror = e => { e.preventDefault(); reject(new Error('无法启动照片解析线程')); };
        worker.postMessage(files);
      });
    } catch {
      if (disposed || run !== parseRun) return null;
      // 部分老版本浏览器无法启动模块 Worker，继续使用相同算法。
    } finally {
      worker?.terminate();
      cancelParse = null;
    }
  }
  return analyzeAlbum(files, progress);
}

async function ingestFiles(files, run) {
  const result = await readAlbum(files, run);
  if (!result || disposed || run !== parseRun) return;
  const { parsed, groups } = result;
  const byId = new Map();
  parsed.forEach((p, i) => {
    if (p.error) return;
    p.file = files[i];
    p.previewUrl = URL.createObjectURL(p.file);
    trackUrl(p.previewUrl);
    byId.set(p.id, p);
  });

  const valid = parsed.filter((p) => p && !p.error);
  const bad = parsed.filter((p) => p && p.error);
  if (!valid.length) {
    analyzing.value = false;
    analyzeError.value = bad[0]?.error
      ? `没有可读取的照片：${bad[0].error}`
      : '没有可读取的照片，请换一批 JPG / PNG 再试';
    return;
  }

  photos.value = valid;
  parseWarnings.value = bad.length ? [`${bad.length} 个文件不是支持的图片格式，已忽略`] : [];

  const editable = groups.map(({ ids, ...group }, idx) =>
    editableCluster({ ...group, photos: ids.map(id => byId.get(id)) }, idx));
  // 相同名称和大小只能作为提示，避免误删连拍、扫描件或改名文件。
  const seen = new Set();
  for (const file of files) seen.add(file.name+'|'+file.size);
  if (seen.size < files.length) parseWarnings.value.push('有 '+(files.length-seen.size)+' 张同名同大小的照片，请核对后导入');
  const stopKey = f => [f.visitDate,Number(f.lat).toFixed(4),Number(f.lng).toFixed(4)].join('|');
  const known = new Set(props.existingStops.map(stopKey));
  for (const c of editable) {
    if (known.has(stopKey(c))) c.possibleDuplicate=true;
    known.add(stopKey(c));
  }
  clusters.value = editable;
  pending.value = valid
    .filter((p) => !p.hasGps)
    .map((p) => ({
      ...p,
      assignTo: null,
      suggestionId: suggestClusterForPhoto(p, editable),
    }));

  analyzing.value = false;
  activeKey.value = null;
  step.value = 2;
  if (!editable.length) {
    // 没有带 GPS 的照片：直接进入预览，提示换照片或参考示例
    for (const p of pending.value) p.suggestionId = null;
    return;
  }
  await nextTick();
  initMap();
  // 注意从 clusters.value 取响应式代理再回填逆地理结果，直接改原始对象不会触发界面更新
  if (!props.reverseEnabled || !recognize.value) {
    for (const c of clusters.value) void resolvePlace(c);
  } else {
    let cursor = 0;
    const jobs = clusters.value.slice();
    async function identify() {
      while (run === parseRun && !disposed && cursor < jobs.length) {
        const c = jobs[cursor++];
        if (c.reverseState === 'loading') await resolvePlace(c);
      }
    }
    void Promise.all([identify(), identify()]);
  }
}

async function resolvePlace(c) {
  if (!props.reverseEnabled || !recognize.value) {
    if (!c.titleTouched && !c.title) c.title = '新足迹';
    c.reverseState = 'off';
    c.placeNote = '未启用地点识别，可手动填写名称';
    return;
  }
  try {
    // 多张照片归并成的候选足迹用几何中心定位：中心点更容易落在景点/街区本身；
    // 若中心反查到写字楼，draftFromReverse 会改用所在街道名
    const { result } = await api.reverse(c.lng, c.lat);
    if (disposed) return;
    const draft = draftFromReverse(result, '新足迹');
    if (!c.titleTouched) c.title = draft.title;
    if (!c.addressTouched) c.address = draft.address;
    if (!c.city) c.city = draft.city;
    if (!c.province) c.province = draft.province;
    if (!c.categoryTouched) c.category = draft.category;
    c.reverseState = 'done';
    c.placeNote = result ? '' : '未识别到具体地点，可手动填写';
  } catch {
    if (disposed) return;
    if (!c.titleTouched && !c.title) c.title = '新足迹';
    c.reverseState = 'error';
    c.placeNote = '地点识别失败，可手动填写';
  }
}

/* --------------------------- edit / assign --------------------------- */

function toggleInclude(c, checked) {
  if (c.savedId != null) return;
  c.include = checked;
  c.titleError = false;
  if (!checked) {
    for (const p of pending.value) {
      if (p.assignTo === c.id) p.assignTo = null;
    }
  }
}

function assignPhoto(p, value) {
  const id = value == null || value === '' ? null : String(value);
  p.skip = false;
  p.assignTo = id && remainingClusters.value.some((c) => c.id === id) ? id : null;
}

function onTitleInput(c) {
  c.titleTouched = true;
  c.titleError = false;
}

/* ------------------------------ import ------------------------------ */

async function preparePhotos(list) {
  const results = new Array(list.length);
  let cursor = 0;
  let finished = 0;
  prepPercent.value = 0;
  async function worker() {
    while (cursor < list.length) {
      const idx = cursor++;
      const p = list[idx];
      try {
        const compressed = await compressImage(p.file);
        let thumb = null;
        try {
          thumb = await compressImage(compressed, { maxSide: 420, quality: 0.78, passthroughGif: false });
        } catch { /* 缩略图失败时由服务端回退原图，不影响上传 */ }
        results[idx] = { file: compressed, thumb, src: p };
      } catch {
        results[idx] = null;
      }
      finished += 1;
      prepPercent.value = finished / list.length;
    }
  }
  await Promise.all(Array.from({ length: Math.min(2, list.length) }, () => worker()));
  return results.filter(Boolean);
}

async function confirmImport() {
  if (importing.value || disposed) return;
  errorText.value = '';
  importError.value = '';
  const targets = remainingClusters.value.slice();
  if (!targets.length) return;

  for (const c of targets) {
    if (invalidCount(c)) return;
    if (!c.title.trim()) {
      errorText.value = `请给地点 ${c.index} 填写名称`;
      c.titleError = true;
      selectCluster(c, { pan: true, scroll: true });
      const node = document.getElementById(`album-cluster-${c.id}`)?.querySelector('.ac-title');
      node?.focus();
      return;
    }
    if (!c.visitDate) {
      errorText.value = `请选择「${c.title.trim()}」的到访日期`;
      selectCluster(c, { pan: true, scroll: true });
      return;
    }
  }

  importing.value = true;
  errorText.value = '';
  importTotal.value = targets.length;
  importDone.value = 0;
  prepPercent.value = 0;
  importLabel.value = targets[0].title.trim();
  emit('busy', true);
  const runSavedBefore = savedFootprints.length;

  try {
    let group = [], count = 0;
    async function flush() {
      if (!group.length) return;
      if (disposed) throw new Error('窗口已关闭');
      const saved=await props.saveCluster(group.map(g=>g.payload));
      for (const [index,{c,list}] of group.entries()) {
        const fp=saved[index];
        c.savedId=fp.id;
        savedFootprints.push(fp);
        savedPhotoTotal+=list.length;
        pending.value=pending.value.filter(p=>p.assignTo!==c.id || p.skip);
        c.photos=list;
        for(const p of pending.value) if(p.assignTo===c.id) p.assignTo=null;
        importDone.value++;
      }
      group=[]; count=0;
    }
    for (let i = 0; i < targets.length; i++) {
      const c = targets[i];
      if (disposed) throw new Error('窗口已关闭');
      const label = c.title.trim();
      const list = clusterPhotoList(c).filter((p) => p && p.file);
      if (count+list.length>10 || group.length>=5) await flush();
      preparingIndex.value = i;
      importLabel.value = label;
      const prepared = await preparePhotos(list);
      if (disposed) throw new Error('窗口已关闭');
      if (prepared.length !== list.length) {
        throw new Error(`「${label}」的照片无法读取，请换成 JPG / PNG 后重试`);
      }
      const payload = {
        mode: 'add',
        fields: {
          title: label,
          visitDate: c.visitDate,
          category: c.category || '城市',
          address: (c.address || '').trim(),
          city: c.city || '',
          province: c.province || '',
          lat: c.lat,
          lng: c.lng,
          notes: '',
          inRoute: '1',
        },
        newFiles: prepared.map((p) => ({ file: p.file, thumb: p.thumb })),
        removePhotoIds: [],
      };
      group.push({c,list,payload});
      count+=list.length;
    }
    await flush();

    importing.value = false;
    emit('busy', false);
    if (!remainingClusters.value.length) {
      emit('done', {
        footprints: savedFootprints.slice(),
        count: savedFootprints.length,
        photoCount: savedPhotoTotal,
        skippedPhotos: Math.max(0, photos.value.length - savedPhotoTotal),
      });
    } else {
      const doneNow = savedFootprints.length - runSavedBefore;
      importError.value = `已生成 ${doneNow} 个，还有 ${remainingClusters.value.length} 个未完成`;
    }
  } catch (err) {
    importing.value = false;
    emit('busy', false);
    const done = targets.filter((c) => c.savedId != null).length;
    const msg = err?.message || '生成足迹失败，请稍后再试';
    importError.value = done ? `已生成 ${done} 个，随后失败：${msg}` : msg;
    if (err?.status === 413) importError.value = `${msg}（可先在设置里查看存储空间）`;
  }
}

function onPrimary() {
  if (importing.value) return;
  if (!remainingClusters.value.length && savedClusters.value.length) {
    requestClose();
    return;
  }
  void confirmImport();
}

/* ------------------------------ close ------------------------------ */

function requestClose() {
  if (importing.value) return;
  emit('close', { saved: savedClusters.value.length });
}

function onModalKey(e) {
  if (e.key !== 'Escape') return;
  // 捕获阶段拦截，避免 Esc 穿透到地图把弹窗后面其他浮层一并关掉
  e.preventDefault();
  e.stopPropagation();
  if (!importing.value) requestClose();
}

onMounted(() => {
  window.addEventListener('keydown', onModalKey, true);
});

onBeforeUnmount(() => {
  disposed = true;
  cancelParse?.();
  parseRun += 1;
  window.removeEventListener('keydown', onModalKey, true);
  for (const t of timers) clearTimeout(t);
  timers.length = 0;
  teardownMap();
  cleanupUrls();
});
</script>

<template>
  <div class="modal-mask album-mask" @mousedown.self="requestClose">
    <div
      class="modal-card album-card"
      :class="{ 'is-step1': step === 1 }"
      role="dialog"
      aria-modal="true"
      aria-labelledby="album-title"
    >
      <header class="album-head">
        <div class="album-head-main">
          <span class="modal-kicker">ALBUM TO FOOTPRINTS</span>
          <div class="album-title-row">
            <h2 id="album-title" class="serif">相册落痕</h2>
            <p class="album-sub">
              {{ step === 1 ? '从照片里读取拍摄地点与时间，自动归并成足迹' : '确认要生成的足迹与照片，每一处名字、日期与分类都可以修改' }}
            </p>
          </div>
        </div>
        <div class="album-steps" aria-hidden="true">
          <span :class="{ active: step === 1, done: step === 2 }"><i>01</i> 选择照片</span>
          <b></b>
          <span :class="{ active: step === 2 && !importing, done: importing }"><i>02</i> 确认足迹</span>
          <b></b>
          <span :class="{ active: importing }"><i>03</i> 点亮地图</span>
        </div>
        <button type="button" class="icon-btn album-close" title="关闭" aria-label="关闭" :disabled="importing" @click="requestClose">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <div v-if="importing" class="album-progress" role="progressbar" :aria-valuenow="progressPct" aria-valuemin="0" aria-valuemax="100" aria-label="正在生成足迹">
        <i :style="{ width: progressPct + '%' }"></i>
      </div>

      <!-- 第一步：选择照片 -->
      <div v-if="step === 1" class="album-body album-pick-body">
        <div
          class="album-drop"
          :class="{ 'drag-over': dragActive, 'is-busy': analyzing }"
          @dragenter.prevent="dragActive = true"
          @dragover.prevent="dragActive = true"
          @dragleave.prevent="onDragLeave"
          @drop.prevent="onDrop"
        >
          <input
            ref="fileInput"
            class="album-file"
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
            tabindex="-1"
            aria-hidden="true"
            @change="onPick"
          />

          <div v-if="analyzing" class="album-loading" role="status">
            <span class="album-orbit" aria-hidden="true"><i></i></span>
            <h3 class="serif">{{ analyzingLabel }}</h3>
            <p v-if="analyzingTotal">正在读取 {{ analyzingDone }} / {{ analyzingTotal }} 张照片的拍摄地点与时间</p>
            <p v-else>正在准备示例照片…</p>
            <div class="album-bar" aria-hidden="true">
              <i :style="{ width: analyzingTotal ? Math.max(8, Math.round(analyzingDone / analyzingTotal * 100)) + '%' : '36%' }"></i>
            </div>
          </div>

          <template v-else>
            <svg class="album-art" viewBox="0 0 140 110" fill="none" aria-hidden="true">
              <rect x="20" y="30" width="58" height="44" rx="7" transform="rotate(-7 49 52)" fill="var(--surface-2)" stroke="var(--line-strong)" stroke-width="1.6" />
              <rect x="42" y="25" width="64" height="48" rx="7" transform="rotate(4 74 49)" fill="var(--surface)" stroke="var(--line-strong)" stroke-width="1.6" />
              <rect x="50" y="33" width="48" height="32" rx="3" transform="rotate(4 74 49)" fill="var(--teal)" opacity="0.16" />
              <path d="M53 58l12-13 9 8 7-6 13 13" transform="rotate(4 74 49)" fill="var(--teal)" opacity="0.62" />
              <circle cx="85" cy="40" r="4" fill="var(--accent)" opacity="0.9" />
              <circle cx="108" cy="78" r="17" fill="var(--accent)" />
              <path d="M108 88c-5.5-6.3-8.2-9.6-8.2-12.8a8.2 8.2 0 1 1 16.4 0c0 3.2-2.7 6.5-8.2 12.8Z" fill="var(--surface)" />
              <circle cx="108" cy="75" r="3" fill="var(--accent)" />
            </svg>
            <h3 class="serif">把旅行照片拖到这里</h3>
            <p>根据拍摄时间和位置整理行程。预览时可以选照片、拆分或合并站点。</p>
            <div class="album-drop-actions">
              <button type="button" class="btn primary" @click="openPicker">选择照片</button>
              <button type="button" class="btn ghost" @click="useSamples">用示例相册试试 <em>9 张</em></button>
            </div>
            <div class="album-formats" aria-hidden="true">
              <span><i>01</i> 读取 EXIF 拍摄地点</span>
              <span><i>02</i> 按时间和距离分组</span>
              <span><i>03</i> 确认后生成足迹与照片</span>
            </div>
          </template>
        </div>

        <div v-if="analyzeError" class="album-banner error" role="alert">{{ analyzeError }}</div>
        <label v-if="reverseEnabled" class="album-recognize">
          <input v-model="recognize" type="checkbox" :disabled="analyzing" />
          自动识别地点名称（预览时通过服务端向高德发送候选地点坐标）
        </label>
        <p class="album-privacy">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10V8a5 5 0 0 1 10 0v2" /><rect x="4.5" y="10" width="15" height="10" rx="3" /><path d="M12 14v2.5" /></svg>
          确认前照片留在本机。按同一天、6 小时内、相距不超过 1.5 公里分组。无定位的照片可手动归入已有足迹。
        </p>
      </div>

      <!-- 第二步：预览与确认 -->
      <template v-else>
        <div class="album-body album-body-preview">
          <div class="album-stats">
            <div class="album-stat"><b>{{ photos.length }}</b><span>张可读照片</span></div>
            <div class="album-stat"><b>{{ gpsCount }}</b><span>张含拍摄地点</span></div>
            <div class="album-stat"><b>{{ clusters.length }}</b><span>个候选足迹</span></div>
            <div class="album-stat" :class="{ warn: pending.length > 0 }"><b>{{ pending.length }}</b><span>张待定位</span></div>
            <button type="button" class="album-repick" :disabled="importing" title="回到第一步，重新选择照片" @click="resetAll">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.3-5.6" /><path d="M4 5v4h4" /></svg>
              重新选择
            </button>
          </div>

          <div v-if="importError || parseWarnings.length" class="album-banners">
            <div v-if="importError" class="album-banner error" role="alert">
              <span>{{ importError }}<template v-if="savedClusters.length">（成功生成的足迹已经保存，可继续重试剩余项目）</template></span>
            </div>
            <div v-for="(w, i) in parseWarnings" :key="i" class="album-banner warn">{{ w }}</div>
          </div>

          <div class="album-preview" :inert="importing" :class="{ single: !clusters.length, 'is-locked': importing }">
            <div ref="listEl" class="album-list">
              <template v-if="clusters.length">
                <article
                  v-for="c in clusters"
                  :id="'album-cluster-' + c.id"
                  :key="c.id"
                  class="album-cluster"
                  :class="{
                    'is-active': activeKey === c.id,
                    'is-off': !c.include,
                    'is-saved': c.savedId != null,
                    'is-error': c.titleError,
                  }"
                  @click="onCardClick($event, c)"
                >
                  <div class="ac-head">
                    <span class="ac-num" :style="{ '--ac-color': categoryMeta(c.category).color }">{{ c.index }}</span>
                    <div class="ac-title-wrap">
                      <input
                        v-model="c.title"
                        class="ac-title serif"
                        type="text"
                        maxlength="60"
                        :disabled="c.savedId != null"
                        :placeholder="c.reverseState === 'loading' ? '正在识别地点…' : '给这个足迹起个名字'"
                        aria-label="足迹名称"
                        @input="onTitleInput(c)"
                      />
                      <div class="ac-place">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.4-6.5-10.4a6.5 6.5 0 1 1 13 0C18.5 15.6 12 21 12 21Z" /><circle cx="12" cy="10.4" r="2.2" /></svg>
                        <span v-if="c.reverseState === 'loading'" class="ac-loading">正在识别所在位置…</span>
                        <template v-else>
                          <span class="ac-place-text">{{ placeLine(c) }}</span>
                          <em v-if="c.placeNote" class="ac-note">{{ c.placeNote }}</em>
                        </template>
                      </div>
                    </div>
                    <label class="ac-include" @click.stop>
                      <input
                        type="checkbox"
                        :checked="c.include"
                        :disabled="c.savedId != null"
                        @change="toggleInclude(c, $event.target.checked)"
                      />
                      <span>{{ c.savedId != null ? '已生成' : c.include ? '导入' : '已跳过' }}</span>
                    </label>
                  </div>

                  <div v-if="c.possibleDuplicate" class="ac-note">同一天已有附近的足迹，请核对是否重复</div>
                  <div class="ac-meta">
                    <label class="ac-meta-item">
                      <span>日期</span>
                      <input v-model="c.visitDate" type="date" :disabled="c.savedId != null" aria-label="到访日期" />
                      <em v-if="!c.dateFromExif" class="ac-note" title="照片里没有拍摄时间，默认使用今天">默认今天</em>
                    </label>
                    <label class="ac-meta-item">
                      <span>分类</span>
                      <select v-model="c.category" :disabled="c.savedId != null" aria-label="足迹分类" @change="c.categoryTouched = true">
                        <option v-for="cat in CATEGORIES" :key="cat.key" :value="cat.key">{{ cat.emoji }} {{ cat.label }}</option>
                      </select>
                    </label>
                    <span class="ac-stat">{{ countText(c) }}</span>
                  </div>

                  <div class="ac-photos">
                    <button
                      v-for="p in allPhotos(c)" :key="p.id" type="button"
                      class="ac-photo" :class="{ 'is-pending': !p.hasGps, 'is-skipped': p.skip }"
                      :disabled="importing || c.savedId != null || !c.include"
                      :aria-pressed="!p.skip" :aria-label="(p.skip ? '选入 ' : '取消选入 ') + p.name"
                      :title="photoTip(p)" @click.stop="p.skip = !p.skip"
                    >
                      <img :src="p.previewUrl" alt="" loading="lazy" draggable="false" />
                      <span class="ac-choice">{{ p.skip ? '＋' : '✓' }}</span>
                      <span v-if="!p.hasGps" class="ac-pending-tag">归入</span>
                    </button>
                  </div>
                  <template v-if="c.include && c.savedId == null">
                    <p v-if="invalidCount(c)" class="ac-warn">每站需选 1–{{ MAX_CLUSTER_PHOTOS }} 张。点击照片调整，或把未选照片分成另一站。</p>
                    <div class="ac-group-tools" v-if="c.photos.length > 1 || remainingClusters.length > 1">
                      <button v-if="c.photos.length > 1" type="button" class="ac-split"
                        :disabled="importing || !c.photos.some(p => p.skip) || c.photos.every(p => p.skip)"
                        @click.stop="splitPhotos(c)">未选定位照片另建一站</button>
                      <button v-if="remainingClusters.length > 1 && mergeSource !== c.id" type="button" :disabled="importing" @click.stop="mergeSource = c.id">合并到另一站</button>
                      <select v-if="remainingClusters.length > 1 && mergeSource === c.id" aria-label="合并到另一站，沿用目标的日期和位置"
                        :disabled="importing" @click.stop @change="mergeInto(c, $event.target.value)">
                        <option value="">沿用目标站的日期和位置…</option>
                        <option v-for="other in remainingClusters.filter(o => o.id !== c.id)" :key="other.id" :value="other.id">
                          {{ other.index }} · {{ other.title }} · {{ other.visitDate }}
                        </option>
                      </select>
                    </div>
                  </template>
                </article>
              </template>

              <div v-else class="album-empty">
                <span class="album-empty-mark serif">无</span>
                <h3 class="serif">这批照片里没有可用的拍摄地点</h3>
                <p>照片缺少 GPS 信息，常见于社交软件转发图、截图，或拍摄时没开定位。可以换一批保留原图的照片，或先用示例相册体验完整流程。</p>
                <div class="album-empty-actions">
                  <button type="button" class="btn primary" @click="resetAll">换一批照片</button>
                  <button type="button" class="btn ghost" @click="useSamples">用示例相册试试</button>
                </div>
              </div>

              <section v-if="pending.length" class="album-pending">
                <header class="ap-head">
                  <div>
                    <h3>未定位照片 <em>{{ pending.length }}</em></h3>
                    <p>没有 GPS 信息，可以按拍摄时间归入上方某个足迹，或本次先跳过；归入后会随那个足迹一起保存。</p>
                  </div>
                </header>
                <div class="ap-list">
                  <div v-for="p in pending" :key="p.id" class="ap-item">
                    <img :src="p.previewUrl" alt="" loading="lazy" draggable="false" />
                    <div class="ap-info">
                      <strong>{{ fileLabel(p.name) }}</strong>
                      <span>{{ p.hasTime ? formatPhotoTime(p.time) : '无拍摄时间' }}<template v-if="p.device"> · {{ p.device }}</template></span>
                    </div>
                    <div class="ap-actions">
                      <button
                        v-if="suggestionTarget(p) && p.assignTo !== p.suggestionId"
                        type="button"
                        class="album-suggest"
                        @click="assignPhoto(p, p.suggestionId)"
                      >按时间归入「{{ suggestionTarget(p).title || '地点 ' + suggestionTarget(p).index }}」</button>
                      <select
                        :value="p.assignTo || ''"
                        aria-label="把这张照片归入哪个足迹"
                        @change="assignPhoto(p, $event.target.value)"
                      >
                        <option value="">不导入</option>
                        <option v-for="c in remainingClusters" :key="c.id" :value="c.id">归入 {{ c.index }} · {{ c.title || '未命名' }}</option>
                      </select>
                    </div>
                  </div>
                </div>
              </section>
            </div>

            <aside v-if="clusters.length" class="album-side">
              <div class="album-map-wrap">
                <div ref="mapEl" class="album-map" aria-label="候选足迹地图预览"></div>
                <span class="album-map-tag glass">足迹预览 · {{ includedForMap.length }} 个候选</span>
                <button type="button" class="album-map-fit" title="回到全览" @click="fitMap">全览</button>
              </div>
              <p class="album-map-hint">点击左侧卡片可放大查看这一处；编号与地图图钉一一对应。地点名称、日期与分类都能直接修改。</p>
            </aside>
          </div>

          <div v-if="errorText" class="album-banner error" role="alert">{{ errorText }}</div>
        </div>

        <footer class="album-foot">
          <div class="album-foot-info" :class="{ busy: importing }">
            <template v-if="importing">
              <span class="album-dot" aria-hidden="true"></span>
              正在生成「{{ importLabel }}」 · 第 {{ Math.min(importTotal, preparingIndex + 1) }} / {{ importTotal }} 个足迹
            </template>
            <template v-else-if="remainingClusters.length">
              将生成 <b>{{ remainingClusters.length }}</b> 个足迹 · 归档 <b>{{ activePhotoCount }}</b> 张照片
              <template v-if="skippedPhotoCount > 0"> · 另有 {{ skippedPhotoCount }} 张不导入</template>
            </template>
            <template v-else-if="savedClusters.length">已生成 {{ savedClusters.length }} 个足迹</template>
          </div>
          <div class="album-foot-actions">
            <button type="button" class="btn ghost" :disabled="importing" @click="resetAll">换一批照片</button>
            <button type="button" class="btn primary" :disabled="!canPrimary" @click="onPrimary">
              <span v-if="importing" class="album-spinner" aria-hidden="true"></span>
              {{ primaryText }}
            </button>
          </div>
        </footer>
      </template>
    </div>
  </div>
</template>

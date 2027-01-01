<script setup>
import { nextTick, computed, defineAsyncComponent, h, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { clearPrivateDrafts, removeDraft, readDraft } from './drafts.js';
import SearchBar from './components/SearchBar.vue';
import { setPhotoOwner, forgetPhotos } from './photos.js';
import { atlasStore } from './atlasStore.js';
import { api } from './api.js';
import { applyRouteChanges, newestFirst, upsertSorted } from './footprints.js';
import { createDemoBooks, saveDemoFootprint, releaseDemoPhotos } from './demo.js';
import { guessCategory, formatBytes, categoryLabel } from './utils.js';

// 在地图引擎下载期间即可使用导航、搜索和登录。非首屏组件按需加载。
function lazyView(loader) {
  return defineAsyncComponent({
    loader,
    onError(_err, retry, fail, attempts) {
      if (attempts === 1) setTimeout(retry, 450);
      else fail();
    },
    errorComponent: { render: () => h('button', { class: 'btn primary chunk-reload', onClick: reload }, '加载失败，点击刷新') },
  });
}

const loadAuthModal = () => import('./components/AuthModal.vue');
const loadFootprintForm = () => import('./components/FootprintForm.vue');
const MapView = lazyView(() => import('./components/MapView.vue'));
const BookMenu = lazyView(() => import('./components/BookMenu.vue'));
const FootprintForm = lazyView(loadFootprintForm);
const StatsModal = lazyView(() => import('./components/StatsModal.vue'));
const AlbumImportModal = lazyView(() => import('./components/AlbumImportModal.vue'));
const AuthModal = lazyView(loadAuthModal);
const AccountSecurityModal = lazyView(() => import('./components/AccountSecurityModal.vue'));
const LightboxView = lazyView(() => import('./components/LightboxView.vue'));
const KeyNoticeModal = lazyView(() => import('./components/KeyNoticeModal.vue'));
const SettingsModal = lazyView(() => import('./components/SettingsModal.vue'));
const RouteModal = lazyView(() => import('./components/RouteModal.vue'));
const TimelineDrawer = lazyView(() => import('./components/TimelineDrawer.vue'));
const FootprintPanel = lazyView(() => import('./components/FootprintPanel.vue'));

let idleTask;
function warmNextView() {
  if (idleTask != null || navigator.connection?.saveData || !window.requestIdleCallback) return;
  idleTask = window.requestIdleCallback(() => {
    const load = user.value || desktop ? loadFootprintForm : loadAuthModal;
    load().catch(() => {}); // 预取失败不影响页面，点击后重试。
  });
}

/* ------------------------------ state ------------------------------ */

const mapRef = ref(null);
const desktop = window.manjiDesktop?.isDesktop === true;
const user = ref(null);
const switchingBook = ref(false);
const reload = () => window.location.reload();

const webBookState = shallowRef(null);
let demoBooks;
let demoMarks = new Map();
const atlasBookId = computed(() => desktop ? user.value?.id : webBookState.value?.current.id);
const atlas = computed(() => {
  const bookId = atlasBookId.value;
  return bookId ? atlasStore(bookId, isDemo.value ? demoMarks : null) : null;
});
const bookPhotos = computed(() => footprints.value.reduce((n, fp) => n + (fp.photoCount ?? fp.photos.length), 0));

function useWebBook(state) {
  webBookState.value = state;
  api.useBook(isDemo.value ? null : state?.current.id);
}

function resetBookView() {
  undoDelete();
  sessionEpoch++;
  mapClickSeq++;
  selectedId.value = tempPin.value = flyTarget.value = null;
  ui.lightbox = ui.form = null;
  ui.route = ui.stats = ui.album = addMode.value = menuOpen.value = false;
  clearFilters();
  mapRef.value?.stopRoutePlayback();
  if (desktop) ui.timeline = false;
  routeItemBusy.value = null;
  storage.value = null;
  listPhase.value = 'ready';
  if (!desktop && !isDemo.value) setPhotoOwner(user.value.id, expireSession);
}

async function manageBook(action, payload) {
  const state = desktop ? config.value.localBooks : webBookState.value;
  if (!state || !bookReady.value) return;
  const epoch = sessionEpoch;
  const id = state.current.id;
  if (action === 'remove') {
    let max = 0, total = 0;
    for (const fp of footprints.value) { max = Math.max(max, fp.id); total += fp.revision || 1; }
    payload = { ...payload, version: max + ':' + total };
  }
  if (pendingDelete.value) undoDelete();
  switchingBook.value = true;
  try {
    const operations = {
      create: () => api.newBook(payload.name),
      rename: () => api.renameBook(id, payload.name),
      remove: () => api.deleteBook(id, payload),
      switch: () => api.switchBook(payload.id),
    };
    const result = isDemo.value
      ? demoBooks.change(action, payload, footprints.value)
      : await operations[action]();
    if (epoch !== sessionEpoch) return;
    if (isDemo.value && action === 'remove') demoMarks.delete(id);
    if (desktop) {
      // 切册响应包含同一时刻的册信息和列表，无需重建页面或底图。
      const books = action === 'rename' ? result : result.bookState;
      config.value.localBooks = books;
      user.value = books.current;
      api.useBook(books.current.id);
    } else useWebBook(result.bookState);
    if (action !== 'rename') {
      resetBookView();
      footprints.value = result.footprints;
      if (!isDemo.value) void loadStorage();
    }
    if (!desktop && !isDemo.value && action !== 'switch') {
      sessionChannel?.postMessage({ type: 'books', owner: user.value.id, action, id });
    }
    toast(action === 'rename' ? '足迹册已重命名' : '已打开「' + result.bookState.current.name + '」', 'success');
  } catch (err) {
    if (epoch !== sessionEpoch) return;
    if (err.status === 401) return expireSession();
    throw err;
  } finally {
    switchingBook.value = false;
  }
}

async function switchBook(id) {
  if (id === atlasBookId.value || !bookReady.value) return;
  try { await manageBook('switch', { id }); }
  catch (err) { toast(err.message || '切换足迹册失败', 'error'); }
}
const isDemo = computed(() => user.value?.demo === true);
const booting = ref(true);
// 仅存不具备登录能力的会话标识。掉线重开时先补办退出，不加载原用户的私人内容。
const logoutKey = 'manji-pending-logout';
const pendingLogout = ref(!desktop && localStorage.getItem(logoutKey) || '');
const endingSession = ref(false);
async function retryLogout() {
  const sid = pendingLogout.value;
  if (!sid || endingSession.value) return;
  endingSession.value = true;
  try {
    const result = await api.logout(sid);
    if (!result.ok || pendingLogout.value !== sid) return;
    if (localStorage.getItem(logoutKey) === sid) localStorage.removeItem(logoutKey);
    pendingLogout.value = '';
    if (!result.replaced) toast('已退出登录');
  } catch { /* 保持待退出状态，联网或手动点击后再试 */ }
  finally { endingSession.value = false; }
}
function syncLogout(event) {
  if (desktop || event.key !== logoutKey) return;
  pendingLogout.value = localStorage.getItem(logoutKey) || '';
  if (pendingLogout.value) {
    if (booting.value && !user.value) sessionEpoch++;
    expireSession();
  }
}
const sessionFailed = ref(false);
const configFailed = ref(false);
const listPhase = ref('idle');
const bookReady = computed(() => !!user.value && listPhase.value === 'ready' && !switchingBook.value);
let listVersion = 0;
const config = ref({
  searchProvider: 'photon',
  hasAmap: false,
  keySettingsEnabled: false,
  usingDefaultKey: false,
  hasCustomKey: false,
  maskedKey: '',
  emailEnabled: false,
  demoEnabled: false,
});
// 按日期、id 倒序；修改时替换数组和变动的记录，避免深层代理所有照片。
const footprints = shallowRef([]);
const storage = ref(null); // { usedBytes, quotaBytes, unlimited, remainingBytes, percent, photoCount }
const updateState = ref(null); // 桌面版自动更新状态
const updateBusy = ref(false);
const updateCheckedManually = ref(false);
const closePrompt = ref(false); // 桌面版：点击窗口关闭按钮后的二次确认
const rememberClose = ref(false);
let closeAnswering = false;
const selectedId = ref(null);
const theme = ref(localStorage.getItem('shj-theme') === 'dark' ? 'dark' : 'light');
const mapStyle = ref(localStorage.getItem('shj-map-style') === 'satellite' ? 'satellite' : 'vector');
const showRoute = ref(localStorage.getItem('shj-route') === '1');
const showFog = ref(localStorage.getItem('shj-fog') === '1');
const addMode = ref(false);
const tempPin = ref(null);
const flyTarget = ref(null);
const filters = reactive({ year: 'all', category: 'all' });
const viewKey = computed(()=>user.value && atlasBookId.value ?
  'manji:view:'+(desktop?'desktop':isDemo.value?'demo':user.value.id)+':'+atlasBookId.value : '');
let activeView='', lastView, mountedMap=false;
const demoViews=new Map();
function persistView(view=lastView) {
  if (view) lastView=view;
  if (!activeView || activeView!==viewKey.value || !lastView || !bookReady.value) return;
  const record={...lastView,style:mapStyle.value,year:filters.year,category:filters.category};
  try {
    if (isDemo.value) demoViews.set(activeView,record);
    else (desktop?localStorage:sessionStorage).setItem(activeView,JSON.stringify(record));
  } catch {}
}
async function restoreBookView() {
  const key=viewKey.value;
  if (!key) {activeView='';lastView=null;demoViews.clear();return;}
  if (!mountedMap || !bookReady.value || activeView===key) return;
  let saved;
  try {
    saved=isDemo.value ? demoViews.get(key) : JSON.parse((desktop?localStorage:sessionStorage).getItem(key));
  } catch {}
  if (saved) {
    mapStyle.value=saved.style==='satellite'?'satellite':'vector';
    const matches=footprints.value.some(f=>(saved.year==='all'||f.visitDate?.startsWith(saved.year)) &&
      (saved.category==='all'||f.category===saved.category));
    if (matches) {filters.year=saved.year;filters.category=saved.category;}
  }
  await nextTick();
  if (viewKey.value!==key || !bookReady.value || !mapRef.value || key===activeView) return;
  activeView=key;
  lastView=null;
  mapRef.value.restoreView(saved);
}
watch([viewKey,bookReady],restoreBookView,{flush:'post'});
watch([mapStyle,()=>filters.year,()=>filters.category],()=>persistView());
function viewAll() {
  clearFilters();
  selectedId.value=null;
  tempPin.value=null;
  ui.timeline=false;
  mapRef.value?.overview(footprints.value);
}
const menuOpen = ref(false);

const ui = reactive({
  timeline: false,
  stats: false,
  auth: false,
  authMode: 'login',
  form: null, // { mode: 'add' | 'edit', prefill?, footprint? }
  lightbox: null, // { photos, index, title }
  keyNotice: false, // 本地版：使用默认高德 Key 的提醒弹窗
  settings: false, // 本地版：设置弹窗（版本更新 + 高德 Key）
  settingsFocus: 'top', // 'key' 时打开设置后滚动到高德 Key 区域
  security: false, // 账号与安全（修改密码 + 登录邮箱）
  route: false, // 连线设置（勾选参与连线的足迹）
  album: false, // 相册落痕：从照片 EXIF 生成足迹
});
const albumBusy = ref(false);
const formSeq = ref(0);
const formBusy = ref(false);
const formError = ref('');
const routeBusy = ref(false);
const routeItemBusy = ref(null);
const routePlaying = ref(false);
const authBusy = ref(false);
const authError = ref('');
const toasts = ref([]);
let toastSeq = 0;
// 会话代次：登录/登出时递增，用于丢弃过期的异步响应（例如登录途中退出、切换账号）
let sessionEpoch = 0;
const sessionChannel = !desktop && window.BroadcastChannel ? new BroadcastChannel('manji-session') : null;
watch(() => user.value?.id, (id) => {
  const owner = !desktop && !isDemo.value ? id : null;
  setPhotoOwner(owner, expireSession);
  if (id == null) {
    undoDelete();
    clearPrivateDrafts();
    listPhase.value = 'idle';
    if (!desktop) useWebBook(null);
    if (!desktop) {
      try { for (const k of Object.keys(sessionStorage)) if (k.startsWith('manji:view:')) sessionStorage.removeItem(k); } catch {}
    }
    demoMarks = new Map();
    demoBooks?.dispose();
    demoBooks = null;
    ui.lightbox = null;
    ui.form = null;
    ui.security = ui.timeline = ui.route = ui.stats = ui.album = false;
    albumBusy.value = false;
    menuOpen.value = false;
  }
}, { flush: 'sync' });

function expireSession() {
  if (!user.value || isDemo.value || desktop) return;
  sessionEpoch++;
  mapClickSeq++;
  user.value = null;
  footprints.value = [];
  storage.value = selectedId.value = tempPin.value = null;
  addMode.value = false;
  ui.album = false;
  clearFilters();
}
if (sessionChannel) {
  sessionChannel.onmessage = ({ data }) => {
    if (data?.type === 'session') {
      clearPrivateDrafts();
      if (booting.value && !user.value) sessionEpoch++;
      return expireSession();
    }
    if (!user.value || isDemo.value) return;
    if (data?.type === 'books' && data.owner === user.value.id && webBookState.value) {
      if (data.action === 'remove') {
        if (webBookState.value.current.id === data.id) {
          resetBookView();
          useWebBook(null);
          footprints.value = [];
        }
        void loadStorage();
      }
      void loadFootprints();
    }
    if (data?.type === 'removed' && data.owner === user.value.id) {
      forgetPhotos(data.photos);
      ui.lightbox = null;
      void loadFootprints();
      void loadStorage();
    }
  };
}

function invalidatePhotos(photos) {
  if (!photos?.length || isDemo.value || desktop) return;
  forgetPhotos(photos);
  sessionChannel?.postMessage({
    type: 'removed', owner: user.value.id,
    photos: photos.map(({ url, thumbUrl }) => ({ url, thumbUrl })),
  });
}
// 地图选点序号：连续点地图时只保留最后一次触发的表单
let mapClickSeq = 0;

/* ---------------------------- computed ---------------------------- */

const selectedRow = computed(() => footprints.value.find(f => f.id === selectedId.value));
const detail = shallowRef(null);
const detailFailed = ref(false);
let detailSeq = 0;
const selected = computed(() => {
  const row = selectedRow.value;
  if (!row?.partial) return row ?? null;
  return detail.value?.id === row.id && detail.value.revision === row.revision ? detail.value : null;
});
async function loadDetail() {
  const seq = ++detailSeq, epoch = sessionEpoch;
  const row = selectedRow.value;
  detail.value = null;
  detailFailed.value = false;
  if (!row?.partial) return;
  try {
    const { footprint } = await api.footprint(row.id);
    if (seq !== detailSeq || epoch !== sessionEpoch || selectedRow.value !== row) return;
    if (footprint.revision !== row.revision) upsertFootprint(footprint);
    else detail.value = footprint;
  } catch (e) {
    if (seq !== detailSeq || epoch !== sessionEpoch) return;
    if (e.status===401) return expireSession();
    detailFailed.value = true;
  }
}
watch(selectedRow, loadDetail, {flush:'sync'});

// 首次打开后保留抽屉组件，让关闭动画仍能完整播放。
const timelineOpened = ref(false);
const detailOpened = ref(false);
watch(() => ui.timeline, open => { if (open) timelineOpened.value = true; });
watch(selectedId, id => { if (id != null) detailOpened.value = true; });

const years = computed(() => {
  const set = new Set();
  for (const f of footprints.value) if (f.visitDate) set.add(f.visitDate.slice(0, 4));
  return [...set].sort((a, b) => b.localeCompare(a));
});

const hasFilter = computed(() => filters.year !== 'all' || filters.category !== 'all');
const filteredFootprints = computed(() => !hasFilter.value ? footprints.value : footprints.value.filter((f) => {
  if (filters.year !== 'all' && !(f.visitDate || '').startsWith(filters.year)) return false;
  if (filters.category !== 'all' && f.category !== filters.category) return false;
  return true;
}));

const routeSelectedCount = computed(() => filteredFootprints.value.reduce((n, f) => n + Number(f.inRoute !== false), 0));
const fogLitCount = computed(() => filteredFootprints.value.reduce(
  (n, f) => n + Number(Number.isFinite(f.lat) && Number.isFinite(f.lng)), 0,
));
const filterText = computed(() => [
  filters.year !== 'all' ? `${filters.year} 年` : '',
  filters.category !== 'all' ? categoryLabel(filters.category) : '',
].filter(Boolean).join(' · '));

watch(filteredFootprints, (list) => {
  if (selectedId.value != null && !list.some((f) => f.id === selectedId.value)) selectedId.value = null;
});

const updateCheckDisabled = computed(() => updateBusy.value
  || ['checking', 'downloading', 'downloaded'].includes(updateState.value?.status));

const updateButtonText = computed(() => {
  const s = updateState.value?.status;
  if (updateBusy.value || s === 'checking') return '检查中…';
  if (s === 'downloading') return `下载中 ${updateState.value?.percent || 0}%`;
  if (s === 'downloaded') return '待重启更新';
  return '检查更新';
});

/* ---------------------- 桌面版：关闭窗口二次确认 ---------------------- */

const savingWork = computed(() => formBusy.value || albumBusy.value || routeBusy.value || switchingBook.value || deleting.value != null);
const unsavedWork = computed(() => Boolean(editor.value?.changed));
function protectWrites(event) {
  if (!savingWork.value) return;
  event.preventDefault();
  event.returnValue = true;
}
function initClosePrompt() {
  const desktop = window.manjiDesktop;
  if (!desktop?.onCloseRequest) return;
  if (desktop.protectExit) watch(() => savingWork.value || unsavedWork.value, value => {
    desktop.protectExit(value).catch(() => {});
  }, { immediate:true, flush:'sync' });
  desktop.onCloseRequest(() => {
    rememberClose.value = false;
    closeAnswering = false;
    menuOpen.value = false;
    closePrompt.value = true;
  });
}

async function answerClose(action) {
  if (closeAnswering || (action==='quit' && savingWork.value)) return;
  closeAnswering = true;
  const remember = rememberClose.value;
  closePrompt.value = false;
  try {
    await window.manjiDesktop?.answerClose({ action, remember });
  } catch { /* 主进程不可用时静默 */ }
  closeAnswering = false;
}

/* --------------------------- 桌面版自动更新 --------------------------- */

function initUpdates() {
  const updates = window.manjiDesktop?.updates;
  if (!updates) return;
  updates.onStateChange((s) => { updateState.value = { ...updateState.value, ...s }; });
  updates.getState()
    .then((s) => { if (s) updateState.value = { ...updateState.value, ...s }; })
    .catch(() => { /* 更新状态获取失败不影响主流程 */ });
}

async function checkUpdate() {
  const updates = window.manjiDesktop?.updates;
  if (!updates || updateBusy.value) return;
  updateBusy.value = true;
  updateCheckedManually.value = true;
  try {
    const s = await updates.check();
    if (s) updateState.value = s;
    if (s?.status === 'not-available') toast('当前已是最新版本', 'success');
    else if (s?.status === 'error') toast('检查更新失败，请稍后再试', 'error');
    else if (s?.status === 'downloading' || s?.status === 'downloaded') toast('发现新版本，正在准备更新…', 'success');
  } catch {
    toast('检查更新失败，请稍后再试', 'error');
  } finally {
    updateBusy.value = false;
  }
}

async function installUpdate() {
  if (savingWork.value || unsavedWork.value) return toast('请先保存当前修改，再重启更新');
  const updates = window.manjiDesktop?.updates;
  if (!updates || updateState.value?.status !== 'downloaded') return;
  try {
    const started = await updates.install();
    if (started) toast('正在重启并安装更新…', 'success');
  } catch {
    toast('启动更新失败，请稍后再试', 'error');
  }
}

/* ----------------------------- helpers ----------------------------- */

function toast(text, type = 'info') {
  const id = ++toastSeq;
  toasts.value.push({ id, text, type });
  if (!desktop && toasts.value.length > 2) toasts.value.shift();
  setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }, 3400);
}

function upsertFootprint(fp) {
  footprints.value = upsertSorted(footprints.value, fp);
}

/** 飞行时给左右面板 / 底部抽屉留出空间 */
function flyPads() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (w <= 720) return { padLeft: 0, padRight: 0, padBottom: Math.round(h * 0.46) };
  return { padLeft: ui.timeline && w >= 1280 ? 384 : 0, padRight: 424, padBottom: 0 };
}

/* ---------------------- 按地图尺度标点（城市 / 区县 / 街道） ---------------------- */

/** 高德栅格底图大致文字层级：<9 城市、9~12 区县/乡镇、>=12 街道/具体地点 */
function mapScaleForZoom(zoom) {
  const z = Number(zoom) || 0;
  if (z < 9) return 'city';
  if (z < 12) return 'district';
  return 'street';
}

function uniqueParts(...parts) {
  const out = [];
  for (const p of parts) {
    const t = String(p || '').trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

function shortPlaceName(name) {
  const t = String(name || '').trim();
  return t.replace(/(?:市|特别行政区)$/, '') || t;
}

const REFINE_ZOOM = { city: 14, district: 15 };

/**
 * 根据点击时的地图缩放与逆地理结果，生成「当前尺度」的落点草稿：
 * - 城市尺度：合肥 / 安徽省合肥市
 * - 区县尺度：包河区 / 安徽省合肥市包河区
 * - 街道尺度：具体 POI 或街道地址
 * 同时保留原始逆地理结果，用户点「放大看精确位置」时可立即切换为街道尺度，无需再请求一次接口。
 */
function mapDraftFromReverse({ lat, lng, zoom, result }) {
  const z = Number(zoom) || 0;
  const scale = mapScaleForZoom(z);
  const province = result?.province || '';
  const city = result?.city || province || '';
  const district = result?.district || '';
  const base = { lng, lat, source: 'map', zoom: z, province, city, raw: result || null };

  if (!result) {
    if (scale === 'street') {
      return {
        ...base, name: '', address: '', category: '城市', scope: 'street',
        scopeHint: '未能识别附近地点，可直接保留坐标添加',
        confirmLabel: '在这里添加足迹', canRefine: false,
      };
    }
    return {
      ...base, name: '', address: '', category: '城市', scope: scale,
      scopeHint: '未能识别所在城市，可直接保留坐标添加，或放大后重新选点',
      confirmLabel: '在这里添加足迹', canRefine: true,
    };
  }

  if (scale === 'street') {
    const poi = result.name || result.neighborhood || result.building || '';
    const name = poi || result.township || district || city || '';
    const address = result.address || uniqueParts(province, city, district, result.township, result.neighborhood).join('');
    return {
      ...base,
      name,
      address,
      category: guessCategory(`${result.type || ''} ${result.name || ''}`),
      scope: 'street',
      scopeHint: '已定位到具体地点 · 点击地图可更换位置',
      confirmLabel: '在这里添加足迹',
      canRefine: false,
    };
  }

  if (scale === 'district' && district) {
    return {
      ...base,
      name: district,
      address: uniqueParts(province, city, district).join(''),
      category: '城市',
      scope: 'district',
      scopeHint: '当前地图尺度：区县 · 可直接记录，或放大选具体地点',
      confirmLabel: '按区县记录',
      canRefine: true,
    };
  }

  // 城市尺度；区县字段为空时也回退到城市
  const cityName = city || province || '';
  return {
    ...base,
    name: shortPlaceName(cityName),
    address: uniqueParts(province, cityName).join(''),
    category: '城市',
    scope: 'city',
    scopeHint: '当前地图尺度：城市 · 可直接记录，或放大选具体地点',
    confirmLabel: '按城市记录',
    canRefine: true,
  };
}

function onTempRefine() {
  const tp = tempPin.value;
  if (!tp || tp.source !== 'map' || !tp.canRefine) return;
  const zoom = REFINE_ZOOM[tp.scope] || 14;
  const { lat, lng, raw } = tp;
  // 同一次逆地理结果里已包含街道 / POI 信息，直接切到具体地点尺度并保持缩放
  tempPin.value = mapDraftFromReverse({ lat, lng, zoom, result: raw });
  flyTarget.value = { lng, lat, zoom, padLeft: 0, padRight: 0, padBottom: 0, ts: Date.now() };
  toast('已放大到街道级，可点击更精确的位置或直接确认');
}

function exitAddMode() {
  addMode.value = false;
  mapClickSeq += 1;
  if (tempPin.value?.source === 'map') tempPin.value = null;
}

const addHint = computed(() => {
  if (!addMode.value) return '';
  const tp = tempPin.value;
  if (tp?.source === 'map') {
    if (tp.loading) return '正在识别位置… · 按 Esc 取消';
    if (tp.canRefine) return '按当前地图尺度记录，或点「放大看精确位置」再选具体地点 · Esc 取消';
    return '点击地图可更换位置，确认后点「在这里添加足迹」· Esc 取消';
  }
  return '点击地图上的任意位置，标记你去过的地方 · Esc 取消';
});

async function loadFootprints() {
  if (!user.value || isDemo.value) return;
  const epoch = sessionEpoch;
  const version = ++listVersion;
  const stale = () => epoch !== sessionEpoch || version !== listVersion;
  listPhase.value = 'loading';
  try {
    const data = await api.listFootprints();
    if (stale()) return;
    if (!Array.isArray(data.footprints) || (!desktop && !data.bookState?.current)) throw new Error('足迹响应不完整');
    if (!desktop) useWebBook(data.bookState);
    footprints.value = data.footprints;
    listPhase.value = 'ready';
  } catch (e) {
    if (stale()) return;
    if (e.status === 401 && !desktop) return expireSession();
    listPhase.value = 'failed';
  }
}

async function loadStorage() {
  if (!user.value) {
    storage.value = null;
    return;
  }
  const epoch = sessionEpoch;
  try {
    const data = await api.storage();
    if (epoch !== sessionEpoch) return;
    storage.value = data;
  } catch (e) {
    if (epoch !== sessionEpoch) return;
    if (e.status === 401) {
      expireSession();
    }
    // 容量查询失败不打扰用户，也不阻塞足迹列表
  }
}

/* ------------------------------ auth ------------------------------ */

function requireAuth() {
  if (user.value) return bookReady.value;
  if (desktop || booting.value || sessionFailed.value) return false;
  ui.authMode = 'login';
  authError.value = '';
  ui.auth = true;
  toast('请先登录，再记录你的足迹');
  return false;
}

function openAuth(mode = 'login') {
  ui.authMode = mode;
  authError.value = '';
  ui.auth = true;
  menuOpen.value = false;
}

function closeAuth() {
  if (authBusy.value) return;
  ui.auth = false;
  authError.value = '';
}

function switchAuth(mode) {
  ui.authMode = mode;
  authError.value = '';
}

async function submitAuth({ mode, identifier, email, code, password, newPassword }) {
  if (pendingLogout.value) {
    authError.value = '上次退出尚未完成，请先重试退出';
    return;
  }
  if (authBusy.value || booting.value || user.value) return;
  authBusy.value = true;
  authError.value = '';
  try {
    let res;
    if (mode === 'register') {
      res = await api.register({ email, code, password });
    } else if (mode === 'reset') {
      res = await api.resetPassword(email, code, newPassword);
    } else {
      res = await api.login(identifier, password);
    }
    sessionEpoch += 1;
    user.value = res.user;
    ui.auth = false;
    if (isDemo.value) {
      storage.value = null;
      listPhase.value = 'ready';
      demoBooks = createDemoBooks();
      useWebBook(demoBooks.state());
      footprints.value = res.footprints.sort(newestFirst);
      toast('正在体验漫迹，刷新或退出后将清空修改');
      return;
    }
    sessionChannel?.postMessage({ type: 'session' });
    if (mode === 'register') toast(`注册成功，欢迎 ${res.user.username}`, 'success');
    else if (mode === 'reset') toast('密码已重置，已为你自动登录', 'success');
    else toast(`欢迎回来，${res.user.username}`, 'success');
    void loadStorage();
    await loadFootprints();
  } catch (e) {
    authError.value = e.message || '操作失败，请稍后再试';
    if (!ui.auth) toast(authError.value, 'error');
  } finally {
    authBusy.value = false;
  }
}

function startDemo() {
  return submitAuth({ mode: 'login', identifier: 'demo', password: 'demo' });
}

/* ---------------------- 账号与安全（改密 / 邮箱） ---------------------- */

const securityBusy = ref(false);

function openSecurity() {
  menuOpen.value = false;
  securityBusy.value = false;
  ui.security = true;
}

function closeSecurity() {
  if (securityBusy.value) return;
  ui.security = false;
}

function onSecurityNotify(payload) {
  toast(payload.text, payload.type || 'info');
}

function onUserUpdated(nextUser) {
  if (user.value?.id !== nextUser?.id || !nextUser) return;
  if (nextUser.sessionId && nextUser.sessionId !== user.value.sessionId) {
    sessionChannel?.postMessage({ type: 'session' });
  }
  user.value = { ...user.value, ...nextUser };
}

async function logout() {
  menuOpen.value = false;
  const demo = isDemo.value;
  if (demo) {
    footprints.value.forEach((fp) => releaseDemoPhotos(fp.photos));
  } else {
    pendingLogout.value = user.value.sessionId || 'legacy-' + user.value.id;
    try { localStorage.setItem(logoutKey, pendingLogout.value); }
    catch { toast('浏览器存储不可用，请联网完成退出后再关闭页面', 'error'); }
    sessionChannel?.postMessage({ type: 'session' });
  }
  sessionEpoch += 1;
  mapClickSeq += 1;
  user.value = null;
  footprints.value = [];
  storage.value = null;
  selectedId.value = null;
  ui.timeline = false;
  ui.stats = false;
  ui.form = null;
  ui.route = false;
  ui.album = false;
  albumBusy.value = false;
  routeBusy.value = false;
  routeItemBusy.value = null;
  tempPin.value = null;
  addMode.value = false;
  clearFilters();
  if (demo) toast('已退出体验，临时修改已清空');
  else await retryLogout();
}

/* --------------------------- map & selection --------------------------- */

function selectFromMap(id) {
  if (addMode.value) return;
  const fp = footprints.value.find((f) => f.id === id);
  if (!fp) return;
  selectedId.value = id;
  tempPin.value = null;
  flyTarget.value = { lng: fp.lng, lat: fp.lat, zoom: null, ...flyPads(), ts: Date.now() };
}

function selectFromTimeline(id) {
  const fp = footprints.value.find((f) => f.id === id);
  if (!fp) return;
  selectedId.value = id;
  addMode.value = false;
  tempPin.value = null;
  if (window.innerWidth < 1280) ui.timeline = false;
  flyTarget.value = { lng: fp.lng, lat: fp.lat, zoom: null, ...flyPads(), ts: Date.now() };
}

function onSearchSelect(r) {
  if (!r) return;
  mapClickSeq += 1; // 作废尚未返回的地图标点请求，避免覆盖搜索结果
  selectedId.value = null;
  addMode.value = false;
  ui.form = null;
  tempPin.value = {
    lng: r.lng,
    lat: r.lat,
    name: r.name || '',
    address: r.address || '',
    city: r.city || '',
    province: r.province || '',
    category: guessCategory(`${r.type || ''} ${r.name || ''}`),
  };
  // 选点后保持当前地图缩放级别，不立刻放大；由弹窗里的「查看详情」再放大
  flyTarget.value = { lng: r.lng, lat: r.lat, keepZoom: true, padLeft: 0, padRight: 0, padBottom: 0, ts: Date.now() };
}

function onTempDetail() {
  const tp = tempPin.value;
  if (!tp) return;
  if (tp.footprintId != null) {
    // 新建足迹的预览：先打开详情面板，再放大到街道级
    selectedId.value = tp.footprintId;
    tempPin.value = null;
    flyTarget.value = { lng: tp.lng, lat: tp.lat, zoom: 16, ...flyPads(), ts: Date.now() };
    return;
  }
  flyTarget.value = { lng: tp.lng, lat: tp.lat, zoom: 16, padLeft: 0, padRight: 0, padBottom: 0, ts: Date.now() };
}

function onTempClose() {
  tempPin.value = null;
}

const editor = ref(null);
const draftScope = computed(() => user.value && !isDemo.value && atlasBookId.value
  ? [desktop ? 'local' : user.value.id,atlasBookId.value].join('/') : '');
const draftKey = computed(() => draftScope.value && ui.form ? draftScope.value + '/' + (ui.form.footprint?.id || 'new') : '');
const recover = ref(null);
watch([draftScope,bookReady], ([scope,ready]) => {
  recover.value = null;
  if (!scope || !ready || ui.form) return;
  const draft = readDraft(scope + '/new');
  if (draft) recover.value = draft.values;
});
function resumeDraft() {
  openForm({mode:'add', resume:true, prefill:{lat:recover.value.lat, lng:recover.value.lng}});
  recover.value = null;
}
function openForm(form) {
  if (deleting.value != null && form.footprint?.id===deleting.value) return toast('正在删除这条足迹');
  if (form.footprint?.id === pendingDelete.value?.id && pendingDelete.value) undoDelete();
  mapClickSeq += 1; // 作废还在等逆地理编码结果的旧选点
  formSeq.value += 1;
  formError.value = '';
  ui.form = form;
}

function onTempConfirm() {
  if (!requireAuth()) return;
  const tp = tempPin.value;
  if (!tp || tp.loading) return;
  if (tp.source === 'map') addMode.value = false;
  openForm({
    mode: 'add',
    prefill: {
      lat: tp.lat, lng: tp.lng, title: tp.name || '', address: tp.address || '',
      city: tp.city || '', province: tp.province || '', category: tp.category || '城市',
    },
  });
}

async function onMapClick({ lat, lng, zoom }) {
  if (!requireAuth()) {
    addMode.value = false;
    return;
  }
  const clickZoom = Number.isFinite(Number(zoom)) ? Number(zoom) : 5;
  addMode.value = true; // 保持标点模式：弹出尺度选项后，放大时仍可直接点击更精确的位置
  selectedId.value = null;
  menuOpen.value = false;
  const seq = ++mapClickSeq;
  if (isDemo.value || !config.value.hasAmap) {
    tempPin.value = mapDraftFromReverse({ lat, lng, zoom: clickZoom, result: null });
    return;
  }
  tempPin.value = { lng, lat, source: 'map', loading: true, scope: mapScaleForZoom(clickZoom), canRefine: false };
  try {
    const { result } = await api.reverse(lng, lat);
    if (seq !== mapClickSeq || !user.value) return; // 期间又点了别处、搜索或已登出
    tempPin.value = mapDraftFromReverse({ lat, lng, zoom: clickZoom, result: result || null });
  } catch {
    if (seq !== mapClickSeq || !user.value) return; // 逆地理编码失败不阻塞添加
    tempPin.value = mapDraftFromReverse({ lat, lng, zoom: clickZoom, result: null });
  }
}

function toggleAddMode() {
  if (addMode.value) {
    exitAddMode();
    return;
  }
  if (!requireAuth()) return;
  mapClickSeq += 1;
  addMode.value = true;
  selectedId.value = null;
  tempPin.value = null;
  ui.form = null;
  menuOpen.value = false;
  toast('点击地图上的任意位置，标记你去过的地方');
}

/* ----------------------------- footprint CRUD ----------------------------- */

function openEdit() {
  const fp = selected.value;
  if (!fp) return;
  openForm({ mode: 'edit', footprint: fp });
}

function closeForm() {
  if (formBusy.value) return;
  if (ui.form?.mode==='add') recover.value=readDraft(draftKey.value)?.values || null;
  ui.form = null;
  formError.value = '';
}

function saveFootprint(payload) {
  if (isDemo.value) {
    const existing = footprints.value.find((fp) => fp.id === payload.id);
    return { footprint: saveDemoFootprint(payload, existing) };
  }
  const fd = new FormData();
  Object.entries(payload.fields).forEach(([k, v]) => {
    fd.append(k, v == null ? '' : String(v));
  });
  payload.newFiles.forEach((n) => fd.append('photos', n.file, n.file.name));
  // 缩略图必须与原图按下标一一对应，全部生成成功时才一起提交（否则服务端回退原图）
  if (payload.newFiles.length && payload.newFiles.every((n) => n.thumb)) {
    payload.newFiles.forEach((n, i) => fd.append('thumbs', n.thumb, `thumb-${i}.jpg`));
  }

  if (payload.mode === 'edit') {
    fd.append('removePhotoIds', JSON.stringify(payload.removePhotoIds || []));
    return api.updateFootprint(payload.id, fd);
  }
  return api.createFootprint(fd);
}

async function submitForm(payload) {
  formBusy.value = true;
  formError.value = '';
  const epoch = sessionEpoch;
  try {
    const { footprint, storage: st } = await saveFootprint(payload);
    if (epoch !== sessionEpoch) return;
    if (payload.mode === 'edit' && payload.removePhotoIds.length) {
      const old = ui.form?.footprint;
      invalidatePhotos(old?.photos.filter(p => payload.removePhotoIds.includes(p.id)));
    }
    removeDraft(draftKey.value);
    if (payload.mode==='add') recover.value=null;
    upsertFootprint(footprint);
    if (st) storage.value = st;
    if (payload.mode === 'edit') {
      selectedId.value = footprint.id;
      ui.form = null;
      toast('足迹已更新', 'success');
    } else {
      if (hasFilter.value) clearFilters();
      // 点亮后保持当前缩放：定位并展示预览弹窗，点「查看详情」再放大到街道级
      selectedId.value = null;
      ui.form = null;
      toast('新的足迹已点亮 ✨', 'success');
      tempPin.value = {
        lng: footprint.lng,
        lat: footprint.lat,
        name: footprint.title || '新的足迹',
        address: footprint.address || '',
        city: footprint.city || '',
        province: footprint.province || '',
        category: footprint.category || '城市',
        visitDate: footprint.visitDate || '',
        footprintId: footprint.id,
      };
      flyTarget.value = { lng: footprint.lng, lat: footprint.lat, keepZoom: true, padLeft: 0, padRight: 0, padBottom: 0, ts: Date.now() };
    }
  } catch (e) {
    if (epoch !== sessionEpoch) return;
    if (e.status === 401) {
      expireSession();
      ui.form = null;
      openAuth('login');
    } else {
      if (e.latest && e.latest.id === payload.id && ui.form?.footprint?.id === payload.id) {
        upsertFootprint(e.latest);
        ui.form.footprint = e.latest;
        formError.value = '';
      } else formError.value = e.message || '保存失败，请稍后再试';
      if (e.status === 413) loadStorage(); // 空间不足：刷新一下容量显示
    }
  } finally {
    formBusy.value = false;
  }
}

const pendingDelete = shallowRef(null);
const deleting = ref(null);
let deleteTimer;
function undoDelete() {
  clearTimeout(deleteTimer);
  pendingDelete.value = null;
}
function deleteSelected() {
  if (!selected.value) return;
  if (pendingDelete.value || deleting.value != null) return toast('请先撤销或等待上一条删除完成');
  pendingDelete.value = selected.value;
  selectedId.value = null;
  deleteTimer = setTimeout(commitDelete, 5000);
}
async function commitDelete() {
  const fp = pendingDelete.value;
  undoDelete();
  if (!fp) return;
  deleting.value = fp.id;
  const epoch = sessionEpoch;
  try {
    if (isDemo.value) releaseDemoPhotos(fp.photos);
    else {
      const res = await api.deleteFootprint(fp.id, fp.revision);
      if (epoch !== sessionEpoch) return;
      invalidatePhotos(fp.photos);
      if (res.storage) storage.value = res.storage;
    }
    footprints.value = footprints.value.filter((f) => f.id !== fp.id);
    removeDraft(draftScope.value + '/' + fp.id);
    if (selectedId.value === fp.id) selectedId.value = null;
    if (ui.form?.footprint?.id === fp.id) ui.form = null;
    toast('已删除这条足迹');
  } catch (e) {
    if (epoch !== sessionEpoch) return;
    if (e.status === 401) return expireSession();
    if (e.status === 409) await loadFootprints();
    toast(e.message || '删除失败', 'error');
  } finally { deleting.value = null; }
}

function openLightbox(index) {
  const fp = selected.value;
  if (!fp || !fp.photos.length) return;
  ui.lightbox = { photos: [...fp.photos], index, title: fp.title };
}

/* ------------------------------ misc UI ------------------------------ */

function setFilter(key, value) {
  filters[key] = value;
}

function clearFilters() {
  filters.year = 'all';
  filters.category = 'all';
}

function toggleTimeline() {
  if (!user.value) return;
  menuOpen.value = false;
  ui.timeline = !ui.timeline;
}

function openStats() {
  if (!user.value) return;
  menuOpen.value = false;
  ui.stats = true;
}

/* --------------------------- 相册落痕（EXIF） --------------------------- */

function openAlbumImport() {
  if (!requireAuth()) return;
  menuOpen.value = false;
  addMode.value = false;
  tempPin.value = null;
  selectedId.value = null;
  ui.timeline = false;
  ui.stats = false;
  albumBusy.value = false;
  ui.album = true;
}

function closeAlbumImport({ saved = 0 } = {}) {
  if (albumBusy.value) return;
  ui.album = false;
  if (saved > 0) toast(`已从相册生成 ${saved} 个足迹`, 'success');
}

// 整批只更新一次足迹列表、地图、统计和容量。保留每条记录的日期排序。
async function saveAlbumCluster(batch) {
  const epoch=sessionEpoch;
  let saved;
  if (isDemo.value) {
    saved=batch.map(p=>saveDemoFootprint(p));
  } else {
    const fd=new FormData();
    fd.append('batch',JSON.stringify(batch.map(p=>({fields:p.fields,count:p.newFiles.length}))));
    const files=batch.flatMap(p=>p.newFiles);
    for (const file of files) fd.append('photos',file.file,file.file.name);
    if (files.every(f=>f.thumb)) files.forEach((f,i)=>fd.append('thumbs',f.thumb,'thumb-'+i+'.jpg'));
    const result=await api.createFootprint(fd);
    if (epoch!==sessionEpoch) throw new Error('登录状态已变化');
    saved=result.footprints;
    if (!saved || saved.length!==batch.length) throw new Error('请刷新核对本次导入结果');
    if (result.storage) storage.value=result.storage;
  }
  footprints.value=footprints.value.concat(saved).sort(newestFirst);
  return saved;
}

function onAlbumDone({ footprints: saved = [], count = 0, photoCount = 0, skippedPhotos = 0 } = {}) {
  albumBusy.value = false;
  ui.album = false;
  const total = count || saved.length;
  if (!total) return;
  if (hasFilter.value) clearFilters();
  const parts = [`已从相册生成 ${total} 个足迹`];
  if (photoCount) parts.push(`归档 ${photoCount} 张照片`);
  if (skippedPhotos > 0) parts.push(`${skippedPhotos} 张未导入`);
  toast(parts.join('，'), 'success');

  // 定位到最新生成的一个足迹并打开详情，其余足迹已同步点亮在地图上
  const latest = [...saved].sort((a, b) =>
    String(b.visitDate || '').localeCompare(String(a.visitDate || '')) || (Number(b.id) || 0) - (Number(a.id) || 0))[0];
  if (latest) {
    selectedId.value = latest.id;
    flyTarget.value = { lng: latest.lng, lat: latest.lat, zoom: null, ...flyPads(), ts: Date.now() };
  }
}

function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark';
  menuOpen.value = false;
}

function toggleMapStyle() {
  mapStyle.value = mapStyle.value === 'satellite' ? 'vector' : 'satellite';
}

function onEffectError(effect) {
  if (effect === 'fog') showFog.value = false;
  else showRoute.value = false;
  toast('地图效果加载失败，请稍后重试', 'error');
}

function toggleFog() {
  showFog.value = !showFog.value;
}

function onLocate() {
  menuOpen.value = false;
  const p = mapRef.value?.locateUser?.();
  if (!p) return;
  p.then(() => toast('已定位到当前位置', 'success')).catch((e) => toast(e.message || '定位失败', 'error'));
}

/* ------------------------------ 连线设置 ------------------------------ */

function openRouteManager() {
  if (!user.value) {
    if (!desktop) toast('登录后可以挑选参与连线的足迹');
    openAuth('login');
    return;
  }
  mapRef.value?.stopRoutePlayback?.();
  routeBusy.value = false;
  menuOpen.value = false;
  ui.timeline = false;
  ui.route = true;
}

function closeRouteManager() {
  if (routeBusy.value) return;
  ui.route = false;
}

function toggleRoutePlayback() {
  if (!showRoute.value) return;
  const next = mapRef.value?.toggleRoutePlayback?.();
  if (typeof next === 'boolean') routePlaying.value = next;
}

async function saveRouteSelection(payload) {
  if (routeBusy.value) return;
  const { changes, count } = payload;
  const epoch = sessionEpoch;
  routeBusy.value = true;
  try {
    const result = isDemo.value || !changes.length ? {} : await api.saveRoute(changes);
    if (epoch !== sessionEpoch) return;
    footprints.value = applyRouteChanges(footprints.value, changes, result.updatedAt);
    ui.route = false;
    const n = count;
    toast(n < 2 ? '已保存连线设置，至少选择 2 站才会显示连线' : `已保存旅行连线（${n} 站）`, 'success');
  } catch (err) {
    if (epoch !== sessionEpoch) return;
    if (err.status === 401) return expireSession();
    toast(err.message || '保存连线失败，请稍后再试', 'error');
  } finally {
    routeBusy.value = false;
  }
}

async function toggleSelectedRoute() {
  const fp = selected.value;
  if (!fp || routeItemBusy.value != null) return;
  const next = fp.inRoute === false;
  const epoch = sessionEpoch;
  routeItemBusy.value = fp.id;
  try {
    const res = isDemo.value ? { footprint: { ...fp, inRoute: next } } : await api.setFootprintRoute(fp.id, next, fp.revision);
    if (epoch !== sessionEpoch) return;
    upsertFootprint(res.footprint);
    toast(next ? '已加入旅行连线' : '已移出旅行连线', 'success');
  } catch (err) {
    if (epoch !== sessionEpoch) return;
    if (err.status === 401) return expireSession();
    toast(err.message || '操作失败，请稍后再试', 'error');
  } finally {
    routeItemBusy.value = null;
  }
}

/* -------------------- 本地版：设置（高德 Key + 版本更新） -------------------- */

const settingsBusy = ref(false);

function openSettings(focus = 'top') {
  menuOpen.value = false;
  settingsBusy.value = false;
  ui.keyNotice = false;
  ui.settingsFocus = focus;
  ui.settings = true;
}

function closeSettings() {
  if (settingsBusy.value) return;
  ui.settings = false;
}

function onKeyUpdated(res) {
  config.value = { ...config.value, ...res };
  settingsBusy.value = false;
  ui.settings = false;
  toast(res.hasCustomKey ? '已保存并启用自己的高德 Key' : '已改回内置默认高德 Key', 'success');
}

function onKey(e) {
  if (e.key !== 'Escape') return;
  if (closePrompt.value) { answerClose('cancel'); return; }
  if (ui.album) return; // 相册落痕弹窗在捕获阶段自行处理 Esc，避免保存中误关
  if (ui.lightbox) { ui.lightbox = null; return; }
  if (ui.route) { if (!routeBusy.value) ui.route = false; return; }
  if (ui.security) { if (!securityBusy.value) ui.security = false; return; }
  if (ui.settings) { if (!settingsBusy.value) ui.settings = false; return; }
  if (ui.keyNotice) { ui.keyNotice = false; return; }
  if (ui.form) { editor.value?.requestClose(); return; }
  if (ui.stats) { ui.stats = false; return; }
  if (ui.auth) { closeAuth(); return; }
  if (menuOpen.value) { menuOpen.value = false; return; }
  if (addMode.value) { exitAddMode(); return; }
  if (tempPin.value) { tempPin.value = null; return; }
  if (selectedId.value != null) selectedId.value = null;
}

/* ------------------------------ watchers ------------------------------ */

watch(theme, (t) => {
  document.documentElement.classList.toggle('dark', t === 'dark');
  localStorage.setItem('shj-theme', t);
}, { immediate: true });

watch(mapStyle, (v) => localStorage.setItem('shj-map-style', v));
watch(showFog, (v) => localStorage.setItem('shj-fog', v ? '1' : '0'));
watch(showRoute, (v) => localStorage.setItem('shj-route', v ? '1' : '0'));

/* ------------------------------ lifecycle ------------------------------ */

// 从浏览器前进/后退缓存恢复时，其他标签页可能已经换号。
function restorePage(event) {
  if (event.persisted && user.value && !isDemo.value && !desktop) {
    expireSession();
    reload();
  }
}

async function loadConfig() {
  configFailed.value = false;
  try {
    const cfg = await api.config();
    if (desktop && !cfg.localBooks?.current) throw new Error('本地册信息缺失');
    config.value = { ...config.value, ...cfg };
    return cfg;
  } catch {
    configFailed.value = true;
    return null;
  }
}

// 网页的身份确认与公共配置互不阻塞。本地版先确定册号，后续请求都携带该册号。
async function startSession() {
  const epoch = sessionEpoch;
  booting.value = true;
  sessionFailed.value = false;
  try {
    if (desktop) {
      const cfg = await loadConfig();
      if (!cfg) throw new Error('本地册信息不可用');
      user.value = cfg.localBooks.current;
      api.useBook(user.value.id);
    } else if (!pendingLogout.value) {
      const me = await api.me();
      if (epoch !== sessionEpoch || pendingLogout.value) return;
      if (!Object.hasOwn(me, 'user')) throw new Error('身份响应不完整');
      user.value = me.user;
    }
    if (user.value) {
      void loadFootprints();
      void loadStorage();
    }
  } catch {
    sessionFailed.value = epoch === sessionEpoch;
  } finally {
    booting.value = false;
  }
}

onMounted(async () => {
  window.addEventListener('pageshow', restorePage);
  window.addEventListener('beforeunload',protectWrites);
  if (!desktop) {
    window.addEventListener('online', retryLogout);
    window.addEventListener('storage', syncLogout);
    if (pendingLogout.value) void retryLogout();
  }
  window.addEventListener('keydown', onKey);
  initUpdates();
  initClosePrompt();
  if (!desktop) void loadConfig();
  await startSession();
  // 本地版未填写自己的高德 Key：只在第一次启动时提醒一次（之后记在 preferences.json）
  if (config.value.keySettingsEnabled && config.value.usingDefaultKey) {
    const prefs = window.manjiDesktop?.prefs;
    let shown = false;
    try {
      shown = (await prefs?.getKeyNoticeShown?.()) === true;
    } catch { /* 读不到偏好时按未提醒处理 */ }
    if (!shown) {
      ui.keyNotice = true;
      try { await prefs?.markKeyNoticeShown?.(); } catch { /* ignore */ }
    }
  }
});

onBeforeUnmount(() => {
  undoDelete();
  window.removeEventListener('pageshow', restorePage);
  window.removeEventListener('beforeunload',protectWrites);
  window.removeEventListener('online', retryLogout);
  window.removeEventListener('storage', syncLogout);
  window.removeEventListener('keydown', onKey);
  if (idleTask != null) window.cancelIdleCallback(idleTask);
  sessionChannel?.close();
  setPhotoOwner(null);
});
</script>

<template>
  <div class="app-shell">
    <MapView
      ref="mapRef"
      :footprints="filteredFootprints"
      :selected-id="selectedId"
      :map-style="mapStyle"
      :theme="theme"
      :fog="showFog"
      :show-route="showRoute"
      :add-mode="addMode"
      :temp-pin="tempPin"
      :fly-target="flyTarget"
      @map-ready="warmNextView"
      @map-mounted="mountedMap=true;restoreBookView()"
      @view-change="persistView"
      @select="selectFromMap"
      @map-click="onMapClick"
      @temp-confirm="onTempConfirm"
      @temp-detail="onTempDetail"
      @temp-refine="onTempRefine"
      @temp-close="onTempClose"
      @route-play-change="routePlaying = $event"
      @effect-error="onEffectError"
    />

    <div v-if="pendingLogout" class="logout-status glass" role="status">
      <span>{{ endingSession ? '正在退出登录…' : '退出尚未完成，联网后将自动重试' }}</span>
      <button v-if="!endingSession" type="button" class="btn ghost" @click="retryLogout">重试退出</button>
    </div>

    <!-- 品牌 -->
    <header class="brand glass">
      <div class="brand-seal serif" aria-hidden="true"><span>漫</span><span>迹</span></div>
      <div class="brand-text">
        <h1 class="serif">漫迹</h1>
        <p>把走过的路，留在地图上</p>
      </div>
    </header>

    <!-- 搜索 -->
    <SearchBar class="top-search" :provider="config.searchProvider" @select="onSearchSelect" />

    <!-- 右上操作 -->
    <nav class="top-actions glass">
      <button type="button" class="nav-btn" :class="{ active: ui.timeline }" :disabled="!bookReady" title="足迹册" @click="toggleTimeline">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10" /></svg>
        <span>足迹册</span>
        <em v-if="user && footprints.length" class="nav-badge">{{ footprints.length }}</em>
      </button>
      <button type="button" class="nav-btn" :disabled="!bookReady" title="旅行统计" @click="openStats">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>
        <span>统计</span>
      </button>
      <button type="button" class="nav-btn album-entry" :disabled="!bookReady" title="相册落痕：从照片的拍摄地点自动生成足迹" @click="openAlbumImport">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.4" y="5" width="17.2" height="14" rx="3" /><circle cx="8.7" cy="9.7" r="1.35" /><path d="m4.2 16.2 4.5-4 3.2 2.7 2.9-2.4 5.2 4.4" /></svg>
        <span>相册</span>
      </button>
      <span class="nav-divider"></span>
      <button
        v-if="config.keySettingsEnabled"
        type="button"
        class="nav-icon settings-btn"
        :class="{ 'key-warn': config.usingDefaultKey }"
        :title="config.usingDefaultKey ? '设置（正在使用默认高德 Key）' : '设置'"
        @click="openSettings()"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.58 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.58a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.42 9c.14.6.67 1.03 1.29 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51.97Z" /></svg>
        <i v-if="config.usingDefaultKey" class="key-dot"></i>
      </button>
      <button type="button" class="nav-icon" :title="theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'" @click="toggleTheme">
        <svg v-if="theme === 'dark'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4.2" /><path d="M12 2.5v2.2M12 19.3v2.2M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6" /></svg>
        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5Z" /></svg>
      </button>

      <template v-if="user">
        <button v-if="desktop" class="nav-icon local-books" :disabled="!bookReady" type="button" title="本地足迹册与存储空间" aria-label="本地足迹册与存储空间" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 20V5a2 2 0 0 1 2-2h12v14H7a2 2 0 0 0 0 4h12v-4M9 3v14m3-9h4"/></svg>
        </button>
        <button v-else type="button" class="avatar-btn" :class="{ 'demo-avatar': isDemo }" :title="isDemo ? '体验账号 demo' : user.username" @click="menuOpen = !menuOpen">{{ isDemo ? '体验中' : user.username.slice(0, 1).toUpperCase() }}</button>
        <transition name="drop">
          <div v-if="menuOpen" class="user-menu" :class="{ 'books-menu': desktop }">
            <div class="um-name">{{ desktop ? '本地足迹册' : user.username }}</div>
            <BookMenu v-if="desktop" local :state="config.localBooks" :count="footprints.length"
              :photos="bookPhotos" :switching="switchingBook" :manage="manageBook" @switch="switchBook" />
            <div v-else-if="user.email && user.email !== user.username" class="um-email">{{ user.email }}</div>
            <div v-if="isDemo" class="um-sub">体验数据只在当前页面可见，刷新或退出后清空。</div>
            <div v-else-if="!desktop" class="um-sub">已登录 · 足迹云端同步</div>
            <div v-if="storage" class="um-storage">
              <div class="um-storage-row">
                <span>存储空间</span>
                <span class="um-storage-num" :class="{ warn: storage.percent != null && storage.percent >= 85 }">
                  {{ formatBytes(storage.usedBytes) }}<template v-if="!storage.unlimited"> / {{ formatBytes(storage.quotaBytes) }}</template>
                </span>
              </div>
              <div v-if="!storage.unlimited" class="um-bar" role="progressbar" :aria-valuenow="storage.percent" aria-valuemin="0" aria-valuemax="100" aria-label="照片存储空间">
                <i :class="{ warn: storage.percent >= 85, full: storage.percent >= 100 }" :style="{ width: Math.min(100, storage.percent) + '%' }"></i>
              </div>
              <p v-if="!storage.unlimited && storage.percent >= 85" class="um-storage-tip">
                {{ storage.percent >= 100 ? '空间已满，删除旧照片后才能继续上传' : '空间快满了，删除部分旧照片可释放容量' }}
              </p>
            </div>
            <button v-if="!desktop && !isDemo" type="button" class="um-action um-security" @click="openSecurity">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6v5.5c0 4.6 3.1 8.4 7.5 9.5 4.4-1.1 7.5-4.9 7.5-9.5V6L12 3Z" /><path d="m9 12 2.2 2.2L15.2 10" /></svg>
              <span>账号与安全</span>
            </button>
            <button v-if="!desktop" type="button" class="um-logout" @click="logout">{{ isDemo ? '退出体验' : '退出登录' }}</button>
          </div>
        </transition>
        <div v-if="menuOpen" class="menu-backdrop" @click="menuOpen = false"></div>
      </template>
      <button v-else-if="!desktop && !booting && !sessionFailed" type="button" class="btn primary nav-login" @click="openAuth('login')">登录 / 注册</button>
    </nav>

    <!-- 筛选提示 -->
    <transition name="drop">
      <div v-if="user && hasFilter" class="filter-note glass">
        <span>筛选中：{{ filterText }}</span>
        <button type="button" @click="clearFilters">清除筛选</button>
      </div>
    </transition>

    <!-- 地图工具 -->
    <div class="map-tools" role="group" aria-label="地图图层">
      <button type="button" class="tool-btn" :class="{ active: mapStyle === 'satellite' }" :title="mapStyle === 'satellite' ? '切回标准地图' : '切换卫星影像'" @click="toggleMapStyle">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 7 6-3 6 3 6-3v13l-6 3-6-3-6 3Z" /><path d="M9 4v13M15 7v13" /></svg>
        <span>{{ mapStyle === 'satellite' ? '地图' : '卫星' }}</span>
      </button>
      <div class="route-tool">
        <button
          type="button"
          class="tool-btn route-main"
          :class="{ active: showRoute }"
          :aria-pressed="showRoute"
          :title="showRoute ? '隐藏旅行连线' : '显示旅行连线'"
          @click="showRoute = !showRoute"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="18" r="2.2" /><circle cx="19" cy="6" r="2.2" /><path d="M7 16.5c3-1 2.5-5 5-6s3-3.5 5-4.5" stroke-dasharray="2 3.5" /></svg>
          <span>连线</span>
          <em v-if="showRoute && user && routeSelectedCount" class="tool-count" title="当前地图参与连线的足迹数">{{ routeSelectedCount }}</em>
        </button>
        <button
          v-if="showRoute && routeSelectedCount >= 2"
          :disabled="!mapRef?.routeReady"
          type="button"
          class="tool-cfg route-play"
          :class="{ active: routePlaying }"
          :aria-pressed="routePlaying"
          :title="routePlaying ? '停止播放旅程' : '播放旅程：沿连线依次走过每一站'"
          :aria-label="routePlaying ? '停止播放旅程' : '播放旅程'"
          @click="toggleRoutePlayback"
        >
          <svg v-if="!routePlaying" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor" /></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" /></svg>
        </button>
        <button
          type="button"
          v-if="showRoute && user"
          class="tool-cfg"
          title="选择连线足迹与交通方式"
          aria-label="选择连线足迹与交通方式"
          @click="openRouteManager"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
        </button>
      </div>
      <button
        type="button"
        class="tool-btn fog-btn"
        :class="{ active: showFog }"
        :aria-pressed="showFog"
        :title="showFog ? '收起迷雾，查看完整地图' : '开启迷雾探索：走过的足迹会点亮四周'"
        @click="toggleFog"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5h9.2a2.6 2.6 0 1 0-2.4-3.6" /><path d="M3.2 12.5h16.6" /><path d="M6 16.5h9.2a2.6 2.6 0 1 1-2.4 3.6" /></svg>
        <span>迷雾</span>
      </button>
    </div>

    <!-- 迷雾探索图例 -->
    <transition name="drop">
      <div v-if="showFog && !addMode" class="fog-legend glass" role="status">
        <span class="fog-legend-dot" aria-hidden="true"></span>
        <span>已点亮 <b>{{ fogLitCount }}</b> 处足迹</span>
        <i aria-hidden="true">·</i>
        <span class="fog-legend-dim">其余仍在雾中</span>
      </div>
    </transition>

    <!-- 右下角：定位 + 添加 -->
    <div class="fab-wrap">
      <button v-if="bookReady && footprints.length" type="button" class="round-btn overview" title="查看全部足迹" aria-label="查看全部足迹" @click="viewAll">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/><circle cx="12" cy="12" r="2.5"/></svg>
      </button>
      <button type="button" class="round-btn" :disabled="!mapRef" title="定位到我" @click="onLocate">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2.2" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></svg>
      </button>
      <button type="button" class="fab" :disabled="booting || sessionFailed || (!!user && !bookReady)" :class="{ active: addMode }" :title="addMode ? '取消添加 (Esc)' : '添加足迹'" @click="toggleAddMode">
        <svg v-if="!addMode" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
    </div>

    <div v-if="booting || listPhase === 'loading' || switchingBook" class="read-status glass pending" role="status">
      {{ switchingBook ? '正在更新足迹册…' : booting ? '正在打开漫迹…' : '正在读取足迹…' }}
    </div>
    <div v-else-if="sessionFailed || listPhase === 'failed'" class="read-status glass" role="alert">
      {{ sessionFailed ? (desktop ? '未能打开本地足迹册' : '未能确认登录状态') : '足迹读取失败' }}
      <button class="btn ghost" type="button" @click="sessionFailed ? startSession() : loadFootprints()">重新加载</button>
    </div>
    <div v-else-if="!desktop && configFailed" class="read-status glass" role="status">
      部分功能暂不可用 <button class="btn ghost" type="button" @click="loadConfig">重试</button>
    </div>

    <!-- 新手引导 / 空状态 -->
    <div v-if="!booting && !sessionFailed && (!user || bookReady) && !addMode && !selected && !ui.form && !ui.stats && !ui.auth && !ui.security && !ui.route && !ui.album" class="onboarding-wrap">
      <div v-if="!user" class="onboarding glass">
        <div class="ob-kicker serif">TRAVEL ATLAS</div>
        <h2 class="serif">把每一段旅程，钉在地图上</h2>
        <p>搜索地点、点亮足迹、上传照片、写下故事。登录后，你的足迹和照片只属于你自己。</p>
        <div class="ob-actions">
          <button v-if="config.demoEnabled" type="button" class="btn primary" :disabled="authBusy" @click="startDemo">免注册体验</button>
          <button v-if="config.emailEnabled" type="button" class="btn" :class="config.demoEnabled ? 'ghost' : 'primary'" @click="openAuth('register')">注册账号</button>
          <button type="button" class="btn ghost" @click="openAuth('login')">{{ config.demoEnabled ? '登录' : '我有账号，去登录' }}</button>
        </div>
        <p v-if="config.demoEnabled" class="demo-note">体验时可自由编辑，刷新或退出后清空修改。</p>
      </div>
      <div v-else-if="!footprints.length" class="onboarding glass">
        <div class="ob-kicker serif">FIRST STOP</div>
        <h2 class="serif">{{ webBookState ? '这本足迹册还是空的' : '地图上还没有你的足迹' }}</h2>
        <p>点击下方按钮，在地图上选一个去过的地方；也可以用顶部搜索框找到城市或景点，再点「在这里添加足迹」。</p>
        <div class="ob-actions">
          <button type="button" class="btn primary" @click="toggleAddMode">在地图上标记第一站</button>
        </div>
      </div>
    </div>

    <!-- 添加模式提示 -->
    <div v-if="addMode" class="hint-bar">{{ addHint }}</div>

    <!-- 面板与弹窗 -->
    <TimelineDrawer
      :book-name="webBookState?.current.name"
      :book-id="webBookState?.current.id"
      v-if="timelineOpened"
      :open="ui.timeline && !!user"
      :footprints="filteredFootprints"
      :selected-id="selectedId"
      :filters="filters"
      :years="years"
      :total-count="footprints.length"
      @close="ui.timeline = false"
      @select="selectFromTimeline"
      @year="setFilter('year', $event)"
      @category="setFilter('category', $event)"
    >
      <template v-if="webBookState" #books>
        <BookMenu :key="webBookState.current.id" :state="webBookState" :count="footprints.length"
          :photos="bookPhotos" :switching="switchingBook" :manage="manageBook" @switch="switchBook" />
      </template>
    </TimelineDrawer>

    <div v-if="selectedRow?.partial && !selected" class="delete-undo glass" role="status">
      <button v-if="detailFailed" class="link-btn" @click="loadDetail">详情加载失败，点击重试</button>
      <span v-else>正在打开「{{ selectedRow.title }}」…</span>
      <button class="link-btn" @click="selectedId=null">关闭</button>
    </div>
    <FootprintPanel
      v-if="detailOpened"
      :footprint="selected"
      :route-busy="routeItemBusy != null && routeItemBusy === selected?.id"
      @close="selectedId = null"
      @sheet-height="mapRef?.focusVisible(selected,$event)"
      @edit="openEdit"
      @delete="deleteSelected"
      @photo="openLightbox"
      @toggle-route="toggleSelectedRoute"
    />

    <FootprintForm
      v-if="ui.form"
      :demo="isDemo"
      ref="editor"
      :draft-key="draftKey"
      :resume="ui.form.resume"
      :key="formSeq"
      :mode="ui.form.mode"
      :prefill="ui.form.prefill"
      :footprint="ui.form.footprint"
      :saving="formBusy"
      :error="formError"
      @close="closeForm"
      @submit="submitForm"
    />

    <RouteModal
      v-if="ui.route && user"
      :footprints="footprints"
      :busy="routeBusy"
      @close="closeRouteManager"
      @save="saveRouteSelection"
    />

    <StatsModal v-if="ui.stats" :key="atlasBookId" :atlas="atlas" :footprints="footprints" @close="ui.stats = false" />

    <AuthModal
      v-if="!desktop && ui.auth"
      :demo-enabled="config.demoEnabled"
      @demo="startDemo"
      :mode="ui.authMode"
      :email-enabled="config.emailEnabled"
      :busy="authBusy"
      :error="authError"
      @close="closeAuth"
      @switch="switchAuth"
      @submit="submitAuth"
    />

    <AccountSecurityModal
      v-if="!desktop && ui.security && user && !isDemo"
      :user="user"
      :email-enabled="config.emailEnabled"
      @close="closeSecurity"
      @notify="onSecurityNotify"
      @busy="securityBusy = $event"
      @user-updated="onUserUpdated"
    />

    <LightboxView
      v-if="ui.lightbox"
      :photos="ui.lightbox.photos"
      :index="ui.lightbox.index"
      :title="ui.lightbox.title"
      @close="ui.lightbox = null"
    />

    <KeyNoticeModal
      v-if="ui.keyNotice && !ui.settings"
      @close="ui.keyNotice = false"
      @open-settings="openSettings('key')"
    />

    <SettingsModal
      v-if="ui.settings"
      :info="config"
      :update="updateState"
      :update-busy="updateBusy"
      :update-check-disabled="updateCheckDisabled"
      :update-button-text="updateButtonText"
      :update-checked-manually="updateCheckedManually"
      :focus-section="ui.settingsFocus"
      @close="closeSettings"
      @busy="settingsBusy = $event"
      @updated="onKeyUpdated"
      @check-update="checkUpdate"
      @install-update="installUpdate"
    />

    <AlbumImportModal
      v-if="ui.album && user"
      :reverse-enabled="config.hasAmap && !isDemo"
      :existing-stops="footprints"
      :save-cluster="saveAlbumCluster"
      @close="closeAlbumImport"
      @done="onAlbumDone"
      @busy="albumBusy = $event"
    />

    <!-- 桌面版：关闭窗口二次确认 -->
    <div v-if="closePrompt" class="modal-mask close-confirm-mask" @mousedown.self="answerClose('cancel')">
      <div class="modal-card close-confirm-card" role="dialog" aria-modal="true" aria-labelledby="close-confirm-title">
        <header class="modal-head">
          <div>
            <span class="modal-kicker">CLOSE MANJI</span>
            <h2 id="close-confirm-title" class="serif">关闭漫迹</h2>
          </div>
          <button type="button" class="icon-btn" title="取消" @click="answerClose('cancel')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <div class="modal-body">
          <p v-if="savingWork" class="close-desc">正在保存，请稍候。可以先最小化到托盘。</p>
          <p v-else-if="unsavedWork" class="close-desc">足迹尚未保存，直接退出会丢失本次修改。</p>
          <p v-else class="close-desc">要把漫迹最小化到系统托盘继续在后台运行，还是直接退出？</p>
          <p class="close-tip">最小化到托盘后程序仍在后台运行，点击任务栏右下角的漫迹图标即可重新打开；选择直接退出会结束程序。</p>
          <label class="close-remember">
            <input v-model="rememberClose" type="checkbox" />
            <span>记住我的选择，下次不再询问</span>
          </label>
        </div>
        <footer class="modal-foot close-foot">
          <button type="button" class="btn ghost" @click="answerClose('cancel')">取消</button>
          <div class="close-foot-right">
            <button type="button" class="btn ghost close-quit-btn" :disabled="savingWork" @click="answerClose('quit')">直接退出</button>
            <button type="button" class="btn primary close-tray-btn" @click="answerClose('tray')">最小化到托盘</button>
          </div>
        </footer>
      </div>
    </div>

    <!-- 桌面版：更新已下载，提示重启安装 -->
    <transition name="drop">
      <div v-if="updateState?.status === 'downloaded'" class="update-ready glass" role="status">
        <span class="update-ready-dot"></span>
        <div class="update-ready-text">
          <strong>新版本 v{{ updateState.version }} 已就绪</strong>
          <span>重启漫迹即可完成更新，本地数据不受影响</span>
        </div>
        <button type="button" class="btn primary" @click="installUpdate">重启并更新</button>
      </div>
    </transition>

    <div v-if="recover && !ui.form && !pendingDelete" class="delete-undo glass" role="status">
      <button class="link-btn" @click="resumeDraft">继续上次未保存的足迹</button>
      <button class="link-btn" @click="removeDraft(draftScope+'/new'); recover=null">丢弃</button>
    </div>
    <div v-if="pendingDelete" class="delete-undo glass" role="status">
      <span>即将删除「{{ pendingDelete.title }}」</span><button class="link-btn" @click="undoDelete">撤销</button>
    </div>
    <!-- 轻提示 -->
    <div class="toast-stack">
      <transition-group name="toast">
        <div v-for="t in toasts" :key="t.id" class="toast" :class="t.type">{{ t.text }}</div>
      </transition-group>
    </div>
  </div>
</template>

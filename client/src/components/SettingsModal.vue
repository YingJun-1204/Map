<script setup>
import { computed, nextTick, onMounted, ref } from 'vue';
import { api } from '../api.js';

const props = defineProps({
  info: {
    type: Object,
    default: () => ({ hasCustomKey: false, usingDefaultKey: false, maskedKey: '' }),
  },
  update: { type: Object, default: null },
  updateBusy: { type: Boolean, default: false },
  updateCheckDisabled: { type: Boolean, default: false },
  updateButtonText: { type: String, default: '检查更新' },
  updateCheckedManually: { type: Boolean, default: false },
  focusSection: { type: String, default: 'top' }, // 'key' 时打开后滚动到高德 Key 区域
});
const emit = defineEmits(['close', 'updated', 'busy', 'check-update', 'install-update']);

const desktop = window.manjiDesktop?.isDesktop === true;
const cache = ref(null);
const cacheBusy = ref(false);
const confirmClear = ref(false);
const cacheMessage = ref('');
const formatBytes = bytes => bytes > 0 && bytes < 1048576
  ? Math.ceil(bytes / 1024) + ' KB'
  : (bytes / 1048576).toFixed(bytes % 1048576 ? 1 : 0) + ' MB';

async function loadCache(clear = false) {
  cacheBusy.value = true;
  try {
    cache.value = clear ? await api.clearTileCache() : await api.tileCache();
    cacheMessage.value = clear ? '离线地图缓存已清空，足迹和照片不受影响。' : '';
  } catch (err) {
    cacheMessage.value = err.message || '无法访问离线地图缓存';
  } finally {
    cacheBusy.value = confirmClear.value = false;
  }
}
function clearTiles() {
  if (confirmClear.value) void loadCache(true);
  else confirmClear.value = true;
}

const CONSOLE_URL = 'https://console.amap.com/dev/key/app';
const KEY_RE = /^[A-Za-z0-9]{16,64}$/;

const key = ref('');
const busy = ref(false);
const error = ref('');
const reading = ref(false);
const keySectionEl = ref(null);
const canReadClipboard = typeof window !== 'undefined' && Boolean(window.manjiDesktop?.readClipboardText);

/* ----------------------------- 版本与更新 ----------------------------- */

const version = computed(() => props.update?.currentVersion || '');
const updateStatus = computed(() => props.update?.status || 'idle');
const updateEnabled = computed(() => props.update?.enabled === true);

const updateBadge = computed(() => {
  switch (updateStatus.value) {
    case 'checking': return '检查中';
    case 'downloading': return '下载中';
    case 'downloaded': return '待重启';
    case 'not-available': return '已是最新';
    case 'error': return '检查失败';
    default: return '';
  }
});

const updateNote = computed(() => {
  const u = props.update;
  if (!u) return '正在读取版本信息…';
  if (u.enabled === false) return '当前环境未启用自动更新（开发/调试模式）。';
  switch (u.status) {
    case 'checking': return '正在检查更新…';
    case 'downloading': return `正在后台下载新版本 v${u.version || ''}… ${u.percent || 0}%`;
    case 'downloaded': return `新版本 v${u.version || ''} 已就绪，重启即可完成更新，本地数据不受影响。`;
    case 'not-available': return '当前已是最新版本。';
    case 'error': return '检查更新失败，请稍后再试。';
    default: return '新版本发布后会自动在后台下载，也可以手动检查更新。';
  }
});

const checkDisabled = computed(() => props.updateCheckDisabled || !updateEnabled.value);
const progressPercent = computed(() => Math.min(100, Math.max(0, Number(props.update?.percent) || 0)));

/* ----------------------------- 高德地图 Key ----------------------------- */

const statusTitle = computed(() => {
  if (props.info.hasCustomKey) return '已启用你自己的 Key';
  if (props.info.usingDefaultKey) return '正在使用内置默认 Key';
  return '未配置高德 Key';
});

function openConsole() {
  // Electron 中会被主进程拦截并交给系统浏览器打开（支持支付宝扫码或手机号登录）
  if (window.manjiDesktop?.console) return window.manjiDesktop.console();
  window.open(CONSOLE_URL, '_blank', 'noopener');
}

async function submit(value = key.value) {
  if (busy.value) return;
  const k = String(value ?? '').trim();
  if (k && !KEY_RE.test(k)) {
    error.value = '高德 Key 格式不正确，请确认完整复制（通常为 32 位字母数字，不含空格）';
    return;
  }
  busy.value = true;
  error.value = '';
  emit('busy', true);
  try {
    // 服务端会先用该 Key 实际调用一次高德接口，验证通过才保存
    const res = await api.saveAmapKey(k);
    emit('updated', res);
  } catch (e) {
    error.value = e.message || '保存失败，请稍后再试';
  } finally {
    busy.value = false;
    emit('busy', false);
  }
}

// 从剪贴板读取刚复制的 Key，格式正确就直接验证并保存
function applyCandidate(raw) {
  const k = String(raw ?? '').replace(/\s+/g, '');
  if (!k) {
    error.value = '剪贴板里没有内容，请先在高德控制台复制 Key';
    return;
  }
  key.value = k;
  if (!KEY_RE.test(k)) {
    error.value = '剪贴板内容不像高德 Key（应为 16–64 位字母数字），已填入输入框，请检查';
    return;
  }
  submit(k);
}

async function readClipboard() {
  if (!canReadClipboard || reading.value || busy.value) return;
  reading.value = true;
  try {
    applyCandidate(await window.manjiDesktop.readClipboardText());
  } catch {
    error.value = '读取剪贴板失败，请直接在输入框中按 Ctrl+V 粘贴';
  } finally {
    reading.value = false;
  }
}

function onPaste(e) {
  if (busy.value) return;
  const text = e.clipboardData?.getData('text');
  if (!text) return;
  const k = text.replace(/\s+/g, '');
  // 粘贴内容像一个完整 Key 时，自动验证并保存，省去再点一次「保存」
  if (KEY_RE.test(k)) {
    e.preventDefault();
    key.value = k;
    submit(k);
  }
}

function requestClose() {
  if (busy.value) return;
  emit('close');
}

onMounted(() => {
  if (desktop) void loadCache();
  if (props.focusSection === 'key') {
    nextTick(() => {
      keySectionEl.value?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }
});
</script>

<template>
  <div class="modal-mask" @mousedown.self="requestClose">
    <div class="modal-card settings-card key-settings-card" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <header class="modal-head">
        <div>
          <span class="modal-kicker">SETTINGS</span>
          <h2 id="settings-title" class="serif">设置</h2>
        </div>
        <button type="button" class="icon-btn" title="关闭" :disabled="busy" @click="requestClose">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>

      <div class="modal-body settings-body">
        <!-- 版本与更新 -->
        <section class="settings-section" aria-labelledby="settings-update-title">
          <div class="settings-section-head">
            <h3 id="settings-update-title">版本与更新</h3>
            <span>漫迹桌面版</span>
          </div>
          <div class="su-card">
            <div class="su-main">
              <div class="su-ver-row">
                <span class="su-label">当前版本</span>
                <strong class="su-version">v{{ version || '—' }}</strong>
                <span v-if="updateBadge" class="su-badge" :class="`is-${updateStatus}`">{{ updateBadge }}</span>
              </div>
              <p class="su-note" :class="`is-${updateStatus}`">{{ updateNote }}</p>
              <div v-if="updateStatus === 'downloading'" class="su-progress" role="progressbar" :aria-valuenow="progressPercent" aria-valuemin="0" aria-valuemax="100" aria-label="更新下载进度">
                <i :style="{ width: progressPercent + '%' }"></i>
              </div>
            </div>
            <div class="su-actions">
              <button
                v-if="updateStatus === 'downloaded'"
                type="button"
                class="btn primary su-install"
                @click="emit('install-update')"
              >重启并更新</button>
              <button
                v-else
                type="button"
                class="btn ghost su-check"
                :disabled="checkDisabled"
                :title="update && update.enabled === false ? '当前环境未启用自动更新' : ''"
                @click="emit('check-update')"
              >{{ updateButtonText }}</button>
            </div>
          </div>
        </section>

        <div class="settings-divider" aria-hidden="true"></div>

        <section v-if="desktop" class="settings-section" aria-labelledby="offline-title">
          <div class="settings-section-head">
            <h3 id="offline-title">离线地图缓存</h3>
            <span v-if="cache">{{ formatBytes(cache.bytes) }} / {{ formatBytes(cache.limit) }}</span>
          </div>
          <div class="su-card">
            <div class="su-main">
              <strong>{{ cache ? '已缓存 ' + cache.count + ' 张地图瓦片' : '地图缓存' }}</strong>
              <p class="su-note" role="status">{{ cacheMessage || '自动保存浏览过的标准地图和卫星图。离线可查看已缓存的区域和缩放级别，空间满时优先淘汰最久未使用的瓦片。' }}</p>
            </div>
            <div class="su-actions">
              <button v-if="confirmClear" class="btn ghost" type="button" @click="confirmClear = false">取消</button>
              <button type="button" class="btn ghost cache-clear" :disabled="cacheBusy || !cache?.count"
                @click="clearTiles">{{ confirmClear ? '确认清空' : '清空缓存' }}</button>
            </div>
          </div>
          <p v-if="confirmClear" class="su-note">清空后需联网重新浏览地图。足迹、照片和连线将保留。</p>
        </section>
        <div v-if="desktop" class="settings-divider" aria-hidden="true"></div>

        <!-- 高德地图 Key -->
        <section ref="keySectionEl" class="settings-section" aria-labelledby="settings-key-title">
          <div class="settings-section-head">
            <h3 id="settings-key-title">高德地图 Key</h3>
            <span>地点搜索服务</span>
          </div>

          <div class="key-status" :class="{ warn: info.usingDefaultKey }">
            <span class="key-status-dot"></span>
            <div>
              <strong>{{ statusTitle }}</strong>
              <p v-if="info.hasCustomKey">当前：{{ info.maskedKey }}（只保存在本机的 settings.json 中）</p>
              <p v-else-if="info.usingDefaultKey">额度有限，使用人数多时搜索可能失败，建议填写自己的 Key。</p>
              <p v-else>未配置 Key 时地点搜索会回退到 OpenStreetMap（Photon），中文结果可能不准确。</p>
            </div>
          </div>

          <!-- 智能引导：一键打开官方控制台（支持扫码/手机号登录），复制后自动识别 -->
          <section class="key-wizard" aria-label="免费申请引导">
            <div class="key-wizard-head">
              <strong>免费申请自己的 Key（约 2 分钟）</strong>
              <button type="button" class="btn primary key-wizard-open" :disabled="busy" @click="openConsole">
                打开高德控制台
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 5h5v5M19 5l-8 8M11 6H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-5" /></svg>
              </button>
            </div>
            <ol class="key-wizard-steps">
              <li>在弹出的官方页面用<b>支付宝扫码</b>或<b>手机号</b>登录（首次使用需完成个人开发者认证）。</li>
              <li>进入「应用管理」→ 创建应用（名称随意）→ 添加 Key，<b>服务平台选「Web服务」</b>。</li>
              <li>复制生成的 32 位 Key，回到这里直接<b>粘贴</b>，会自动验证并启用。</li>
            </ol>
          </section>

          <div class="field settings-key-field">
            <label class="field-label" for="amap-key-input">自己的高德「Web 服务」Key <em>选填</em></label>
            <div class="key-input-row">
              <input
                id="amap-key-input"
                v-model="key"
                type="text"
                maxlength="64"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                placeholder="粘贴自己的高德 Web 服务 Key（粘贴后自动验证）"
                :disabled="busy"
                @paste="onPaste"
                @keyup.enter="submit()"
              />
              <button
                v-if="canReadClipboard"
                type="button"
                class="btn ghost key-paste-btn"
                :disabled="busy || reading"
                @click="readClipboard"
              >{{ reading ? '读取中…' : '读取剪贴板' }}</button>
            </div>
          </div>

          <p class="key-hint">
            自动登录/注册高德账号需要高德开放平台提供相应接口，目前平台没有开放，且创建 Key 必须由你本人完成实名认证，因此这里采用「官方页面登录 + 一键识别」的方式。
            Key 只保存在这台电脑上，不会上传到任何服务器；留空保存则恢复使用默认 Key。
          </p>

          <p v-if="error" class="form-error">{{ error }}</p>
        </section>
      </div>

      <footer class="modal-foot key-foot">
        <button v-if="info.hasCustomKey" type="button" class="btn ghost key-clear" :disabled="busy" @click="submit('')">清除，改用默认</button>
        <div class="key-foot-right">
          <button type="button" class="btn ghost" :disabled="busy" @click="requestClose">关闭</button>
          <button type="button" class="btn primary" :disabled="busy" @click="submit()">{{ busy ? '验证中…' : '保存并启用' }}</button>
        </div>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.settings-card { max-width: 560px; }
.settings-body { gap: 0; }

.settings-section { display: flex; flex-direction: column; gap: 11px; }
.settings-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.settings-section-head h3 {
  margin: 0;
  font-family: "Noto Serif SC", "Songti SC", STSong, SimSun, serif;
  font-size: 16px;
  font-weight: 700;
  color: var(--ink);
}
.settings-section-head span { font-size: 11.5px; color: var(--ink-soft); }
.settings-divider { height: 1px; background: var(--line); margin: 16px 0; }

/* 版本与更新卡片 */
.su-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--surface-2);
  padding: 13px 14px;
}
.su-main { min-width: 0; flex: 1; }
.su-ver-row { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.su-label { font-size: 12px; color: var(--ink-soft); }
.su-version { font-size: 20px; line-height: 1; font-weight: 700; color: var(--ink); letter-spacing: 0.01em; }
.su-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent-strong);
}
.su-badge.is-downloaded { background: rgba(47, 122, 94, 0.14); color: #2f7a5e; }
html.dark .su-badge.is-downloaded { color: #7cc4a5; }
.su-badge.is-not-available { background: rgba(47, 127, 120, 0.13); color: #2f7f78; }
html.dark .su-badge.is-not-available { color: #7cc4bc; }
.su-badge.is-error { background: rgba(192, 71, 59, 0.12); color: var(--danger); }
.su-note { margin: 7px 0 0; font-size: 12px; line-height: 1.55; color: var(--ink-soft); }
.su-note.is-not-available { color: #2f7a5e; }
html.dark .su-note.is-not-available { color: #7cc4a5; }
.su-note.is-error { color: var(--danger); }
.su-actions { flex-shrink: 0; }
.su-actions .btn { min-width: 0; padding: 8px 13px; font-size: 13px; white-space: nowrap; }
.su-progress {
  height: 5px;
  margin-top: 9px;
  border-radius: 99px;
  background: var(--line);
  overflow: hidden;
}
.su-progress i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width 0.25s ease;
}

/* 高德 Key 区域 */
.key-wizard {
  border: 1px solid rgba(217, 112, 63, 0.26);
  background: rgba(217, 112, 63, 0.07);
  border-radius: 12px;
  padding: 13px 15px;
}
.key-wizard-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}
.key-wizard-head strong { font-size: 14px; color: var(--ink); }
.key-wizard-open {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  font-size: 13px;
  white-space: nowrap;
}
.key-wizard-steps {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.75;
  color: var(--ink-2);
}
.key-wizard-steps b { color: var(--ink); }
.settings-key-field { gap: 6px; }
.key-input-row { display: flex; gap: 8px; align-items: stretch; }
.key-input-row input { flex: 1; min-width: 0; }
.key-paste-btn { white-space: nowrap; font-size: 13px; padding: 0 12px; }

@media (max-width: 720px) {
  .su-card { flex-direction: column; align-items: stretch; gap: 10px; }
  .su-actions .btn { width: 100%; }
  .key-wizard-head { flex-direction: column; align-items: stretch; }
  .key-wizard-open { justify-content: center; }
  .key-input-row { flex-direction: column; }
  .key-paste-btn { padding: 9px 12px; }
}
</style>

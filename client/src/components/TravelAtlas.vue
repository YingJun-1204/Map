<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import {
  ATLAS_MAP, LEVELS, BADGES, REGION_ORDER, REGION_TOTAL, SAMPLE_STATE, TINY_IDS,
  computeAtlas, atlasFromFootprints, sanitizeState, labelColor, isOuterLabel,
} from '../travelAtlas.js';
import { renderAtlasReport } from '../travelAtlasReport.js';

const props = defineProps({
  store: { type: Object, required: true },
  footprints: { type: Array, default: () => [] },
});

const provinces = ATLAS_MAP.provinces;
const sea = ATLAS_MAP.sea;
const provinceMap = new Map(provinces.map((p) => [p.id, p]));
const leaderProvinces = provinces.filter((p) => p.label.leader);
const tinyHits = TINY_IDS.map((id) => {
  const p = provinceMap.get(id);
  const pt = p.label.leader || [p.label.x, p.label.y];
  return { id, x: pt[0], y: pt[1] };
});
const quickProvinces = TINY_IDS.map((id) => provinceMap.get(id));
const C_RING = 2 * Math.PI * 35;

/* ===================== 状态：按册持久化 + 足迹导入 ===================== */
const marks = ref({});
const preview = ref(null);
const state = computed({
  get: () => preview.value ?? marks.value,
  set: value => { if (preview.value) preview.value = value; else marks.value = value; },
});
const undoMarks = ref(null);
const clearPending = ref(false);
const conflict = ref(false);
const brush = ref(3);
const flashId = ref('');
const syncNote = ref('');
const toastMsg = ref('');
let toastTimer = 0;
let flashTimer = 0;

const loading = ref(true);
const loadError = ref('');
const saveError = ref('');
const saving = ref(false);
let editNumber = 0;

async function persist() {
  clearPending.value = false;
  if (preview.value) return;
  const seq = ++editNumber;
  saving.value = true;
  saveError.value = '';
  try {
    await props.store.save(state.value);
  } catch (e) {
    if (e.status === 409) conflict.value = true;
    if (seq === editNumber) saveError.value = e.message || '保存失败';
  } finally {
    if (seq === editNumber) saving.value = false;
  }
}

const footprintImport = computed(() => atlasFromFootprints(props.footprints));

function showToast(msg) {
  toastMsg.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastMsg.value = ''; }, 1900);
}

// 不读取旧版的全局缓存，无法确定那些标记属于谁、属于哪本册子。
async function loadBook() {
  loading.value = true;
  preview.value = undoMarks.value = null;
  conflict.value = clearPending.value = false;
  loadError.value = saveError.value = '';
  try {
    const stored = await props.store.load();
    const imp = footprintImport.value;
    state.value = stored === null ? { ...imp.state } : sanitizeState(stored);
    syncNote.value = stored !== null ? '仅显示当前足迹册的标记' : imp.provinces.length
      ? '已按本册足迹点亮 ' + imp.provinces.length + ' 个省区，可点击调整'
      : '本册暂无可点亮的省区。可手动标记或加载示例。';
  } catch (err) {
    loadError.value = err.message || '图志载入失败';
  } finally {
    loading.value = false;
  }
}
loadBook();

/* ===================== 统计 ===================== */
const stats = computed(() => computeAtlas(state.value));

const regionRows = computed(() => REGION_ORDER.map((name) => {
  const lit = stats.value.regionLit[name];
  const total = REGION_TOTAL[name];
  return { name, lit, total, full: lit === total, width: `${((lit / total) * 100).toFixed(1)}%` };
}));

const badgeRows = computed(() => BADGES.map((b) => ({ ...b, on: stats.value.unlockedKeys.has(b.key) })));

const nextTip = computed(() => {
  const s = stats.value;
  if (!s.next) return { pre: '版图尽数点亮 —— ', strong: '行者无疆，达成！', post: '' };
  if (!s.lit) return { pre: '在左侧选一个等级，点亮你的第一块版图吧。', strong: '', post: '' };
  return { pre: `再点亮 ${s.nextNeed} 个省区，晋升「`, strong: s.next.name, post: '」' };
});

/* ===================== 笔刷与地图交互 ===================== */
const levelOf = (id) => LEVELS[state.value[id] || 0];
const textColor = (id) => labelColor(id, state.value[id] || 0, provinceMap);

function setBrush(id) {
  brush.value = id;
  hover.value = null;
}

function flashProvince(id) {
  flashId.value = '';
  requestAnimationFrame(() => {
    flashId.value = id;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { if (flashId.value === id) flashId.value = ''; }, 520);
  });
}

function applyBrush(id) {
  if (conflict.value || !provinceMap.has(id)) return;
  const cur = state.value[id] || 0;
  const next = (brush.value !== 0 && cur === brush.value) ? 0 : brush.value;
  const nextState = { ...state.value };
  if (next === 0) delete nextState[id];
  else nextState[id] = next;
  if (!preview.value) undoMarks.value = null;
  state.value = nextState;
  persist();
  flashProvince(id);
}

const svgEl = ref(null);
const hover = ref(null);
let moveRaf = 0;
let pendingMove = null;

function showTipFor(id, x, y) {
  const p = provinceMap.get(id);
  if (!p) return;
  const lv = state.value[id] || 0;
  const meta = lv ? `${p.region}区 · ${LEVELS[lv].name} · ${LEVELS[lv].score} 分` : `${p.region}区 · 尚未点亮`;
  const act = brush.value === 0
    ? '点击擦除'
    : (lv === brush.value ? `点击取消「${LEVELS[brush.value].name}」` : `点击标记为「${LEVELS[brush.value].name}」`);
  const vw = window.innerWidth || 1280;
  const nx = Math.min(Math.max(x, 120), vw - 120);
  const ny = Math.max(y, 78);
  const cur = hover.value;
  // 同一个省区里移动：只更新坐标，不重建提示内容，减少高频 pointermove 的 DOM 补丁
  if (cur && cur.id === id && cur.meta === meta && cur.act === act) {
    cur.x = nx;
    cur.y = ny;
    return;
  }
  hover.value = { id, x: nx, y: ny, title: p.short, meta, act };
}

function hideTip() {
  pendingMove = null;
  if (moveRaf) {
    cancelAnimationFrame(moveRaf);
    moveRaf = 0;
  }
  if (hover.value) hover.value = null;
}

function onMapClick(e) {
  const el = e.target?.closest?.('[data-id]');
  if (!el) return;
  applyBrush(el.dataset.id);
}

// pointermove 按帧合并：高回报率鼠标一帧内多次移动也只更新一次提示位置
function flushMapMove() {
  moveRaf = 0;
  const m = pendingMove;
  pendingMove = null;
  if (!m) return;
  const el = m.target?.closest?.('[data-id]');
  if (el) showTipFor(el.dataset.id, m.clientX, m.clientY);
  else if (hover.value) hover.value = null;
}

function onMapMove(e) {
  if (e.pointerType === 'touch') return;
  pendingMove = { target: e.target, clientX: e.clientX, clientY: e.clientY };
  if (!moveRaf) moveRaf = requestAnimationFrame(flushMapMove);
}

function onMapLeave() {
  hideTip();
}

function onMapDown(e) {
  if (e.pointerType === 'touch') hideTip();
}

function onKey(e) {
  // 海报预览打开时只响应 Esc：截获事件，避免连带关闭下层统计弹窗
  if (reportOpen.value) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeReport();
    }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (e.target && e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (e.key >= '0' && e.key <= '5') setBrush(Number(e.key));
}

/* ===================== 同步、示例与清空 ===================== */
function syncFromFootprints() {
  const imp = footprintImport.value;
  if (!imp.provinces.length) {
    showToast('还没有带省份信息的足迹可以同步');
    return;
  }
  const next = { ...state.value };
  let added = 0;
  for (const [id, lv] of Object.entries(imp.state)) {
    if (!next[id]) {
      next[id] = lv;
      added += 1;
    }
  }
  if (added) {
    undoMarks.value = null;
    state.value = next;
    persist();
  }
  syncNote.value = added
    ? `已从足迹点亮 ${added} 个省区（默认「游玩」，可点击调整）`
    : `足迹中的 ${imp.provinces.length} 个省区都已点亮`;
  showToast(added ? `已点亮 ${added} 个省区` : '足迹省区均已点亮');
}

function togglePreview() {
  clearPending.value = false;
  preview.value = preview.value ? null : { ...SAMPLE_STATE };
}

function clearAll() {
  if (!clearPending.value) { clearPending.value = true; return; }
  undoMarks.value = { ...marks.value };
  marks.value = {};
  syncNote.value = '';
  persist();
}

function undoClear() {
  if (!undoMarks.value) return;
  marks.value = undoMarks.value;
  undoMarks.value = null;
  persist();
}

/* ===================== 行迹海报 ===================== */
const reportOpen = ref(false);
const reportUrl = ref('');
const reportMeta = ref('');
const reportGenerating = ref(false);
let reportBlob = null;

async function generateReport() {
  if (reportGenerating.value) return;
  reportGenerating.value = true;
  try {
    try { await document.fonts?.ready; } catch { /* ignore */ }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const t0 = performance.now();
    const cv = renderAtlasReport(state.value);
    const blob = await new Promise((resolve) => cv.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('empty');
    if (reportUrl.value) URL.revokeObjectURL(reportUrl.value);
    reportBlob = blob;
    reportUrl.value = URL.createObjectURL(blob);
    const ms = Math.round(performance.now() - t0);
    reportMeta.value = `「${stats.value.title.name}」海报已生成 · ${ms} ms · 保存后可分享给朋友`;
    reportOpen.value = true;
  } catch {
    showToast('海报生成失败，请重试');
  } finally {
    reportGenerating.value = false;
  }
}

function closeReport() {
  reportOpen.value = false;
}

function downloadReport() {
  if (!reportBlob) return;
  const a = document.createElement('a');
  a.href = reportUrl.value;
  a.download = `漫迹-行迹图志-${stats.value.title.name}-${stats.value.lit}区.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('海报已保存');
}

// 用 document 捕获阶段监听：真实按键事件从 body 冒泡前就先行处理，保证海报预览的 Esc 不被 App 的全局 Esc 抢走
onMounted(() => document.addEventListener('keydown', onKey, true));
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey, true);
  if (moveRaf) cancelAnimationFrame(moveRaf);
  clearTimeout(toastTimer);
  clearTimeout(flashTimer);
  if (reportUrl.value) URL.revokeObjectURL(reportUrl.value);
});
</script>

<template>
  <div v-if="loading || loadError" class="atlas-loading" role="status">
    {{ loadError || '正在打开本册图志…' }}
    <button v-if="loadError" type="button" class="tz-btn" @click="loadBook">重试</button>
  </div>
  <div v-else class="tz">
    <!-- 左：等级笔刷与快捷操作 -->
    <aside class="tz-panel tz-left">
      <p class="tz-lead">给去过的每个地方盖一个章：<b>路过、出差、游玩、短居、居住</b>各算不同分值。点亮版图，看看你的行迹图志写到了哪里。</p>

      <div class="tz-sec"><span>足迹等级</span><small>选一个再点地图</small></div>
      <div class="tz-brushes">
        <button
          v-for="L in LEVELS"
          :key="L.id"
          type="button"
          class="tz-brush"
          :class="{ on: brush === L.id, ext: L.id === 0 }"
          :data-brush="L.id"
          :title="L.desc"
          @click="setBrush(L.id)"
        >
          <span class="tz-chip" :style="{ background: L.color }"></span>
          <span class="tz-brush-text">
            <b>{{ L.id === 0 ? '擦除' : L.name }}</b>
            <small>{{ L.id === 0 ? '清除标记' : L.score + ' 分' }}</small>
          </span>
        </button>
      </div>
      <p class="tz-hint">点击省份标记；再点同等级取消。按 <kbd>0</kbd>–<kbd>5</kbd> 切换等级。</p>

      <div class="tz-sec"><span>小微区域快捷点</span><small>QUICK</small></div>
      <div class="tz-quick">
        <button
          v-for="p in quickProvinces"
          :key="p.id"
          type="button"
          class="tz-quick-btn"
          :class="{ on: !!state[p.id] }"
          :title="p.short"
          @click="applyBrush(p.id)"
        >
          <i :style="{ background: levelOf(p.id).color }"></i>{{ p.short }}
        </button>
      </div>

      <div class="tz-actions">
        <div v-if="preview" class="tz-preview" role="status">
          <strong>示例预览 · 修改不会保存</strong>
          <button class="tz-btn tz-btn-block" @click="togglePreview">返回我的图志</button>
        </div>
        <div v-else-if="clearPending" class="tz-preview" role="alert">
          <strong>清空本册 {{ stats.lit }} 个省区标记？</strong>
          <span>足迹和照片会保留。</span>
          <div class="tz-btn-row">
            <button class="tz-btn" @click="clearPending = false">取消</button>
            <button class="tz-btn tz-danger" @click="clearAll">确认清空</button>
          </div>
        </div>
        <template v-else>
          <button type="button" class="tz-btn tz-btn-block" :disabled="!footprintImport.provinces.length || conflict" @click="syncFromFootprints">
            ↺ 按我的足迹点亮<template v-if="footprintImport.provinces.length">（{{ footprintImport.provinces.length }}）</template>
          </button>
          <div class="tz-btn-row">
            <button type="button" class="tz-btn" :disabled="saving || !!saveError" @click="togglePreview">预览示例</button>
            <button v-if="undoMarks" class="tz-btn" :disabled="saving || conflict" @click="undoClear">撤销清空</button>
            <button v-else type="button" class="tz-btn" :disabled="!stats.lit || saving || !!saveError" @click="clearAll">清空</button>
          </div>
        </template>
        <p v-if="saveError" class="tz-note" role="alert">未保存 · {{ saveError }}
          <button type="button" class="tz-btn" @click="loadBook">重新载入</button>
          <button type="button" class="tz-btn" v-if="!conflict" @click="persist">重试保存</button>
        </p>
        <p v-else-if="saving" class="tz-note" role="status">正在保存…</p>
        <p v-else-if="!preview && syncNote" class="tz-note">{{ syncNote }}</p>
      </div>
    </aside>

    <!-- 中：羊皮纸地图 -->
    <section class="tz-center">
      <div class="tz-map-card">
        <div class="tz-map-head">
          <div>
            <div class="tz-map-kicker">34 PROVINCE-LEVEL DIVISIONS</div>
            <h3>我的足迹版图</h3>
          </div>
          <div class="tz-map-pct"><span>点亮率</span><b>{{ stats.pct }}<em>%</em></b></div>
        </div>
        <div class="tz-map-wrap">
          <svg
            ref="svgEl"
            class="tz-svg"
            viewBox="0 0 1000 760"
            role="img"
            aria-label="省级行政区划足迹地图"
            @click="onMapClick"
            @pointermove="onMapMove"
            @pointerleave="onMapLeave"
            @pointerdown="onMapDown"
          >
            <defs>
              <clipPath id="tzSeaClip">
                <rect :x="sea.box.x" :y="sea.box.y" :width="sea.box.w" :height="sea.box.h" :rx="sea.box.r" />
              </clipPath>
            </defs>
            <g>
              <path
                v-for="p in provinces"
                :key="p.id"
                class="tz-prov"
                :class="{ visited: !!state[p.id], flash: flashId === p.id }"
                :data-id="p.id"
                :d="p.d"
                :style="{ fill: levelOf(p.id).color }"
              />
            </g>
            <line
              v-for="p in leaderProvinces"
              :key="'l' + p.id"
              class="tz-leader"
              :x1="p.label.x"
              :y1="p.label.y"
              :x2="p.label.leader[0]"
              :y2="p.label.leader[1]"
              :style="{ opacity: state[p.id] ? 0.72 : 0.42 }"
            />
            <text
              v-for="p in provinces"
              :key="'t' + p.id"
              class="tz-plabel"
              :class="{ outer: isOuterLabel(p) }"
              :x="p.label.x"
              :y="p.label.y"
              :text-anchor="p.label.anchor"
              :font-size="p.label.size"
              :style="{ fill: textColor(p.id), fontWeight: (state[p.id] || 0) >= 3 ? 700 : 600 }"
            >{{ p.short }}</text>
            <g class="tz-sea" pointer-events="none" aria-hidden="true">
              <rect class="tz-sea-bg" :x="sea.box.x" :y="sea.box.y" :width="sea.box.w" :height="sea.box.h" :rx="sea.box.r" />
              <g :clip-path="'url(#tzSeaClip)'">
                <path class="tz-sea-ctx" :d="sea.ctx" />
                <path class="tz-sea-dash" :d="sea.dash" />
                <path class="tz-sea-isles" :d="sea.islands" />
              </g>
              <rect class="tz-sea-border" :x="sea.box.x" :y="sea.box.y" :width="sea.box.w" :height="sea.box.h" :rx="sea.box.r" />
              <text class="tz-sea-label" :x="sea.label.x" :y="sea.label.y">南海诸岛</text>
            </g>
            <circle
              v-for="t in tinyHits"
              :key="'h' + t.id"
              class="tz-hit"
              :data-id="t.id"
              :cx="t.x"
              :cy="t.y"
              r="11"
            />
          </svg>
        </div>
        <div class="tz-map-foot">
          <span>省级行政区划为简化示意 · 仅供足迹记录与娱乐</span>
          <span>MAP DATA · DATAV</span>
        </div>
      </div>
    </section>

    <!-- 右：结果、大区、成就与海报 -->
    <aside class="tz-panel tz-right">
      <div class="tz-result-top">
        <div class="tz-result-main">
          <div class="tz-eyebrow">Your Atlas Title</div>
          <div class="tz-title" :class="{ max: stats.title.name === '行者无疆' }">{{ stats.title.name }}</div>
          <div class="tz-sub">点亮 {{ stats.lit }} / 34 省区 · 跨越 {{ stats.regionsTouched }} 大地理区</div>
        </div>
        <div class="tz-ring-wrap" aria-hidden="true">
          <svg viewBox="0 0 84 84">
            <circle class="tz-ring-bg" cx="42" cy="42" r="35" />
            <circle
              class="tz-ring-fg"
              :class="{ full: stats.lit === 34 }"
              cx="42"
              cy="42"
              r="35"
              :stroke-dasharray="`${C_RING} ${C_RING}`"
              :stroke-dashoffset="C_RING * (1 - stats.lit / 34)"
            />
          </svg>
          <div class="tz-ring-text"><b>{{ stats.pct }}%</b><small>点亮率</small></div>
        </div>
      </div>

      <div class="tz-score-strip">
        <div class="tz-score-cell"><small>点亮得分</small><b>{{ stats.score }}<em>/170</em></b></div>
        <div class="tz-score-cell"><small>点亮省区</small><b>{{ stats.lit }}<em>/34</em></b></div>
        <div class="tz-score-cell"><small>点亮大区</small><b>{{ stats.regionsTouched }}<em>/7</em></b></div>
      </div>

      <p class="tz-next">{{ nextTip.pre }}<b v-if="nextTip.strong">{{ nextTip.strong }}</b>{{ nextTip.post }}</p>

      <div class="tz-list-head"><h4>七大地理区</h4><span>{{ stats.regionsFull }} / 7 满贯</span></div>
      <div class="tz-regions">
        <div v-for="r in regionRows" :key="r.name" class="tz-region" :class="{ full: r.full }">
          <span class="rname">{{ r.name }}</span>
          <div class="tz-region-track"><div class="tz-region-fill" :style="{ width: r.width }"></div></div>
          <span class="rcount">{{ r.lit }}/{{ r.total }}</span>
        </div>
      </div>

      <div class="tz-list-head"><h4>成就徽章</h4><span>{{ stats.unlocked.length }} / {{ BADGES.length }} 解锁</span></div>
      <div class="tz-badges">
        <div v-for="b in badgeRows" :key="b.key" class="tz-badge" :class="{ on: b.on }" :title="b.desc">
          <i>{{ b.icon }}</i><span>{{ b.name }}</span>
        </div>
      </div>

      <button type="button" class="tz-btn primary" :disabled="reportGenerating" @click="generateReport">
        {{ reportGenerating ? '正在绘制行迹海报…' : '✦ 生成行迹海报' }}
      </button>
    </aside>

    <!-- 悬浮提示 / 轻提示 / 海报预览（挂到 body，避免被弹窗裁剪） -->
    <Teleport to="body">
      <div v-if="hover" class="tz-tip" :style="{ left: hover.x + 'px', top: hover.y + 'px' }">
        <b>{{ hover.title }}</b>{{ hover.meta }}<small>{{ hover.act }}</small>
      </div>
      <div class="tz-toast" :class="{ show: !!toastMsg }">{{ toastMsg }}</div>
      <div v-if="reportOpen" class="tz-report-mask" @mousedown.self="closeReport">
        <div class="tz-report-panel" role="dialog" aria-modal="true" aria-label="行迹海报预览">
          <div class="tz-report-head">
            <div><h3>我的行迹海报</h3><span>1080 × 1500 PNG</span></div>
            <button type="button" class="tz-report-close" aria-label="关闭" @click="closeReport">✕</button>
          </div>
          <div class="tz-report-img-wrap"><img :src="reportUrl" alt="行迹图志海报预览" /></div>
          <div class="tz-report-actions">
            <span class="tz-report-hint">{{ reportMeta }}</span>
            <button type="button" class="tz-report-btn" @click="closeReport">关闭</button>
            <button type="button" class="tz-report-btn primary" @click="downloadReport">⤓ 保存海报 PNG</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.tz-preview { display: grid; gap: 8px; font-size: 13px; color: var(--ink); }
.tz-danger { color: #b23c2a; }
.tz {
  --tz-serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", serif;
  --tz-latin: "Cormorant Garamond", "Times New Roman", "Songti SC", serif;
  --tz-mono: ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr) 286px;
  gap: 16px;
  padding: 2px 20px 18px;
  overflow-y: auto;
  align-items: start;
}

/* ---------- 两侧面板 ---------- */
.tz-panel {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 13px 12px 12px;
  min-width: 0;
}
.tz-left { display: flex; flex-direction: column; }
.tz-lead { margin: 0 0 4px; font-size: 12px; line-height: 1.72; color: var(--ink-2); }
.tz-lead b { color: var(--ink); font-weight: 600; }
.tz-sec {
  display: flex; align-items: baseline; justify-content: space-between;
  font-size: 11px; letter-spacing: 0.12em; color: var(--ink-2); margin: 11px 0 7px;
}
.tz-sec small { font-size: 9.5px; letter-spacing: 0.04em; color: var(--ink-soft); }

.tz-brushes { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.tz-brush {
  appearance: none; cursor: pointer; text-align: left; font-family: inherit; color: var(--ink);
  display: flex; align-items: center; gap: 7px; padding: 7px 7px;
  border: 1px solid var(--line-strong); background: var(--surface); border-radius: 10px;
  transition: border-color 0.16s, box-shadow 0.16s, transform 0.14s;
}
.tz-brush:hover { transform: translateY(-1px); border-color: var(--ink-soft); }
.tz-brush.on {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent), 0 7px 14px -10px rgba(180, 90, 40, 0.8);
}
.tz-brush:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tz-chip {
  width: 18px; height: 18px; border-radius: 5px; flex: none;
  border: 1px solid rgba(0, 0, 0, 0.14); box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.22);
}
.tz-brush.ext .tz-chip {
  background: repeating-linear-gradient(45deg, #e8dec9, #e8dec9 4px, #d5c8ad 4px, #d5c8ad 8px) !important;
}
.tz-brush-text { display: flex; flex-direction: column; min-width: 0; }
.tz-brush-text b { font-family: var(--tz-serif); font-size: 12.5px; font-weight: 700; letter-spacing: 0.05em; line-height: 1.25; }
.tz-brush-text small { font-size: 9px; color: var(--ink-soft); margin-top: 1px; white-space: nowrap; }
.tz-hint { margin: 8px 0 0; font-size: 10.5px; line-height: 1.65; color: var(--ink-soft); }
.tz-hint kbd {
  font-family: var(--tz-mono); font-size: 9px; padding: 1px 4px; border-radius: 4px;
  border: 1px solid var(--line-strong); background: var(--surface); color: var(--ink-2);
}

.tz-quick { display: flex; flex-wrap: wrap; gap: 5px; }
.tz-quick-btn {
  appearance: none; cursor: pointer; font-family: var(--tz-serif); font-size: 11.5px; font-weight: 600;
  letter-spacing: 0.04em; color: var(--ink-2); border: 1px solid var(--line-strong);
  background: var(--surface); border-radius: 999px; padding: 4px 8px 4px 6px;
  display: inline-flex; align-items: center; gap: 4px; transition: all 0.16s;
}
.tz-quick-btn:hover { border-color: var(--ink); color: var(--ink); }
.tz-quick-btn.on { color: var(--ink); border-color: var(--ink-soft); }
.tz-quick-btn i { width: 7px; height: 7px; border-radius: 50%; border: 1px solid rgba(46, 41, 33, 0.22); display: inline-block; }

.tz-actions { margin-top: 12px; display: flex; flex-direction: column; gap: 6px; }
.tz-btn {
  appearance: none; cursor: pointer; font-family: inherit; font-size: 12px; letter-spacing: 0.03em;
  padding: 8px 10px; border-radius: 10px; border: 1px solid var(--line-strong);
  background: var(--surface); color: var(--ink-2);
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  transition: border-color 0.15s, color 0.15s, background 0.15s, filter 0.15s, opacity 0.15s, transform 0.12s;
}
.tz-btn:hover:not(:disabled) { border-color: var(--ink-soft); color: var(--ink); }
.tz-btn:active:not(:disabled) { transform: translateY(1px); }
.tz-btn:disabled { opacity: 0.45; cursor: default; }
.tz-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tz-btn-block { width: 100%; }
.tz-btn-row { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.tz-btn.primary {
  width: 100%; padding: 11px 12px; font-size: 13px; font-weight: 600; letter-spacing: 0.04em;
  color: #fff8ef; border-color: transparent;
  background: linear-gradient(145deg, var(--accent), var(--accent-strong));
  box-shadow: 0 12px 22px -13px rgba(170, 80, 35, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.24);
}
.tz-btn.primary:hover:not(:disabled) { color: #fff8ef; filter: brightness(1.05); }
.tz-note { margin: 1px 0 0; font-size: 10.5px; line-height: 1.6; color: var(--ink-soft); }

/* ---------- 中间羊皮纸地图 ---------- */
.tz-center { min-width: 0; }
.tz-map-card {
  position: relative; overflow: hidden; color: #2e2921;
  background: linear-gradient(160deg, #f9f4e8 0%, #f3ecdc 100%);
  border: 1px solid rgba(46, 41, 33, 0.16);
  border-radius: 16px; padding: 12px 14px 8px;
  box-shadow: 0 20px 36px -26px rgba(50, 35, 15, 0.62), 0 4px 10px -8px rgba(50, 35, 15, 0.26);
}
.tz-map-card::before {
  content: ""; position: absolute; inset: 6px; border: 1px solid rgba(46, 41, 33, 0.1);
  border-radius: 11px; pointer-events: none;
}
.tz-map-head { display: flex; align-items: flex-end; justify-content: space-between; padding: 2px 8px 0; position: relative; z-index: 1; }
.tz-map-kicker { font-family: var(--tz-mono); font-size: 9px; letter-spacing: 0.18em; color: #c25a2b; }
.tz-map-head h3 { margin: 2px 0 0; font-family: var(--tz-serif); font-size: 22px; font-weight: 900; letter-spacing: 0.1em; line-height: 1.15; color: #2b261f; }
.tz-map-pct { text-align: right; line-height: 1; }
.tz-map-pct span { display: block; font-size: 9px; letter-spacing: 0.14em; color: #9b9080; margin-bottom: 3px; }
.tz-map-pct b { font-family: var(--tz-latin); font-size: 26px; font-weight: 700; color: #2b261f; }
.tz-map-pct b em { font-style: normal; font-family: inherit; font-size: 11px; color: #6b6154; margin-left: 1px; }
.tz-map-wrap { position: relative; }
.tz-svg { display: block; width: 100%; height: auto; user-select: none; touch-action: manipulation; }

.tz-prov {
  stroke: rgba(46, 41, 33, 0.3); stroke-width: 0.9; stroke-linejoin: round; cursor: pointer;
  transition: fill 0.22s ease, stroke 0.18s ease;
}
.tz-prov:hover { stroke: #2b261f; stroke-width: 1.6; }
.tz-prov.visited { stroke: rgba(46, 41, 33, 0.42); }
.tz-prov.flash { animation: tzPulse 0.5s ease-out; }
@keyframes tzPulse {
  0% { filter: brightness(1.5) drop-shadow(0 0 6px rgba(217, 122, 60, 0.85)); }
  100% { filter: brightness(1); }
}
.tz-plabel {
  font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif; font-weight: 600;
  text-anchor: middle; dominant-baseline: central; pointer-events: none;
  transition: fill 0.22s ease; letter-spacing: 0.04em;
}
.tz-plabel.outer { paint-order: stroke; stroke: rgba(248, 243, 233, 0.92); stroke-width: 3px; stroke-linejoin: round; }
.tz-leader { stroke: rgba(46, 41, 33, 0.45); stroke-width: 1; pointer-events: none; }
.tz-hit { fill: transparent; cursor: pointer; }
.tz-sea-bg { fill: #f2ebdb; }
.tz-sea-ctx { fill: #e7ddc8; }
.tz-sea-dash { fill: rgba(78, 66, 50, 0.78); }
.tz-sea-isles { fill: #6e5f49; }
.tz-sea-border { fill: none; stroke: rgba(46, 41, 33, 0.38); stroke-width: 1; }
.tz-sea-label { font-family: var(--tz-serif); font-size: 11px; font-weight: 500; fill: #6b6154; letter-spacing: 0.08em; }
.tz-map-foot {
  display: flex; justify-content: space-between; gap: 8px; padding: 2px 8px;
  font-size: 9px; color: #9b9080; letter-spacing: 0.06em;
}
.tz-map-foot span:last-child { font-family: var(--tz-mono); font-size: 8.5px; white-space: nowrap; }

/* ---------- 右侧结果 ---------- */
.tz-right { display: flex; flex-direction: column; }
.tz-result-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
.tz-result-main { min-width: 0; }
.tz-eyebrow { font-family: var(--tz-latin); font-style: italic; font-size: 12px; color: var(--accent-strong); letter-spacing: 0.04em; }
.tz-title { margin-top: 2px; font-family: var(--tz-serif); font-size: 29px; font-weight: 900; letter-spacing: 0.08em; line-height: 1.2; color: var(--ink); white-space: nowrap; }
.tz-title.max { color: #a8791f; }
:global(html.dark) .tz-title.max { color: #e0b457; }
.tz-sub { margin-top: 4px; font-size: 11px; color: var(--ink-soft); line-height: 1.5; }

.tz-ring-wrap { position: relative; width: 74px; height: 74px; flex: none; }
.tz-ring-wrap svg { width: 74px; height: 74px; transform: rotate(-90deg); }
.tz-ring-bg { fill: none; stroke: var(--line); stroke-width: 6; }
.tz-ring-fg { fill: none; stroke: var(--accent); stroke-width: 6; stroke-linecap: round; transition: stroke-dashoffset 0.5s cubic-bezier(0.2, 0.8, 0.2, 1), stroke 0.3s; }
.tz-ring-fg.full { stroke: #b8892f; }
.tz-ring-text { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; line-height: 1.1; }
.tz-ring-text b { font-family: var(--tz-latin); font-size: 20px; font-weight: 700; color: var(--ink); }
.tz-ring-text small { margin-top: 2px; font-size: 8px; letter-spacing: 0.1em; color: var(--ink-soft); }

.tz-score-strip { display: grid; grid-template-columns: 1.15fr 1fr 1fr; gap: 6px; margin-bottom: 9px; }
.tz-score-cell { border: 1px solid var(--line); background: var(--surface); border-radius: 10px; padding: 7px 8px 6px; min-width: 0; }
.tz-score-cell small { display: block; font-size: 9px; letter-spacing: 0.08em; color: var(--ink-soft); margin-bottom: 2px; white-space: nowrap; }
.tz-score-cell b { font-family: var(--tz-latin); font-size: 22px; font-weight: 700; line-height: 1; color: var(--ink); }
.tz-score-cell b em { font-style: normal; font-family: var(--tz-mono); font-size: 9px; font-weight: 400; color: var(--ink-soft); margin-left: 2px; }
.tz-next {
  margin: 0 0 10px; padding: 6px 9px; border-radius: 9px;
  border: 1px dashed var(--accent); background: var(--accent-soft);
  font-size: 11.5px; line-height: 1.55; color: var(--ink-2);
}
.tz-next b { color: var(--accent-strong); font-weight: 700; }

.tz-list-head { display: flex; align-items: baseline; justify-content: space-between; margin: 0 0 6px; }
.tz-list-head h4 { margin: 0; font-family: var(--tz-serif); font-size: 12.5px; font-weight: 700; letter-spacing: 0.12em; color: var(--ink); }
.tz-list-head span { font-family: var(--tz-latin); font-size: 11px; color: var(--ink-soft); letter-spacing: 0.04em; }

.tz-regions { display: flex; flex-direction: column; gap: 5px; margin-bottom: 10px; }
.tz-region { display: grid; grid-template-columns: 32px 1fr 36px; gap: 7px; align-items: center; font-size: 11px; }
.tz-region .rname { font-family: var(--tz-serif); font-weight: 600; color: var(--ink-2); letter-spacing: 0.03em; }
.tz-region-track { height: 6px; border-radius: 99px; background: var(--line); overflow: hidden; }
.tz-region-fill { height: 100%; border-radius: 99px; background: var(--accent); transition: width 0.45s cubic-bezier(0.2, 0.8, 0.2, 1), background 0.3s; }
.tz-region.full .tz-region-fill { background: #b8892f; }
:global(html.dark) .tz-region.full .tz-region-fill { background: #d9a94a; }
.tz-region .rcount { font-family: var(--tz-mono); font-size: 9.5px; color: var(--ink-soft); text-align: right; }
.tz-region.full .rcount { color: #b8892f; font-weight: 600; }
:global(html.dark) .tz-region.full .rcount { color: #d9a94a; }

.tz-badges { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; margin-bottom: 11px; }
.tz-badge {
  display: flex; align-items: center; gap: 6px; padding: 5px 6px; min-width: 0;
  border-radius: 9px; border: 1px dashed var(--line-strong); background: transparent;
  opacity: 0.48; transition: opacity 0.25s, border-color 0.25s, background 0.25s, box-shadow 0.25s;
}
.tz-badge i {
  width: 20px; height: 20px; border-radius: 5px; flex: none; display: grid; place-items: center;
  font-style: normal; font-family: var(--tz-serif); font-size: 11px; font-weight: 700;
  color: #fff8ee; background: var(--line-strong);
}
.tz-badge span { font-size: 11px; letter-spacing: 0.03em; color: var(--ink-soft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tz-badge.on { opacity: 1; border-style: solid; border-color: var(--accent); background: var(--surface); box-shadow: 0 5px 12px -10px rgba(160, 80, 35, 0.65); }
.tz-badge.on i { background: linear-gradient(145deg, var(--accent), var(--accent-strong)); box-shadow: inset 0 0 0 1px rgba(255, 244, 228, 0.4); }
.tz-badge.on span { color: var(--ink); font-weight: 600; }

/* ---------- 悬浮提示 / 轻提示 ---------- */
.tz-tip {
  position: fixed; z-index: 2400; pointer-events: none; transform: translate(-50%, -118%);
  background: rgba(34, 29, 22, 0.94); color: #f8f1e4; padding: 6px 10px; border-radius: 9px;
  font-size: 11.5px; line-height: 1.5; white-space: nowrap;
  box-shadow: 0 12px 22px -12px rgba(0, 0, 0, 0.7);
}
.tz-tip b { font-family: var(--tz-serif); font-size: 13px; letter-spacing: 0.06em; margin-right: 5px; }
.tz-tip small { display: block; margin-top: 1px; color: rgba(248, 241, 228, 0.68); font-size: 10.5px; }
.tz-toast {
  position: fixed; left: 50%; bottom: 26px; z-index: 2500; transform: translate(-50%, 14px);
  background: rgba(34, 29, 22, 0.92); color: #f8f1e4; padding: 8px 16px; border-radius: 999px;
  font-size: 12px; letter-spacing: 0.05em; opacity: 0; pointer-events: none; white-space: nowrap;
  transition: opacity 0.25s, transform 0.3s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.tz-toast.show { opacity: 1; transform: translate(-50%, 0); }

/* ---------- 海报预览弹窗 ---------- */
.tz-report-mask {
  position: fixed; inset: 0; z-index: 2300; display: flex; align-items: center; justify-content: center; padding: 20px;
  background: rgba(28, 20, 12, 0.66); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
  animation: tzFade 0.2s ease;
}
@keyframes tzFade { from { opacity: 0; } to { opacity: 1; } }
.tz-report-panel {
  background: #f8f2e6; color: #2e2921; border: 1px solid rgba(46, 41, 33, 0.2); border-radius: 18px;
  box-shadow: 0 40px 80px -30px rgba(0, 0, 0, 0.7); padding: 12px 13px 12px;
  max-width: min(92vw, 720px); max-height: 94vh; display: flex; flex-direction: column; gap: 9px;
  animation: tzPop 0.26s cubic-bezier(0.2, 0.85, 0.25, 1.05);
}
@keyframes tzPop { from { opacity: 0; transform: translateY(10px) scale(0.98); } to { opacity: 1; transform: none; } }
.tz-report-head { display: flex; align-items: center; justify-content: space-between; padding: 2px 4px 0; }
.tz-report-head h3 { margin: 0; font-family: var(--tz-serif); font-size: 16px; font-weight: 700; letter-spacing: 0.1em; }
.tz-report-head span { margin-left: 8px; font-family: var(--tz-mono); font-size: 9.5px; color: #8c8170; letter-spacing: 0.06em; }
.tz-report-close {
  appearance: none; cursor: pointer; width: 28px; height: 28px; border-radius: 50%;
  border: 1px solid rgba(46, 41, 33, 0.18); background: rgba(255, 253, 247, 0.75);
  color: #6b6154; font-size: 14px; line-height: 1; display: grid; place-items: center;
}
.tz-report-close:hover { background: #fffaf0; color: #2e2921; }
.tz-report-img-wrap {
  display: flex; align-items: center; justify-content: center; background: #ddd2bd;
  border-radius: 10px; padding: 10px; overflow: hidden; min-height: 0;
}
.tz-report-img-wrap img { display: block; max-width: 100%; max-height: 66vh; width: auto; height: auto; border-radius: 4px; box-shadow: 0 18px 30px -16px rgba(40, 25, 8, 0.65); }
.tz-report-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 0 2px 1px; }
.tz-report-hint { margin-right: auto; font-size: 11px; color: #6b6154; line-height: 1.5; }
.tz-report-btn {
  appearance: none; cursor: pointer; font-family: inherit; font-size: 12.5px; letter-spacing: 0.03em;
  padding: 8px 14px; border-radius: 10px; border: 1px solid rgba(46, 41, 33, 0.18);
  background: rgba(255, 253, 247, 0.8); color: #5b5244; transition: all 0.15s; white-space: nowrap;
}
.tz-report-btn:hover { border-color: rgba(46, 41, 33, 0.4); color: #2e2921; }
.tz-report-btn.primary { border-color: transparent; color: #fff8ef; font-weight: 600; background: linear-gradient(145deg, #d9703f, #c25a2b); box-shadow: 0 10px 20px -12px rgba(170, 80, 35, 0.85); }
.tz-report-btn.primary:hover { color: #fff8ef; filter: brightness(1.05); }

/* ---------- 响应式 ---------- */
@media (max-width: 1080px) {
  .tz { grid-template-columns: 1fr; gap: 12px; padding: 2px 14px 16px; }
  .tz-center { order: -1; }
  .tz-map-card { max-width: 620px; margin: 0 auto; }
}
@media (max-width: 560px) {
  .tz-report-hint { display: none; }
  .tz-report-panel { padding: 10px; }
  .tz-map-head h3 { font-size: 19px; }
  .tz-map-foot { font-size: 8px; }
}
@media (prefers-reduced-motion: reduce) {
  .tz-prov, .tz-ring-fg, .tz-region-fill, .tz-badge { transition: none; }
  .tz-prov.flash { animation: none; }
  .tz-report-mask, .tz-report-panel { animation: none; }
}
</style>

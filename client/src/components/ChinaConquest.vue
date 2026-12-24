<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import {
  CHINA_MAP, LEVELS, BADGES, REGION_ORDER, REGION_TOTAL, SAMPLE_STATE, TINY_IDS,
  CONQUEST_STORAGE_KEY, computeConquest, conquestFromFootprints, sanitizeState, labelColor, isOuterLabel,
} from '../chinaConquest.js';
import { renderConquestReport } from '../chinaConquestReport.js';

const props = defineProps({
  footprints: { type: Array, default: () => [] },
});

const provinces = CHINA_MAP.provinces;
const sea = CHINA_MAP.sea;
const provinceMap = new Map(provinces.map((p) => [p.id, p]));
const leaderProvinces = provinces.filter((p) => p.label.leader);
const tinyHits = TINY_IDS.map((id) => {
  const p = provinceMap.get(id);
  const pt = p.label.leader || [p.label.x, p.label.y];
  return { id, x: pt[0], y: pt[1] };
});
const quickProvinces = TINY_IDS.map((id) => provinceMap.get(id));
const C_RING = 2 * Math.PI * 35;

/* ===================== 状态：本地持久化 + 足迹导入 ===================== */
const state = ref({});
const brush = ref(3);
const flashId = ref('');
const syncNote = ref('');
const toastMsg = ref('');
let toastTimer = 0;
let flashTimer = 0;

function readStored() {
  try {
    const raw = localStorage.getItem(CONQUEST_STORAGE_KEY);
    if (raw == null) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return sanitizeState(parsed);
  } catch {
    return null;
  }
}

function persist() {
  try {
    localStorage.setItem(CONQUEST_STORAGE_KEY, JSON.stringify(state.value));
  } catch { /* 隐私模式等场景下忽略存储失败 */ }
}

const footprintImport = computed(() => conquestFromFootprints(props.footprints));

function showToast(msg) {
  toastMsg.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastMsg.value = ''; }, 1900);
}

// 首次挂载：优先恢复用户上次的标记；没有记录则尝试按漫迹足迹点亮；再没有就给一份示例
(function initState() {
  const stored = readStored();
  if (stored) {
    state.value = stored;
    return;
  }
  const imp = footprintImport.value;
  if (imp.provinces.length) {
    state.value = { ...imp.state };
    persist();
    syncNote.value = `已根据你的足迹点亮 ${imp.provinces.length} 个省区（默认「游玩」，可点击调整）`;
  } else {
    state.value = { ...SAMPLE_STATE };
    syncNote.value = '还没有足迹记录，先放一份示例足迹供试玩';
  }
})();

// 足迹异步加载完成（props 从空变有）时，如果本地还没存过记录，不覆盖当前展示，只提示可同步

/* ===================== 统计 ===================== */
const stats = computed(() => computeConquest(state.value));

const regionRows = computed(() => REGION_ORDER.map((name) => {
  const lit = stats.value.regionLit[name];
  const total = REGION_TOTAL[name];
  return { name, lit, total, full: lit === total, width: `${((lit / total) * 100).toFixed(1)}%` };
}));

const badgeRows = computed(() => BADGES.map((b) => ({ ...b, on: stats.value.unlockedKeys.has(b.key) })));

const nextTip = computed(() => {
  const s = stats.value;
  if (!s.next) return { pre: '三十四省区尽在脚下 —— ', strong: '中国制霸，达成！', post: '' };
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
  if (!provinceMap.has(id)) return;
  const cur = state.value[id] || 0;
  const next = (brush.value !== 0 && cur === brush.value) ? 0 : brush.value;
  const nextState = { ...state.value };
  if (next === 0) delete nextState[id];
  else nextState[id] = next;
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
  // 战报预览打开时只响应 Esc：截获事件，避免连带关闭下层统计弹窗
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
    state.value = next;
    persist();
  }
  syncNote.value = added
    ? `已从足迹点亮 ${added} 个省区（默认「游玩」，可点击调整）`
    : `足迹中的 ${imp.provinces.length} 个省区都已点亮`;
  showToast(added ? `已点亮 ${added} 个省区` : '足迹省区均已点亮');
}

function loadSample() {
  state.value = { ...SAMPLE_STATE };
  persist();
  syncNote.value = '已载入示例足迹（19 个省区），可随时清空重来';
  showToast('已载入示例足迹');
}

function clearAll() {
  state.value = {};
  persist();
  syncNote.value = '';
  showToast('已清空，点击省份重新点亮');
}

/* ===================== 制霸战报 ===================== */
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
    const cv = renderConquestReport(state.value);
    const blob = await new Promise((resolve) => cv.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('empty');
    if (reportUrl.value) URL.revokeObjectURL(reportUrl.value);
    reportBlob = blob;
    reportUrl.value = URL.createObjectURL(blob);
    const ms = Math.round(performance.now() - t0);
    reportMeta.value = `「${stats.value.title.name}」战报已生成 · ${ms} ms · 保存后可分享给朋友`;
    reportOpen.value = true;
  } catch {
    showToast('战报生成失败，请重试');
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
  a.download = `漫迹-中国制霸战报-${stats.value.title.name}-${stats.value.lit}省.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('战报已保存');
}

// 用 document 捕获阶段监听：真实按键事件从 body 冒泡前就先行处理，保证战报预览的 Esc 不被 App 的全局 Esc 抢走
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
  <div class="cq">
    <!-- 左：等级笔刷与快捷操作 -->
    <aside class="cq-panel cq-left">
      <p class="cq-lead">给去过的每个省区盖一个章：<b>路过、出差、游玩、短居、居住</b>各算不同分值。点亮版图，看看你离「中国制霸」还有多远。</p>

      <div class="cq-sec"><span>足迹等级</span><small>选一个再点地图</small></div>
      <div class="cq-brushes">
        <button
          v-for="L in LEVELS"
          :key="L.id"
          type="button"
          class="cq-brush"
          :class="{ on: brush === L.id, ext: L.id === 0 }"
          :data-brush="L.id"
          :title="L.desc"
          @click="setBrush(L.id)"
        >
          <span class="cq-chip" :style="{ background: L.color }"></span>
          <span class="cq-brush-text">
            <b>{{ L.id === 0 ? '擦除' : L.name }}</b>
            <small>{{ L.id === 0 ? '清除标记' : L.score + ' 分' }}</small>
          </span>
        </button>
      </div>
      <p class="cq-hint">点击省份标记；再点同等级取消。按 <kbd>0</kbd>–<kbd>5</kbd> 切换等级。</p>

      <div class="cq-sec"><span>小微区域快捷点</span><small>QUICK</small></div>
      <div class="cq-quick">
        <button
          v-for="p in quickProvinces"
          :key="p.id"
          type="button"
          class="cq-quick-btn"
          :class="{ on: !!state[p.id] }"
          :title="p.short"
          @click="applyBrush(p.id)"
        >
          <i :style="{ background: levelOf(p.id).color }"></i>{{ p.short }}
        </button>
      </div>

      <div class="cq-actions">
        <button type="button" class="cq-btn cq-btn-block" :disabled="!footprintImport.provinces.length" @click="syncFromFootprints">
          ↺ 按我的足迹点亮<template v-if="footprintImport.provinces.length">（{{ footprintImport.provinces.length }}）</template>
        </button>
        <div class="cq-btn-row">
          <button type="button" class="cq-btn" @click="loadSample">示例足迹</button>
          <button type="button" class="cq-btn" @click="clearAll">清空</button>
        </div>
        <p v-if="syncNote" class="cq-note">{{ syncNote }}</p>
      </div>
    </aside>

    <!-- 中：羊皮纸地图 -->
    <section class="cq-center">
      <div class="cq-map-card">
        <div class="cq-map-head">
          <div>
            <div class="cq-map-kicker">CHINA · 34 PROVINCE-LEVEL DIVISIONS</div>
            <h3>我的中国足迹</h3>
          </div>
          <div class="cq-map-pct"><span>制霸率</span><b>{{ stats.pct }}<em>%</em></b></div>
        </div>
        <div class="cq-map-wrap">
          <svg
            ref="svgEl"
            class="cq-svg"
            viewBox="0 0 1000 760"
            role="img"
            aria-label="中国省级行政区划足迹地图"
            @click="onMapClick"
            @pointermove="onMapMove"
            @pointerleave="onMapLeave"
            @pointerdown="onMapDown"
          >
            <defs>
              <clipPath id="cqSeaClip">
                <rect :x="sea.box.x" :y="sea.box.y" :width="sea.box.w" :height="sea.box.h" :rx="sea.box.r" />
              </clipPath>
            </defs>
            <g>
              <path
                v-for="p in provinces"
                :key="p.id"
                class="cq-prov"
                :class="{ visited: !!state[p.id], flash: flashId === p.id }"
                :data-id="p.id"
                :d="p.d"
                :style="{ fill: levelOf(p.id).color }"
              />
            </g>
            <line
              v-for="p in leaderProvinces"
              :key="'l' + p.id"
              class="cq-leader"
              :x1="p.label.x"
              :y1="p.label.y"
              :x2="p.label.leader[0]"
              :y2="p.label.leader[1]"
              :style="{ opacity: state[p.id] ? 0.72 : 0.42 }"
            />
            <text
              v-for="p in provinces"
              :key="'t' + p.id"
              class="cq-plabel"
              :class="{ outer: isOuterLabel(p) }"
              :x="p.label.x"
              :y="p.label.y"
              :text-anchor="p.label.anchor"
              :font-size="p.label.size"
              :style="{ fill: textColor(p.id), fontWeight: (state[p.id] || 0) >= 3 ? 700 : 600 }"
            >{{ p.short }}</text>
            <g class="cq-sea" pointer-events="none" aria-hidden="true">
              <rect class="cq-sea-bg" :x="sea.box.x" :y="sea.box.y" :width="sea.box.w" :height="sea.box.h" :rx="sea.box.r" />
              <g :clip-path="'url(#cqSeaClip)'">
                <path class="cq-sea-ctx" :d="sea.ctx" />
                <path class="cq-sea-dash" :d="sea.dash" />
                <path class="cq-sea-isles" :d="sea.islands" />
              </g>
              <rect class="cq-sea-border" :x="sea.box.x" :y="sea.box.y" :width="sea.box.w" :height="sea.box.h" :rx="sea.box.r" />
              <text class="cq-sea-label" :x="sea.label.x" :y="sea.label.y">南海诸岛</text>
            </g>
            <circle
              v-for="t in tinyHits"
              :key="'h' + t.id"
              class="cq-hit"
              :data-id="t.id"
              :cx="t.x"
              :cy="t.y"
              r="11"
            />
          </svg>
        </div>
        <div class="cq-map-foot">
          <span>省级行政区划为简化示意 · 仅供足迹记录与娱乐</span>
          <span>MAP DATA · DATAV</span>
        </div>
      </div>
    </section>

    <!-- 右：结果、大区、成就与战报 -->
    <aside class="cq-panel cq-right">
      <div class="cq-result-top">
        <div class="cq-result-main">
          <div class="cq-eyebrow">Your Conquest Title</div>
          <div class="cq-title" :class="{ max: stats.title.name === '中国制霸' }">{{ stats.title.name }}</div>
          <div class="cq-sub">点亮 {{ stats.lit }} / 34 省区 · 跨越 {{ stats.regionsTouched }} 大地理区</div>
        </div>
        <div class="cq-ring-wrap" aria-hidden="true">
          <svg viewBox="0 0 84 84">
            <circle class="cq-ring-bg" cx="42" cy="42" r="35" />
            <circle
              class="cq-ring-fg"
              :class="{ full: stats.lit === 34 }"
              cx="42"
              cy="42"
              r="35"
              :stroke-dasharray="`${C_RING} ${C_RING}`"
              :stroke-dashoffset="C_RING * (1 - stats.lit / 34)"
            />
          </svg>
          <div class="cq-ring-text"><b>{{ stats.pct }}%</b><small>制霸率</small></div>
        </div>
      </div>

      <div class="cq-score-strip">
        <div class="cq-score-cell"><small>制霸得分</small><b>{{ stats.score }}<em>/170</em></b></div>
        <div class="cq-score-cell"><small>点亮省区</small><b>{{ stats.lit }}<em>/34</em></b></div>
        <div class="cq-score-cell"><small>点亮大区</small><b>{{ stats.regionsTouched }}<em>/7</em></b></div>
      </div>

      <p class="cq-next">{{ nextTip.pre }}<b v-if="nextTip.strong">{{ nextTip.strong }}</b>{{ nextTip.post }}</p>

      <div class="cq-list-head"><h4>七大地理区</h4><span>{{ stats.regionsFull }} / 7 满贯</span></div>
      <div class="cq-regions">
        <div v-for="r in regionRows" :key="r.name" class="cq-region" :class="{ full: r.full }">
          <span class="rname">{{ r.name }}</span>
          <div class="cq-region-track"><div class="cq-region-fill" :style="{ width: r.width }"></div></div>
          <span class="rcount">{{ r.lit }}/{{ r.total }}</span>
        </div>
      </div>

      <div class="cq-list-head"><h4>成就徽章</h4><span>{{ stats.unlocked.length }} / {{ BADGES.length }} 解锁</span></div>
      <div class="cq-badges">
        <div v-for="b in badgeRows" :key="b.key" class="cq-badge" :class="{ on: b.on }" :title="b.desc">
          <i>{{ b.icon }}</i><span>{{ b.name }}</span>
        </div>
      </div>

      <button type="button" class="cq-btn primary" :disabled="reportGenerating" @click="generateReport">
        {{ reportGenerating ? '正在绘制制霸战报…' : '✦ 生成制霸战报' }}
      </button>
    </aside>

    <!-- 悬浮提示 / 轻提示 / 战报预览（挂到 body，避免被弹窗裁剪） -->
    <Teleport to="body">
      <div v-if="hover" class="cq-tip" :style="{ left: hover.x + 'px', top: hover.y + 'px' }">
        <b>{{ hover.title }}</b>{{ hover.meta }}<small>{{ hover.act }}</small>
      </div>
      <div class="cq-toast" :class="{ show: !!toastMsg }">{{ toastMsg }}</div>
      <div v-if="reportOpen" class="cq-report-mask" @mousedown.self="closeReport">
        <div class="cq-report-panel" role="dialog" aria-modal="true" aria-label="制霸战报预览">
          <div class="cq-report-head">
            <div><h3>我的制霸战报</h3><span>1080 × 1500 PNG</span></div>
            <button type="button" class="cq-report-close" aria-label="关闭" @click="closeReport">✕</button>
          </div>
          <div class="cq-report-img-wrap"><img :src="reportUrl" alt="中国制霸战报预览" /></div>
          <div class="cq-report-actions">
            <span class="cq-report-hint">{{ reportMeta }}</span>
            <button type="button" class="cq-report-btn" @click="closeReport">关闭</button>
            <button type="button" class="cq-report-btn primary" @click="downloadReport">⤓ 保存战报 PNG</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.cq {
  --cq-serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", serif;
  --cq-latin: "Cormorant Garamond", "Times New Roman", "Songti SC", serif;
  --cq-mono: ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", monospace;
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
.cq-panel {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 13px 12px 12px;
  min-width: 0;
}
.cq-left { display: flex; flex-direction: column; }
.cq-lead { margin: 0 0 4px; font-size: 12px; line-height: 1.72; color: var(--ink-2); }
.cq-lead b { color: var(--ink); font-weight: 600; }
.cq-sec {
  display: flex; align-items: baseline; justify-content: space-between;
  font-size: 11px; letter-spacing: 0.12em; color: var(--ink-2); margin: 11px 0 7px;
}
.cq-sec small { font-size: 9.5px; letter-spacing: 0.04em; color: var(--ink-soft); }

.cq-brushes { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.cq-brush {
  appearance: none; cursor: pointer; text-align: left; font-family: inherit; color: var(--ink);
  display: flex; align-items: center; gap: 7px; padding: 7px 7px;
  border: 1px solid var(--line-strong); background: var(--surface); border-radius: 10px;
  transition: border-color 0.16s, box-shadow 0.16s, transform 0.14s;
}
.cq-brush:hover { transform: translateY(-1px); border-color: var(--ink-soft); }
.cq-brush.on {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent), 0 7px 14px -10px rgba(180, 90, 40, 0.8);
}
.cq-brush:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.cq-chip {
  width: 18px; height: 18px; border-radius: 5px; flex: none;
  border: 1px solid rgba(0, 0, 0, 0.14); box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.22);
}
.cq-brush.ext .cq-chip {
  background: repeating-linear-gradient(45deg, #e8dec9, #e8dec9 4px, #d5c8ad 4px, #d5c8ad 8px) !important;
}
.cq-brush-text { display: flex; flex-direction: column; min-width: 0; }
.cq-brush-text b { font-family: var(--cq-serif); font-size: 12.5px; font-weight: 700; letter-spacing: 0.05em; line-height: 1.25; }
.cq-brush-text small { font-size: 9px; color: var(--ink-soft); margin-top: 1px; white-space: nowrap; }
.cq-hint { margin: 8px 0 0; font-size: 10.5px; line-height: 1.65; color: var(--ink-soft); }
.cq-hint kbd {
  font-family: var(--cq-mono); font-size: 9px; padding: 1px 4px; border-radius: 4px;
  border: 1px solid var(--line-strong); background: var(--surface); color: var(--ink-2);
}

.cq-quick { display: flex; flex-wrap: wrap; gap: 5px; }
.cq-quick-btn {
  appearance: none; cursor: pointer; font-family: var(--cq-serif); font-size: 11.5px; font-weight: 600;
  letter-spacing: 0.04em; color: var(--ink-2); border: 1px solid var(--line-strong);
  background: var(--surface); border-radius: 999px; padding: 4px 8px 4px 6px;
  display: inline-flex; align-items: center; gap: 4px; transition: all 0.16s;
}
.cq-quick-btn:hover { border-color: var(--ink); color: var(--ink); }
.cq-quick-btn.on { color: var(--ink); border-color: var(--ink-soft); }
.cq-quick-btn i { width: 7px; height: 7px; border-radius: 50%; border: 1px solid rgba(46, 41, 33, 0.22); display: inline-block; }

.cq-actions { margin-top: 12px; display: flex; flex-direction: column; gap: 6px; }
.cq-btn {
  appearance: none; cursor: pointer; font-family: inherit; font-size: 12px; letter-spacing: 0.03em;
  padding: 8px 10px; border-radius: 10px; border: 1px solid var(--line-strong);
  background: var(--surface); color: var(--ink-2);
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  transition: border-color 0.15s, color 0.15s, background 0.15s, filter 0.15s, opacity 0.15s, transform 0.12s;
}
.cq-btn:hover:not(:disabled) { border-color: var(--ink-soft); color: var(--ink); }
.cq-btn:active:not(:disabled) { transform: translateY(1px); }
.cq-btn:disabled { opacity: 0.45; cursor: default; }
.cq-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.cq-btn-block { width: 100%; }
.cq-btn-row { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.cq-btn.primary {
  width: 100%; padding: 11px 12px; font-size: 13px; font-weight: 600; letter-spacing: 0.04em;
  color: #fff8ef; border-color: transparent;
  background: linear-gradient(145deg, var(--accent), var(--accent-strong));
  box-shadow: 0 12px 22px -13px rgba(170, 80, 35, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.24);
}
.cq-btn.primary:hover:not(:disabled) { color: #fff8ef; filter: brightness(1.05); }
.cq-note { margin: 1px 0 0; font-size: 10.5px; line-height: 1.6; color: var(--ink-soft); }

/* ---------- 中间羊皮纸地图 ---------- */
.cq-center { min-width: 0; }
.cq-map-card {
  position: relative; overflow: hidden; color: #2e2921;
  background: linear-gradient(160deg, #f9f4e8 0%, #f3ecdc 100%);
  border: 1px solid rgba(46, 41, 33, 0.16);
  border-radius: 16px; padding: 12px 14px 8px;
  box-shadow: 0 20px 36px -26px rgba(50, 35, 15, 0.62), 0 4px 10px -8px rgba(50, 35, 15, 0.26);
}
.cq-map-card::before {
  content: ""; position: absolute; inset: 6px; border: 1px solid rgba(46, 41, 33, 0.1);
  border-radius: 11px; pointer-events: none;
}
.cq-map-head { display: flex; align-items: flex-end; justify-content: space-between; padding: 2px 8px 0; position: relative; z-index: 1; }
.cq-map-kicker { font-family: var(--cq-mono); font-size: 9px; letter-spacing: 0.18em; color: #c25a2b; }
.cq-map-head h3 { margin: 2px 0 0; font-family: var(--cq-serif); font-size: 22px; font-weight: 900; letter-spacing: 0.1em; line-height: 1.15; color: #2b261f; }
.cq-map-pct { text-align: right; line-height: 1; }
.cq-map-pct span { display: block; font-size: 9px; letter-spacing: 0.14em; color: #9b9080; margin-bottom: 3px; }
.cq-map-pct b { font-family: var(--cq-latin); font-size: 26px; font-weight: 700; color: #2b261f; }
.cq-map-pct b em { font-style: normal; font-family: inherit; font-size: 11px; color: #6b6154; margin-left: 1px; }
.cq-map-wrap { position: relative; }
.cq-svg { display: block; width: 100%; height: auto; user-select: none; touch-action: manipulation; }

.cq-prov {
  stroke: rgba(46, 41, 33, 0.3); stroke-width: 0.9; stroke-linejoin: round; cursor: pointer;
  transition: fill 0.22s ease, stroke 0.18s ease;
}
.cq-prov:hover { stroke: #2b261f; stroke-width: 1.6; }
.cq-prov.visited { stroke: rgba(46, 41, 33, 0.42); }
.cq-prov.flash { animation: cqPulse 0.5s ease-out; }
@keyframes cqPulse {
  0% { filter: brightness(1.5) drop-shadow(0 0 6px rgba(217, 122, 60, 0.85)); }
  100% { filter: brightness(1); }
}
.cq-plabel {
  font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif; font-weight: 600;
  text-anchor: middle; dominant-baseline: central; pointer-events: none;
  transition: fill 0.22s ease; letter-spacing: 0.04em;
}
.cq-plabel.outer { paint-order: stroke; stroke: rgba(248, 243, 233, 0.92); stroke-width: 3px; stroke-linejoin: round; }
.cq-leader { stroke: rgba(46, 41, 33, 0.45); stroke-width: 1; pointer-events: none; }
.cq-hit { fill: transparent; cursor: pointer; }
.cq-sea-bg { fill: #f2ebdb; }
.cq-sea-ctx { fill: #e7ddc8; }
.cq-sea-dash { fill: rgba(78, 66, 50, 0.78); }
.cq-sea-isles { fill: #6e5f49; }
.cq-sea-border { fill: none; stroke: rgba(46, 41, 33, 0.38); stroke-width: 1; }
.cq-sea-label { font-family: var(--cq-serif); font-size: 11px; font-weight: 500; fill: #6b6154; letter-spacing: 0.08em; }
.cq-map-foot {
  display: flex; justify-content: space-between; gap: 8px; padding: 2px 8px;
  font-size: 9px; color: #9b9080; letter-spacing: 0.06em;
}
.cq-map-foot span:last-child { font-family: var(--cq-mono); font-size: 8.5px; white-space: nowrap; }

/* ---------- 右侧结果 ---------- */
.cq-right { display: flex; flex-direction: column; }
.cq-result-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
.cq-result-main { min-width: 0; }
.cq-eyebrow { font-family: var(--cq-latin); font-style: italic; font-size: 12px; color: var(--accent-strong); letter-spacing: 0.04em; }
.cq-title { margin-top: 2px; font-family: var(--cq-serif); font-size: 29px; font-weight: 900; letter-spacing: 0.08em; line-height: 1.2; color: var(--ink); white-space: nowrap; }
.cq-title.max { color: #a8791f; }
:global(html.dark) .cq-title.max { color: #e0b457; }
.cq-sub { margin-top: 4px; font-size: 11px; color: var(--ink-soft); line-height: 1.5; }

.cq-ring-wrap { position: relative; width: 74px; height: 74px; flex: none; }
.cq-ring-wrap svg { width: 74px; height: 74px; transform: rotate(-90deg); }
.cq-ring-bg { fill: none; stroke: var(--line); stroke-width: 6; }
.cq-ring-fg { fill: none; stroke: var(--accent); stroke-width: 6; stroke-linecap: round; transition: stroke-dashoffset 0.5s cubic-bezier(0.2, 0.8, 0.2, 1), stroke 0.3s; }
.cq-ring-fg.full { stroke: #b8892f; }
.cq-ring-text { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; line-height: 1.1; }
.cq-ring-text b { font-family: var(--cq-latin); font-size: 20px; font-weight: 700; color: var(--ink); }
.cq-ring-text small { margin-top: 2px; font-size: 8px; letter-spacing: 0.1em; color: var(--ink-soft); }

.cq-score-strip { display: grid; grid-template-columns: 1.15fr 1fr 1fr; gap: 6px; margin-bottom: 9px; }
.cq-score-cell { border: 1px solid var(--line); background: var(--surface); border-radius: 10px; padding: 7px 8px 6px; min-width: 0; }
.cq-score-cell small { display: block; font-size: 9px; letter-spacing: 0.08em; color: var(--ink-soft); margin-bottom: 2px; white-space: nowrap; }
.cq-score-cell b { font-family: var(--cq-latin); font-size: 22px; font-weight: 700; line-height: 1; color: var(--ink); }
.cq-score-cell b em { font-style: normal; font-family: var(--cq-mono); font-size: 9px; font-weight: 400; color: var(--ink-soft); margin-left: 2px; }
.cq-next {
  margin: 0 0 10px; padding: 6px 9px; border-radius: 9px;
  border: 1px dashed var(--accent); background: var(--accent-soft);
  font-size: 11.5px; line-height: 1.55; color: var(--ink-2);
}
.cq-next b { color: var(--accent-strong); font-weight: 700; }

.cq-list-head { display: flex; align-items: baseline; justify-content: space-between; margin: 0 0 6px; }
.cq-list-head h4 { margin: 0; font-family: var(--cq-serif); font-size: 12.5px; font-weight: 700; letter-spacing: 0.12em; color: var(--ink); }
.cq-list-head span { font-family: var(--cq-latin); font-size: 11px; color: var(--ink-soft); letter-spacing: 0.04em; }

.cq-regions { display: flex; flex-direction: column; gap: 5px; margin-bottom: 10px; }
.cq-region { display: grid; grid-template-columns: 32px 1fr 36px; gap: 7px; align-items: center; font-size: 11px; }
.cq-region .rname { font-family: var(--cq-serif); font-weight: 600; color: var(--ink-2); letter-spacing: 0.03em; }
.cq-region-track { height: 6px; border-radius: 99px; background: var(--line); overflow: hidden; }
.cq-region-fill { height: 100%; border-radius: 99px; background: var(--accent); transition: width 0.45s cubic-bezier(0.2, 0.8, 0.2, 1), background 0.3s; }
.cq-region.full .cq-region-fill { background: #b8892f; }
:global(html.dark) .cq-region.full .cq-region-fill { background: #d9a94a; }
.cq-region .rcount { font-family: var(--cq-mono); font-size: 9.5px; color: var(--ink-soft); text-align: right; }
.cq-region.full .rcount { color: #b8892f; font-weight: 600; }
:global(html.dark) .cq-region.full .rcount { color: #d9a94a; }

.cq-badges { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; margin-bottom: 11px; }
.cq-badge {
  display: flex; align-items: center; gap: 6px; padding: 5px 6px; min-width: 0;
  border-radius: 9px; border: 1px dashed var(--line-strong); background: transparent;
  opacity: 0.48; transition: opacity 0.25s, border-color 0.25s, background 0.25s, box-shadow 0.25s;
}
.cq-badge i {
  width: 20px; height: 20px; border-radius: 5px; flex: none; display: grid; place-items: center;
  font-style: normal; font-family: var(--cq-serif); font-size: 11px; font-weight: 700;
  color: #fff8ee; background: var(--line-strong);
}
.cq-badge span { font-size: 11px; letter-spacing: 0.03em; color: var(--ink-soft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cq-badge.on { opacity: 1; border-style: solid; border-color: var(--accent); background: var(--surface); box-shadow: 0 5px 12px -10px rgba(160, 80, 35, 0.65); }
.cq-badge.on i { background: linear-gradient(145deg, var(--accent), var(--accent-strong)); box-shadow: inset 0 0 0 1px rgba(255, 244, 228, 0.4); }
.cq-badge.on span { color: var(--ink); font-weight: 600; }

/* ---------- 悬浮提示 / 轻提示 ---------- */
.cq-tip {
  position: fixed; z-index: 2400; pointer-events: none; transform: translate(-50%, -118%);
  background: rgba(34, 29, 22, 0.94); color: #f8f1e4; padding: 6px 10px; border-radius: 9px;
  font-size: 11.5px; line-height: 1.5; white-space: nowrap;
  box-shadow: 0 12px 22px -12px rgba(0, 0, 0, 0.7);
}
.cq-tip b { font-family: var(--cq-serif); font-size: 13px; letter-spacing: 0.06em; margin-right: 5px; }
.cq-tip small { display: block; margin-top: 1px; color: rgba(248, 241, 228, 0.68); font-size: 10.5px; }
.cq-toast {
  position: fixed; left: 50%; bottom: 26px; z-index: 2500; transform: translate(-50%, 14px);
  background: rgba(34, 29, 22, 0.92); color: #f8f1e4; padding: 8px 16px; border-radius: 999px;
  font-size: 12px; letter-spacing: 0.05em; opacity: 0; pointer-events: none; white-space: nowrap;
  transition: opacity 0.25s, transform 0.3s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.cq-toast.show { opacity: 1; transform: translate(-50%, 0); }

/* ---------- 战报预览弹窗 ---------- */
.cq-report-mask {
  position: fixed; inset: 0; z-index: 2300; display: flex; align-items: center; justify-content: center; padding: 20px;
  background: rgba(28, 20, 12, 0.66); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
  animation: cqFade 0.2s ease;
}
@keyframes cqFade { from { opacity: 0; } to { opacity: 1; } }
.cq-report-panel {
  background: #f8f2e6; color: #2e2921; border: 1px solid rgba(46, 41, 33, 0.2); border-radius: 18px;
  box-shadow: 0 40px 80px -30px rgba(0, 0, 0, 0.7); padding: 12px 13px 12px;
  max-width: min(92vw, 720px); max-height: 94vh; display: flex; flex-direction: column; gap: 9px;
  animation: cqPop 0.26s cubic-bezier(0.2, 0.85, 0.25, 1.05);
}
@keyframes cqPop { from { opacity: 0; transform: translateY(10px) scale(0.98); } to { opacity: 1; transform: none; } }
.cq-report-head { display: flex; align-items: center; justify-content: space-between; padding: 2px 4px 0; }
.cq-report-head h3 { margin: 0; font-family: var(--cq-serif); font-size: 16px; font-weight: 700; letter-spacing: 0.1em; }
.cq-report-head span { margin-left: 8px; font-family: var(--cq-mono); font-size: 9.5px; color: #8c8170; letter-spacing: 0.06em; }
.cq-report-close {
  appearance: none; cursor: pointer; width: 28px; height: 28px; border-radius: 50%;
  border: 1px solid rgba(46, 41, 33, 0.18); background: rgba(255, 253, 247, 0.75);
  color: #6b6154; font-size: 14px; line-height: 1; display: grid; place-items: center;
}
.cq-report-close:hover { background: #fffaf0; color: #2e2921; }
.cq-report-img-wrap {
  display: flex; align-items: center; justify-content: center; background: #ddd2bd;
  border-radius: 10px; padding: 10px; overflow: hidden; min-height: 0;
}
.cq-report-img-wrap img { display: block; max-width: 100%; max-height: 66vh; width: auto; height: auto; border-radius: 4px; box-shadow: 0 18px 30px -16px rgba(40, 25, 8, 0.65); }
.cq-report-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 0 2px 1px; }
.cq-report-hint { margin-right: auto; font-size: 11px; color: #6b6154; line-height: 1.5; }
.cq-report-btn {
  appearance: none; cursor: pointer; font-family: inherit; font-size: 12.5px; letter-spacing: 0.03em;
  padding: 8px 14px; border-radius: 10px; border: 1px solid rgba(46, 41, 33, 0.18);
  background: rgba(255, 253, 247, 0.8); color: #5b5244; transition: all 0.15s; white-space: nowrap;
}
.cq-report-btn:hover { border-color: rgba(46, 41, 33, 0.4); color: #2e2921; }
.cq-report-btn.primary { border-color: transparent; color: #fff8ef; font-weight: 600; background: linear-gradient(145deg, #d9703f, #c25a2b); box-shadow: 0 10px 20px -12px rgba(170, 80, 35, 0.85); }
.cq-report-btn.primary:hover { color: #fff8ef; filter: brightness(1.05); }

/* ---------- 响应式 ---------- */
@media (max-width: 1080px) {
  .cq { grid-template-columns: 1fr; gap: 12px; padding: 2px 14px 16px; }
  .cq-center { order: -1; }
  .cq-map-card { max-width: 620px; margin: 0 auto; }
}
@media (max-width: 560px) {
  .cq-report-hint { display: none; }
  .cq-report-panel { padding: 10px; }
  .cq-map-head h3 { font-size: 19px; }
  .cq-map-foot { font-size: 8px; }
}
@media (prefers-reduced-motion: reduce) {
  .cq-prov, .cq-ring-fg, .cq-region-fill, .cq-badge { transition: none; }
  .cq-prov.flash { animation: none; }
  .cq-report-mask, .cq-report-panel { animation: none; }
}
</style>
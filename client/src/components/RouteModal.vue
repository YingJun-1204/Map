<script setup>
import { previewUrl, vThumbnail } from '../photos.js';
import { computed, ref, shallowRef } from 'vue';
import RouteWindow from './RouteWindow.vue';
import { categoryMeta, formatDate } from '../utils.js';
import { numberRoute, routeChanges } from '../footprints.js';
import {
  ROUTE_MODES, ROUTE_MODE_ORDER, formatRouteKm, haversineKm, normalizeRouteMode, resolveRouteMode,
} from '../routes.js';

const props = defineProps({
  footprints: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['close', 'save']);

// 父组件数据是倒序（最新在前）；reverse 后即从早到晚的行程顺序
// 保留打开时的版本。其他页面刷新列表时不重置正在编辑的勾选。
const snapshot = props.footprints;
const ordered = snapshot.slice().reverse();
const eligible = ordered.filter(f => f.visitDate && Number.isFinite(f.lat) && Number.isFinite(f.lng));
const selectedIds = shallowRef(new Set(eligible.filter(f => f.inRoute !== false).map(f => f.id)));
const modes = ref(Object.fromEntries(eligible.map(f => [f.id, normalizeRouteMode(f.routeMode)])));
const ranks = computed(() => numberRoute(eligible, selectedIds.value));

const selectedStops = computed(() => eligible.filter((f) => selectedIds.value.has(f.id)));

// 每个终点仅保留最近一个前驱的距离。插站、移除站点时只重算改变的相邻段。
const distances = new Map();
const legs = computed(() => {
  const stops = selectedStops.value;
  const list = [];
  for (let i = 1; i < stops.length; i++) {
    const from = stops[i - 1], to = stops[i];
    let edge = distances.get(to.id);
    if (edge?.from !== from) {
      edge = { from, km: haversineKm(from, to) };
      distances.set(to.id, edge);
    }
    const km = edge.km;
    list.push({
      id: to.id, index: i, from, to, km,
      get rawMode() { return modes.value[to.id]; },
      get mode() { return resolveRouteMode(this.rawMode, km); },
    });
  }
  return list;
});

const totalKm = computed(() => legs.value.reduce((sum, seg) => sum + (Number.isFinite(seg.km) ? seg.km : 0), 0));
const allAuto = computed(() => legs.value.every(seg => seg.rawMode === 'auto'));

function toggle(id) {
  if (props.busy) return;
  const ids = new Set(selectedIds.value);
  if (!ids.delete(id)) ids.add(id);
  selectedIds.value = ids;
}
function selectAll() {
  if (props.busy) return;
  selectedIds.value = new Set(eligible.map((f) => f.id));
}
function clearAll() {
  if (props.busy) return;
  selectedIds.value = new Set();
}
function setMode(id, modeKey) {
  if (props.busy) return;
  modes.value[id] = modeKey;
}
function resetAllAuto() {
  if (props.busy) return;
  const next = { ...modes.value };
  for (const seg of legs.value) next[seg.to.id] = 'auto';
  modes.value = next;
}
function submit() {
  if (props.busy) return;
  emit('save', {
    changes: routeChanges(eligible, selectedIds.value, modes.value),
    count: selectedIds.value.size,
  });
}
</script>

<template>
  <div class="modal-mask route-mask" @click.self="!busy && emit('close')">
    <div class="modal-card route-card" role="dialog" aria-modal="true" aria-labelledby="route-title">
      <div class="modal-head">
        <div>
          <div class="modal-kicker">JOURNEY LINE</div>
          <h2 id="route-title" class="serif">选择连线足迹</h2>
        </div>
        <button type="button" class="icon-btn" title="关闭" aria-label="关闭" :disabled="busy" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </div>

      <div class="modal-body route-body">
        <p class="route-desc">勾选想连起来的足迹，它们会按访问日期从早到晚依次相连；右侧可以为每一段选择飞机、火车、自驾或轮渡，留作自动时会按距离推荐。</p>

        <div class="route-grid">
          <section class="route-col route-col-list" aria-label="选择参与连线的足迹">
            <div class="route-summary">
              <div class="route-count">
                已选 <strong>{{ selectedIds.size }}</strong> / {{ footprints.length }} 站
              </div>
              <div class="route-bulk">
                <button type="button" class="route-link" :disabled="busy || selectedIds.size === footprints.length" @click="selectAll">全选</button>
                <span aria-hidden="true">·</span>
                <button type="button" class="route-link" :disabled="busy || !selectedIds.size" @click="clearAll">清空</button>
              </div>
            </div>

            <RouteWindow v-if="ordered.length" class="route-list" :rows="ordered" :step="66" v-slot="{ item: fp }">
              <label
                class="route-item"
                :class="{ active: selectedIds.has(fp.id), busy }"
              >
                <input
                  type="checkbox"
                  class="route-item-input"
                  :checked="selectedIds.has(fp.id)"
                  :disabled="busy"
                  @change="toggle(fp.id)"
                />
                <span class="route-check" aria-hidden="true">
                  <svg v-if="selectedIds.has(fp.id)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                </span>
                <span class="route-order" aria-hidden="true">{{ ranks.get(fp.id) || '·' }}</span>
                <span class="route-thumb" :style="{ background: previewUrl(fp.photos?.[0]) ? undefined : categoryMeta(fp.category).color + '1f' }">
                  <img v-if="previewUrl(fp.photos?.[0])" v-thumbnail="previewUrl(fp.photos[0])" alt="" loading="lazy" />
                  <span v-else>{{ categoryMeta(fp.category).emoji }}</span>
                </span>
                <span class="route-info">
                  <strong>{{ fp.title }}</strong>
                  <small>{{ formatDate(fp.visitDate) }}<template v-if="fp.city || fp.province"> · {{ fp.city || fp.province }}</template></small>
                </span>
                <span class="route-state">{{ selectedIds.has(fp.id) ? '连线中' : '不连线' }}</span>
              </label>
            </RouteWindow>
            <div v-else class="route-empty">还没有足迹，点亮第一站后再来安排连线吧。</div>
          </section>

          <section class="route-col route-col-legs" aria-label="每一段行程的交通方式">
            <div class="route-legs-head">
              <div>
                <strong>行程路段</strong>
                <small v-if="legs.length">共 {{ legs.length }} 段 · 约 {{ formatRouteKm(totalKm) }}</small>
                <small v-else>按日期从早到晚相邻成段</small>
              </div>
              <button type="button" class="route-link" :disabled="busy || !legs.length || allAuto" @click="resetAllAuto">全部自动</button>
            </div>

            <RouteWindow v-if="legs.length" class="route-legs" :rows="legs" :step="88" v-slot="{ item: seg }">
              <div class="route-leg">
                <div class="route-leg-top">
                  <span class="route-leg-index">{{ seg.index }}</span>
                  <span class="route-leg-title" :title="`${seg.from.title} → ${seg.to.title}`">
                    {{ seg.from.title }} <i aria-hidden="true">→</i> {{ seg.to.title }}
                  </span>
                  <span class="route-leg-km">{{ formatRouteKm(seg.km) }}</span>
                </div>
                <div class="route-leg-bottom">
                  <span class="route-leg-tag" :class="{ manual: seg.rawMode !== 'auto' }">
                    {{ seg.rawMode === 'auto' ? '自动推荐' : '手动指定' }} · {{ ROUTE_MODES[seg.mode].label }}
                  </span>
                  <div class="route-modes" role="group" :aria-label="`${seg.from.title} 到 ${seg.to.title} 的交通方式`">
                    <button
                      v-for="key in ROUTE_MODE_ORDER"
                      :key="key"
                      type="button"
                      class="route-mode"
                      :class="[`mode-${key}`, { active: seg.mode === key, auto: seg.mode === key && seg.rawMode === 'auto' }]"
                      :title="ROUTE_MODES[key].title"
                      :aria-label="ROUTE_MODES[key].label"
                      :aria-pressed="seg.mode === key"
                      :disabled="busy"
                      @click="setMode(seg.to.id, key)"
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="ROUTE_MODES[key].iconPath" fill="currentColor" /></svg>
                    </button>
                  </div>
                </div>
              </div>
            </RouteWindow>
            <div v-else class="route-legs-empty">
              <span>勾选至少 2 站后，这里会按日期列出每一段行程，你可以逐段切换飞机、火车、自驾或轮渡。</span>
            </div>
          </section>
        </div>
      </div>

      <div class="modal-foot">
        <button type="button" class="btn ghost" :disabled="busy" @click="emit('close')">取消</button>
        <button type="button" class="btn primary" :disabled="busy" @click="submit">{{ busy ? '保存中…' : '保存连线' }}</button>
      </div>
    </div>
  </div>
</template>
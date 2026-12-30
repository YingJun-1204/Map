<script setup>
import { previewUrl, vThumbnail } from '../photos.js';
import { computed, ref, watch } from 'vue';
import { CATEGORIES, categoryMeta, formatDate, yearOf } from '../utils.js';

const props = defineProps({
  bookName: String,
  bookId: Number,
  open: { type: Boolean, default: false },
  footprints: { type: Array, default: () => [] },
  selectedId: { type: Number, default: null },
  filters: { type: Object, required: true },
  years: { type: Array, default: () => [] },
  totalCount: { type: Number, default: 0 },
});
const emit = defineEmits(['close', 'select', 'year', 'category']);

const managing = ref(false);
watch([() => props.open, () => props.bookId], () => { managing.value = false; });

const isFiltered = computed(() => props.filters.year !== 'all' || props.filters.category !== 'all');

const grouped = computed(() => {
  const groups = [];
  const map = new Map();
  for (const fp of props.footprints) {
    const y = yearOf(fp.visitDate);
    if (!map.has(y)) {
      map.set(y, { year: y, items: [] });
      groups.push(map.get(y));
    }
    map.get(y).items.push(fp);
  }
  return groups;
});
// 大册筛选会与地图在同一轮更新。仅挂载滚动区和上下缓冲区中的卡片。
const list = ref(null);
const scroll = ref(0);
const height = ref(900);
const virtual = computed(() => props.footprints.length >= 500);
watch(list, (el, _, onCleanup) => {
  if (!el) return;
  scroll.value = el.scrollTop;
  const observer = new ResizeObserver(() => { height.value = el.clientHeight; });
  observer.observe(el);
  onCleanup(() => observer.disconnect());
});
watch([() => props.filters.year, () => props.filters.category, () => props.bookId], () => {
  scroll.value = 0;
  if (list.value) list.value.scrollTop = 0;
});

const layout = computed(() => {
  let top = 0;
  return grouped.value.map(group => {
    const start = top;
    top += 46;
    const offsets = [top];
    for (const fp of group.items) {
      top += fp.notes ? 112 : 86;
      offsets.push(top);
    }
    return {group, start, end: top, offsets};
  });
});
function lowerBound(offsets, value) {
  let lo = 0, hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const visibleGroups = computed(() => {
  if (!virtual.value) return grouped.value;
  const lo = scroll.value - 640, hi = scroll.value + height.value + 640;
  const result = [];
  for (const {group, start, end, offsets} of layout.value) {
    if (start > hi) break;
    if (end < lo) continue;
    const first = Math.max(0, lowerBound(offsets, lo) - 1);
    const last = lowerBound(offsets, hi);
    result.push({
      year: group.year, count: group.items.length, items: group.items.slice(first, last),
      style: {top: start + 'px'}, gap: offsets[first] - offsets[0],
    });
  }
  return result;
});
</script>

<template>
  <transition name="slide-left" appear>
    <aside v-if="open" class="panel timeline-panel" aria-label="足迹册">
      <header class="panel-head">
        <div>
          <h2 class="serif" :title="bookName">{{ bookName || '足迹册' }}</h2>
          <p class="panel-sub">{{ isFiltered ? `筛选出 ${footprints.length} 站 / 共 ${totalCount} 站` : `共 ${totalCount} 站 · 按时间倒序` }}</p>
        </div>
        <button v-if="bookName" type="button" class="btn ghost manage-books" :aria-expanded="managing"
          @click="managing = !managing">{{ managing ? '收起管理' : '足迹册管理' }}</button>
        <button type="button" class="icon-btn" title="收起足迹册" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>

      <section v-if="managing" class="web-books" aria-label="足迹册管理">
        <slot name="books" />
      </section>
      <div v-else class="tl-filters">
        <div class="chip-row">
          <button type="button" class="f-chip" :class="{ active: filters.year === 'all' }" @click="emit('year', 'all')">全部年份</button>
          <button
            v-for="y in years"
            :key="y"
            type="button"
            class="f-chip"
            :class="{ active: filters.year === y }"
            @click="emit('year', y)"
          >{{ y }}</button>
        </div>
        <div class="chip-row">
          <button type="button" class="f-chip" :class="{ active: filters.category === 'all' }" @click="emit('category', 'all')">全部类型</button>
          <button
            v-for="c in CATEGORIES"
            :key="c.key"
            type="button"
            class="f-chip"
            :class="{ active: filters.category === c.key }"
            @click="emit('category', c.key)"
          >{{ c.emoji }} {{ c.label || c.key }}</button>
        </div>
      </div>

      <div ref="list" class="tl-list" @scroll.passive="scroll = $event.target.scrollTop">
        <div v-if="!footprints.length" class="tl-empty">
          <div class="tl-empty-icon">🧭</div>
          <p v-if="isFiltered">这个筛选条件下还没有足迹<br />换个年份或类型看看</p>
          <p v-else>足迹册还是空的<br />点击地图右下角的 ＋ 开始记录第一站</p>
        </div>

        <div :class="{ 'tl-window': virtual }" :style="virtual ? {height: layout.at(-1).end + 'px'} : null">
        <section v-for="group in visibleGroups" :key="group.year" class="tl-group" :style="group.style">
          <div class="tl-year">
            <span class="serif">{{ group.year }}</span>
            <span class="tl-year-count">{{ group.count ?? group.items.length }} 站</span>
            <i class="tl-year-line"></i>
          </div>
          <div v-if="group.gap" :style="{height: group.gap + 'px'}" aria-hidden="true"></div>
          <button
            v-for="fp in group.items"
            :key="fp.id"
            type="button"
            class="tl-card"
            :class="{ active: fp.id === selectedId, noted: !!fp.notes }"
            @click="emit('select', fp.id)"
          >
            <span class="tl-thumb">
              <img v-if="previewUrl(fp.photos?.[0])" v-thumbnail="previewUrl(fp.photos[0])" alt="" loading="lazy" decoding="async" />
              <span v-else class="tl-thumb-emoji" :style="{ background: categoryMeta(fp.category).color }">{{ categoryMeta(fp.category).emoji }}</span>
            </span>
            <span class="tl-info">
              <span class="tl-title serif">{{ fp.title }}</span>
              <span class="tl-sub">
                {{ formatDate(fp.visitDate) }}<template v-if="fp.city || fp.province"> · {{ fp.city || fp.province }}</template>
              </span>
              <span v-if="fp.notes" class="tl-note">{{ fp.notes }}</span>
            </span>
          </button>
        </section>
        </div>
      </div>
    </aside>
  </transition>
</template>

<style scoped>
.tl-window { position: relative; overflow-anchor: none; }
.tl-window .tl-group { position: absolute; left: 0; right: 0; margin: 0; }
.tl-window .tl-year { height: 46px; padding-top: 16px; }
.tl-window .tl-card { height: 82px; content-visibility: visible; }
.tl-window .tl-card.noted { height: 108px; }
.tl-window .tl-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>

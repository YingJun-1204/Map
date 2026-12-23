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

      <div class="tl-list">
        <div v-if="!footprints.length" class="tl-empty">
          <div class="tl-empty-icon">🧭</div>
          <p v-if="isFiltered">这个筛选条件下还没有足迹<br />换个年份或类型看看</p>
          <p v-else>足迹册还是空的<br />点击地图右下角的 ＋ 开始记录第一站</p>
        </div>

        <section v-for="group in grouped" :key="group.year" class="tl-group">
          <div class="tl-year">
            <span class="serif">{{ group.year }}</span>
            <span class="tl-year-count">{{ group.items.length }} 站</span>
            <i class="tl-year-line"></i>
          </div>
          <button
            v-for="fp in group.items"
            :key="fp.id"
            type="button"
            class="tl-card"
            :class="{ active: fp.id === selectedId }"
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
    </aside>
  </transition>
</template>

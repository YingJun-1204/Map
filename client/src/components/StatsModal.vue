<script setup>
import { computed } from 'vue';
import { CATEGORIES } from '../utils.js';

const props = defineProps({
  footprints: { type: Array, default: () => [] },
});
const emit = defineEmits(['close']);

const stats = computed(() => {
  const fps = props.footprints || [];
  const photoCount = fps.reduce((n, f) => n + (f.photos?.length || 0), 0);
  const cities = new Set(fps.map((f) => (f.city || f.province || '').trim()).filter(Boolean));
  const provinces = new Set(fps.map((f) => (f.province || '').trim()).filter(Boolean));

  const byYearMap = new Map();
  for (const f of fps) {
    const y = f.visitDate ? f.visitDate.slice(0, 4) : '';
    if (y) byYearMap.set(y, (byYearMap.get(y) || 0) + 1);
  }
  const byYear = [...byYearMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([year, count]) => ({ year, count }));
  const maxYear = Math.max(1, ...byYear.map((y) => y.count));

  const catCount = new Map();
  for (const f of fps) catCount.set(f.category, (catCount.get(f.category) || 0) + 1);
  const byCat = CATEGORIES
    .map((c) => ({ ...c, count: catCount.get(c.key) || 0 }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count);
  const maxCat = Math.max(1, ...byCat.map((c) => c.count));

  const dates = fps.map((f) => f.visitDate).filter(Boolean).sort();
  const span = dates.length ? `${dates[0].slice(0, 4)} – ${dates[dates.length - 1].slice(0, 4)}` : '—';

  return { total: fps.length, photoCount, cityCount: cities.size, provinceCount: provinces.size, byYear, maxYear, byCat, maxCat, span };
});
</script>

<template>
  <div class="modal-mask" @mousedown.self="emit('close')">
    <div class="modal-card stats-card" role="dialog" aria-modal="true">
      <header class="modal-head">
        <div>
          <span class="modal-kicker">TRAVEL STATS</span>
          <h2 class="serif">旅行统计</h2>
        </div>
        <button type="button" class="icon-btn" title="关闭" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>

      <div class="modal-body">
        <div v-if="!stats.total" class="stats-empty">
          <div class="tl-empty-icon">📊</div>
          <p>还没有足迹数据<br />记录几站之后，再来看看你的旅行版图</p>
        </div>

        <template v-else>
          <p class="stats-lead serif">你已经在地图上留下 <b>{{ stats.total }}</b> 站足迹，跨越 <b>{{ stats.span }}</b></p>

          <div class="stat-grid">
            <div class="stat-tile"><span class="stat-num serif">{{ stats.total }}</span><span class="stat-label">足迹总数</span></div>
            <div class="stat-tile"><span class="stat-num serif">{{ stats.cityCount }}</span><span class="stat-label">到访城市</span></div>
            <div class="stat-tile"><span class="stat-num serif">{{ stats.provinceCount }}</span><span class="stat-label">到访省份</span></div>
            <div class="stat-tile"><span class="stat-num serif">{{ stats.photoCount }}</span><span class="stat-label">照片</span></div>
          </div>

          <section v-if="stats.byYear.length" class="chart-block">
            <h3 class="chart-title">按年份</h3>
            <div class="year-chart">
              <div v-for="y in stats.byYear" :key="y.year" class="year-col">
                <span class="year-val">{{ y.count }}</span>
                <div class="year-track">
                  <div class="year-bar" :style="{ height: Math.max(8, (y.count / stats.maxYear) * 100) + '%' }"></div>
                </div>
                <span class="year-name">{{ y.year }}</span>
              </div>
            </div>
          </section>

          <section v-if="stats.byCat.length" class="chart-block">
            <h3 class="chart-title">按类型 <em>按足迹条数统计，同一城市多次记录会分别计数</em></h3>
            <div class="cat-chart">
              <div v-for="c in stats.byCat" :key="c.key" class="cat-row">
                <span class="cat-row-name">{{ c.emoji }} {{ c.label || c.key }}</span>
                <div class="cat-track"><div class="cat-bar" :style="{ width: (c.count / stats.maxCat) * 100 + '%', background: c.color }"></div></div>
                <span class="cat-row-val">{{ c.count }}</span>
              </div>
            </div>
          </section>
        </template>
      </div>
    </div>
  </div>
</template>
<script setup>
import { computed, defineAsyncComponent, h, ref } from 'vue';
import { CATEGORIES } from '../utils.js';

const GlobeBadge = defineAsyncComponent(() => import('./GlobeBadge.vue'));

const props = defineProps({
  atlas: Object,
  footprints: { type: Array, default: () => [] },
});
const emit = defineEmits(['close']);

// 行迹图志（省级地图数据 + 海报绘制）体积较大，按需拆包：打开统计时不加载，悬停入口或点击时再取
const loadAtlas = () => import('./TravelAtlas.vue');
let atlasPrefetched = false;
function prefetchAtlas() {
  if (atlasPrefetched) return;
  atlasPrefetched = true;
  loadAtlas().catch(() => { atlasPrefetched = false; });
}
const AtlasLoading = {
  name: 'AtlasLoading',
  render: () => h('div', { class: 'atlas-loading' }, [h('i', { 'aria-hidden': 'true' }), '正在展开羊皮纸地图…']),
};
const TravelAtlas = defineAsyncComponent({
  loader: loadAtlas,
  loadingComponent: AtlasLoading,
  delay: 0,
});

// 同一弹窗内的三个视图：旅行统计 / 足迹徽章 / 行迹图志
const badgeOpen = ref(false);
const atlasOpen = ref(false);
function openBadge() {
  badgeOpen.value = true;
  atlasOpen.value = false;
}
function openAtlas() {
  atlasOpen.value = true;
  badgeOpen.value = false;
}
function backToStats() {
  badgeOpen.value = false;
  atlasOpen.value = false;
}

const stats = computed(() => {
  const fps = props.footprints || [];
  let photoCount = 0;
  const cities = new Set(), provinces = new Set();
  const byYearMap = new Map(), catCount = new Map();
  let first = '', last = '';
  for (const f of fps) {
    photoCount += f.photoCount ?? f.photos?.length ?? 0;
    const city = (f.city || f.province || '').trim();
    const province = (f.province || '').trim();
    if (city) cities.add(city);
    if (province) provinces.add(province);
    catCount.set(f.category, (catCount.get(f.category) || 0) + 1);
    if (!f.visitDate) continue;
    const y = f.visitDate.slice(0, 4);
    byYearMap.set(y, (byYearMap.get(y) || 0) + 1);
    if (!first || f.visitDate < first) first = f.visitDate;
    if (f.visitDate > last) last = f.visitDate;
  }
  const byYear = [...byYearMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([year, count]) => ({ year, count }));
  const maxYear = Math.max(1, ...byYear.map((y) => y.count));

  const byCat = CATEGORIES
    .map((c) => ({ ...c, count: catCount.get(c.key) || 0 }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count);
  const maxCat = Math.max(1, ...byCat.map((c) => c.count));

  const span = first ? first.slice(0, 4) + ' – ' + last.slice(0, 4) : '—';

  return { total: fps.length, photoCount, cityCount: cities.size, provinceCount: provinces.size, byYear, maxYear, byCat, maxCat, span };
});

const medalLevel = computed(() => {
  if (stats.value.total >= 18) return 3;
  if (stats.value.total >= 8) return 2;
  return 1;
});
</script>

<template>
  <div class="modal-mask" @mousedown.self="emit('close')">
    <div class="modal-card stats-card" :class="{ 'atlas-card': atlasOpen }" role="dialog" aria-modal="true">
      <header class="modal-head">
        <div>
          <span class="modal-kicker">{{ atlasOpen ? 'TRAVEL ATLAS' : badgeOpen ? 'FOOTPRINT BADGE' : 'TRAVEL STATS' }}</span>
          <h2 class="serif">{{ atlasOpen ? '行迹图志' : badgeOpen ? '足迹徽章' : '旅行统计' }}</h2>
        </div>
        <div class="stats-head-actions">
          <button
            v-if="!badgeOpen && !atlasOpen && stats.total"
            type="button"
            class="medal-entry"
            :data-level="medalLevel"
            title="足迹徽章"
            aria-label="查看足迹徽章"
            @click="openBadge"
          >
            <svg viewBox="0 0 40 44" aria-hidden="true">
              <defs>
                <linearGradient id="medalRim" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stop-color="var(--m1)" />
                  <stop offset=".42" stop-color="var(--m2)" />
                  <stop offset=".7" stop-color="var(--m3)" />
                  <stop offset="1" stop-color="var(--m1)" />
                </linearGradient>
              </defs>
              <path d="M11 1h7l5 12-6.6 2.6z" fill="var(--rib1)" />
              <path d="M29 1h-7l-5 12 6.6 2.6z" fill="var(--rib2)" />
              <path d="M11 1h7l1.6 3.9H9.4z" fill="rgba(255,255,255,.22)" />
              <circle cx="20" cy="28" r="14" fill="url(#medalRim)" />
              <circle cx="20" cy="28" r="11" fill="#0d1b25" />
              <g fill="#f0d8ac">
                <circle cx="15.4" cy="23.4" r="1.25" /><circle cx="17.9" cy="22.1" r="1.1" /><circle cx="20.3" cy="23" r="1.15" />
                <circle cx="22.9" cy="24.3" r="1.1" /><circle cx="24.9" cy="26.6" r="1" /><circle cx="18.4" cy="25.6" r="1.15" />
                <circle cx="21" cy="26.8" r="1.05" /><circle cx="14.5" cy="26.4" r="1.05" /><circle cx="17.2" cy="28.9" r="1.15" />
                <circle cx="23" cy="29.2" r="1.05" /><circle cx="25.4" cy="30.8" r=".95" /><circle cx="20.8" cy="31.5" r="1.05" />
                <circle cx="16.2" cy="32.2" r="1" /><circle cx="26" cy="34" r=".85" /><circle cx="21.5" cy="35.2" r=".85" />
              </g>
              <circle cx="21" cy="27.4" r="4" fill="none" stroke="rgba(255,160,96,.6)" stroke-width="1" />
              <circle cx="21" cy="27.4" r="1.9" fill="#ff9a5a" />
              <circle cx="20.4" cy="26.9" r=".65" fill="#fff4e4" />
              <circle cx="20" cy="28" r="14" fill="none" stroke="rgba(255,255,255,.42)" stroke-width=".8" />
            </svg>
          </button>
          <button
            v-if="!atlasOpen"
            type="button"
            class="atlas-entry" :disabled="!atlas"
            title="行迹图志"
            aria-label="打开行迹图志"
            @pointerenter="prefetchAtlas"
            @focus="prefetchAtlas"
            @touchstart.passive="prefetchAtlas"
            @click="openAtlas"
          >
            <!-- 羊皮纸折页地图 + 航线与定位针 -->
            <svg viewBox="0 0 44 44" aria-hidden="true">
              <defs>
                <linearGradient id="cqEntryPaper" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stop-color="#fbf0d4" />
                  <stop offset=".55" stop-color="#eed9ab" />
                  <stop offset="1" stop-color="#d6b780" />
                </linearGradient>
                <linearGradient id="cqEntryPin" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stop-color="#e78450" />
                  <stop offset="1" stop-color="#b84a22" />
                </linearGradient>
              </defs>
              <path d="M5.5 11.5 15.8 8l12.4 3.3L38.5 8v24.5L28.2 36 15.8 32.7 5.5 36z" fill="url(#cqEntryPaper)" stroke="#7c5a32" stroke-width="1.5" stroke-linejoin="round" />
              <path d="M28.2 11.3 38.5 8v24.5L28.2 36z" fill="rgba(122,86,42,.16)" />
              <path d="M15.8 8v24.7M28.2 11.3V36" fill="none" stroke="#7c5a32" stroke-width="1.1" opacity=".62" />
              <path d="M10 28.5c2.6-2.2 4.6-3.3 7-6.2 2-2.4 3.6-3.3 5.5-2.6 1.6.6 2.3 2.6 4.2 2.2 2-.4 3.4-2.5 5.4-5.6" fill="none" stroke="#b95a2c" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="2.6 2.4" />
              <circle cx="10.2" cy="28.4" r="1.5" fill="#8f4a26" />
              <path d="M32.2 16.2c-2.2 0-4 1.8-4 4 0 2.9 4 6.4 4 6.4s4-3.5 4-6.4c0-2.2-1.8-4-4-4z" fill="url(#cqEntryPin)" stroke="#fff6e4" stroke-width="1" />
              <circle cx="32.2" cy="20.2" r="1.4" fill="#fff6e4" />
              <path d="M11.2 13.2l1.3 2.6 2.6 1.3-2.6 1.3-1.3 2.6-1.3-2.6-2.6-1.3 2.6-1.3z" fill="#8a6a3c" opacity=".72" />
            </svg>
          </button>
          <button v-if="badgeOpen || atlasOpen" type="button" class="icon-btn" title="返回统计" @click="backToStats">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <button type="button" class="icon-btn" title="关闭" @click="emit('close')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
      </header>

      <TravelAtlas v-if="atlasOpen && atlas" :store="atlas" :footprints="footprints" />

      <div v-else-if="badgeOpen" class="badge-showcase">
        <GlobeBadge :footprints="footprints" />
        <p class="badge-hint">拖动中间的地球可以转动</p>
      </div>

      <div v-else class="modal-body">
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

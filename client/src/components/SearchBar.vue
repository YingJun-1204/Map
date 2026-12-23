<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '../api.js';

const props = defineProps({
  provider: { type: String, default: 'photon' },
});
const emit = defineEmits(['select']);

const rootEl = ref(null);
const q = ref('');
const results = ref([]);
const loading = ref(false);
const error = ref('');
const open = ref(false);
const activeIndex = ref(-1);

let timer = null;
let controller = null;
let seq = 0;

const providerLabel = computed(() => (props.provider === 'amap' ? '高德地图' : 'OpenStreetMap'));

const hint = computed(() => {
  if (error.value) return error.value;
  if (loading.value && !results.value.length) return '正在搜索…';
  if (q.value && !results.value.length && !loading.value) return `没有找到「${q.value}」相关的地点`;
  return '';
});

function resultSubtitle(r) {
  const parts = [];
  for (const v of [r.province, r.city, r.address]) {
    const t = String(v || '').trim();
    if (t && !parts.includes(t)) parts.push(t);
  }
  return parts.join(' · ') || '—';
}

async function runSearch(keyword) {
  const mySeq = ++seq;
  if (controller) controller.abort();
  if (!keyword) {
    results.value = [];
    loading.value = false;
    error.value = '';
    return;
  }
  controller = new AbortController();
  loading.value = true;
  error.value = '';
  try {
    const data = await api.search(keyword, controller.signal);
    if (mySeq !== seq) return;
    results.value = data.results || [];
    activeIndex.value = results.value.length ? 0 : -1;
  } catch (err) {
    if (err?.name === 'AbortError' || mySeq !== seq) return;
    results.value = [];
    error.value = err.message || '搜索服务暂时不可用';
  } finally {
    if (mySeq === seq) loading.value = false;
  }
}

watch(q, (val) => {
  clearTimeout(timer);
  error.value = '';
  // 关键词变化后立即作废旧结果与旧请求，避免在防抖等待期间回车/点击误选上一个关键词的地点
  seq += 1;
  controller?.abort();
  activeIndex.value = -1;
  const keyword = val.trim();
  results.value = [];
  loading.value = Boolean(keyword);
  timer = setTimeout(() => {
    runSearch(keyword);
  }, 320);
});

function move(delta) {
  if (!results.value.length) return;
  activeIndex.value = (activeIndex.value + delta + results.value.length) % results.value.length;
}

function pick(r) {
  if (!r) return;
  clearTimeout(timer);
  emit('select', r);
  open.value = false;
}

function choose(index) {
  if (index >= 0 && results.value[index]) pick(results.value[index]);
  else if (q.value.trim()) {
    clearTimeout(timer);
    runSearch(q.value.trim());
  }
}

function clear() {
  q.value = '';
  results.value = [];
  error.value = '';
  activeIndex.value = -1;
  open.value = true;
}

function onDocPointerDown(e) {
  if (rootEl.value && !rootEl.value.contains(e.target)) open.value = false;
}

onMounted(() => document.addEventListener('pointerdown', onDocPointerDown));
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown);
  clearTimeout(timer);
  controller?.abort();
});
</script>

<template>
  <div ref="rootEl" class="searchbar glass">
    <span class="search-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" /></svg>
    </span>
    <input
      v-model="q"
      type="text"
      maxlength="60"
      autocomplete="off"
      spellcheck="false"
      placeholder="搜索地点、城市或景点…"
      aria-label="搜索地点"
      @focus="open = true"
      @keydown.down.prevent="move(1)"
      @keydown.up.prevent="move(-1)"
      @keydown.enter.prevent="choose(activeIndex)"
      @keydown.esc="open = false"
    />
    <button v-if="q" type="button" class="search-clear" title="清空" @click="clear">×</button>

    <transition name="drop">
      <div v-if="open && (q || results.length)" class="search-drop">
        <div v-if="hint" class="search-state" :class="{ error }">{{ hint }}</div>
        <button
          v-for="(r, i) in results"
          :key="r.id"
          type="button"
          class="search-item"
          :class="{ active: i === activeIndex }"
          @mouseenter="activeIndex = i"
          @click="pick(r)"
        >
          <span class="si-badge" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="2.6" /></svg>
          </span>
          <span class="si-main">
            <span class="si-name">{{ r.name }}</span>
            <span class="si-addr">{{ resultSubtitle(r) }}</span>
          </span>
          <span v-if="r.type" class="si-type">{{ r.type.split(' · ')[0] }}</span>
        </button>
        <div class="search-foot">
          <span>数据来自 {{ providerLabel }}</span>
          <span>选不中？按 + 直接在地图上选点</span>
        </div>
      </div>
    </transition>
  </div>
</template>
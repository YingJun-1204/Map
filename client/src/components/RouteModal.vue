<script setup>
import { previewUrl, vThumbnail } from '../photos.js';
import { computed, ref, watch } from 'vue';
import { categoryMeta, formatDate } from '../utils.js';
import { numberRoute } from '../footprints.js';

const props = defineProps({
  footprints: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['close', 'save']);

const ordered = computed(() => props.footprints.slice().reverse());
const selectedIds = ref(new Set());
const ranks = computed(() => numberRoute(ordered.value, selectedIds.value));

watch(() => props.footprints, (list) => {
  selectedIds.value = new Set(list.filter((f) => f.inRoute !== false).map((f) => f.id));
}, { immediate: true });

function toggle(id) {
  if (props.busy) return;
  const ids = selectedIds.value;
  if (!ids.delete(id)) ids.add(id);
}
function selectAll() {
  if (props.busy) return;
  selectedIds.value = new Set(props.footprints.map((f) => f.id));
}
function clearAll() {
  if (props.busy) return;
  selectedIds.value = new Set();
}
function submit() {
  if (props.busy) return;
  emit('save', [...ranks.value.keys()]);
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
        <p class="route-desc">勾选想连起来的足迹，它们会按访问日期从早到晚依次相连；至少选择 2 站才会在地图上显示连线。</p>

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

        <div v-if="ordered.length" class="route-list">
          <label
            v-for="fp in ordered"
            :key="fp.id"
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
        </div>
        <div v-else class="route-empty">还没有足迹，点亮第一站后再来安排连线吧。</div>
      </div>

      <div class="modal-foot">
        <button type="button" class="btn ghost" :disabled="busy" @click="emit('close')">取消</button>
        <button type="button" class="btn primary" :disabled="busy" @click="submit">{{ busy ? '保存中…' : '保存连线' }}</button>
      </div>
    </div>
  </div>
</template>

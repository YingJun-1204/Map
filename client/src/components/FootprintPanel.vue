<script setup>
import ProgressivePhoto from './ProgressivePhoto.vue';
import { previewUrl, vThumbnail } from '../photos.js';
import { computed, ref, watch, nextTick } from 'vue';
import { categoryMeta, formatDate, locationLine } from '../utils.js';

const props = defineProps({
  footprint: { type: Object, default: null },
  routeBusy: { type: Boolean, default: false },
});
const emit = defineEmits(['sheet-height','close', 'edit', 'delete', 'photo', 'toggle-route']);

const confirming = ref(false);
const sheet = ref(null);
const expanded = ref(false);
let startY=0;
function dragStart(e) {
  startY=e.clientY;
  e.currentTarget.setPointerCapture(e.pointerId);
}
function dragEnd(e) {
  const dy=e.clientY-startY;
  if (dy>85 && !expanded.value) emit('close');
  else expanded.value=Math.abs(dy)<10 ? !expanded.value : dy<0;
}
watch([expanded,()=>props.footprint?.id],async ([,id],prev,onCleanup)=>{
  if (!id) { expanded.value=false;return; }
  await nextTick();
  if (!sheet.value || innerWidth>720) return;
  const align=()=>emit('sheet-height',sheet.value?.offsetHeight||0);
  const timer=setTimeout(align,prev?.[1]===id?280:980);
  onCleanup(()=>clearTimeout(timer));
},{immediate:true});

const meta = computed(() => categoryMeta(props.footprint?.category));
const cover = computed(() => props.footprint?.photos?.[0]?.url || '');
const where = computed(() => locationLine(props.footprint));
const inRoute = computed(() => props.footprint?.inRoute !== false);

watch(() => props.footprint?.id, () => { confirming.value = false; });
</script>

<template>
  <transition name="slide-right" appear>
    <aside v-if="footprint" ref="sheet" class="panel detail-panel" :class="{expanded}" :aria-label="footprint.title">
      <button class="sheet-handle" type="button" :aria-label="expanded?'收起详情':'展开详情'" :aria-expanded="expanded" @pointerdown="dragStart" @pointerup="dragEnd" @click="!$event.detail && (expanded=!expanded)"><i></i></button>
      <div class="detail-hero" :class="{ 'no-photo': !cover }">
        <ProgressivePhoto v-if="cover" :key="cover" :photo="footprint.photos[0]" :alt="footprint.title" title="查看大图" @click="emit('photo', 0)" />
        <div v-else class="detail-hero-fallback" :style="{ background: meta.color }"><span>{{ meta.emoji }}</span></div>
        <div class="detail-hero-shade"></div>
        <button type="button" class="icon-btn detail-close" title="关闭" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
        <div class="detail-hero-text">
          <span class="detail-cat">{{ meta.emoji }} {{ meta.label || footprint.category }}</span>
          <h2 class="serif">{{ footprint.title }}</h2>
        </div>
      </div>

      <div class="detail-body">
        <div class="detail-meta">
          <div class="dm-row">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M8 3v4M16 3v4M3 10h18" /></svg>
            <span>{{ formatDate(footprint.visitDate) }}</span>
          </div>
          <div v-if="where" class="dm-row">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="2.6" /></svg>
            <span>{{ where }}</span>
          </div>
          <div class="dm-row">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg>
            <span>{{ footprint.lng.toFixed(5) }}, {{ footprint.lat.toFixed(5) }} <em class="coord-tag">GCJ-02</em></span>
          </div>
        </div>

        <button
          type="button"
          class="detail-route"
          :class="{ active: inRoute }"
          :disabled="routeBusy"
          :aria-pressed="inRoute"
          @click="emit('toggle-route')"
        >
          <span class="detail-route-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="18" r="2.2" /><circle cx="19" cy="6" r="2.2" /><path d="M7 16.5c3-1 2.5-5 5-6s3-3.5 5-4.5" stroke-dasharray="2 3.5" /></svg>
          </span>
          <span class="detail-route-text">
            <strong>{{ inRoute ? '已加入旅行连线' : '未加入旅行连线' }}</strong>
            <small>{{ inRoute ? '按日期依次相连，可在连线设置中切换交通方式' : '加入后，开启「连线」时按日期顺序相连' }}</small>
          </span>
          <span class="detail-route-act">{{ routeBusy ? '保存中…' : (inRoute ? '移出' : '加入') }}</span>
        </button>

        <p v-if="footprint.notes" class="detail-notes">{{ footprint.notes }}</p>
        <p v-else class="detail-notes empty">还没有写下这一站的感受，点下面「编辑」补一段吧。</p>

        <div v-if="footprint.photos.length > 1" class="photo-grid">
          <button
            v-for="(p, i) in footprint.photos"
            :key="p.id"
            type="button"
            class="photo-cell"
            :title="p.name || '查看大图'"
            @click="emit('photo', i)"
          >
            <img v-if="previewUrl(p)" v-thumbnail="previewUrl(p)" :alt="p.name || footprint.title" loading="lazy" decoding="async" />
            <span v-else>查看原图</span>
          </button>
        </div>

        <div class="detail-foot">
          <div class="detail-actions">
            <button type="button" class="btn ghost" @click="emit('edit')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
              编辑
            </button>
            <template v-if="!confirming">
              <button type="button" class="btn danger-ghost" @click="confirming = true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>
                删除
              </button>
            </template>
            <template v-else>
              <span class="confirm-text">确定删除？</span>
              <button type="button" class="btn danger" @click="emit('delete'); confirming = false">确认删除</button>
              <button type="button" class="btn ghost" @click="confirming = false">取消</button>
            </template>
          </div>
        </div>
      </div>
    </aside>
  </transition>
</template>

<script setup>
import ProgressivePhoto from './ProgressivePhoto.vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps({
  photos: { type: Array, default: () => [] },
  index: { type: Number, default: 0 },
  title: { type: String, default: '' },
});
const emit = defineEmits(['close']);

const idx = ref(props.index || 0);
const current = computed(() => props.photos[idx.value] || props.photos[0]);

function prev() {
  idx.value = (idx.value - 1 + props.photos.length) % props.photos.length;
}
function next() {
  idx.value = (idx.value + 1) % props.photos.length;
}
function onKey(e) {
  if (e.key === 'Escape') emit('close');
  else if (e.key === 'ArrowLeft') prev();
  else if (e.key === 'ArrowRight') next();
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <Teleport to="body">
    <div class="lightbox" @mousedown.self="emit('close')">
      <button type="button" class="lb-close" title="关闭 (Esc)" @click="emit('close')">✕</button>
      <button v-if="photos.length > 1" type="button" class="lb-nav prev" title="上一张" @click="prev">‹</button>
      <figure class="lb-figure" @mousedown.stop>
        <ProgressivePhoto :key="current.url" :photo="current" :alt="current.name || title" />
        <figcaption>
          <span class="lb-title">{{ title }}</span>
          <span class="lb-count">{{ idx + 1 }} / {{ photos.length }}</span>
        </figcaption>
      </figure>
      <button v-if="photos.length > 1" type="button" class="lb-nav next" title="下一张" @click="next">›</button>
    </div>
  </Teleport>
</template>
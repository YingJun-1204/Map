<script setup>
import { ref } from 'vue';
import { previewUrl, vThumbnail, vOriginal } from '../photos.js';

// 父视图以 URL 为 key。切换照片即释放上一张的绑定及在途请求。
const props = defineProps({ photo: { type: Object, required: true }, alt: String });
const thumb = previewUrl(props.photo);
const ready = ref(false);
const failed = ref(false);
const attempt = ref(0);

async function reveal(event) {
  const img = event.target;
  try {
    await img.decode();
    if (img.isConnected && img.naturalWidth) ready.value = true;
  } catch {
    if (img.isConnected) failed.value = true;
  }
}
</script>

<template>
  <div class="progress-photo" :class="{ ready }" :aria-busy="!ready && !failed">
    <img :key="attempt" v-original="photo.url" class="original" :alt="alt" decoding="async"
      @load="reveal" @error="failed = true" @photoerror="failed = true" />
    <img v-if="thumb && thumb !== photo.url" v-thumbnail="thumb" class="preview" alt="" decoding="async" />
    <button v-if="failed" class="photo-retry" type="button" @click.stop="failed = false; attempt++">原图加载失败 · 重试</button>
    <span v-else-if="!ready" class="photo-wait" role="status">正在加载原图…</span>
  </div>
</template>

<style scoped>
.progress-photo { display: grid; position: relative; place-items: center; isolation: isolate; }
.progress-photo > img { grid-area: 1 / 1; display: block; }
.original { opacity: 0; z-index: 1; transition: opacity .18s ease; }
.ready .original { opacity: 1; }
.ready .preview { visibility: hidden; transition: visibility 0s .18s; }
.preview { pointer-events: none; }
.photo-wait, .photo-retry {
  position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 2;
  padding: 6px 12px; font-size: 12px; white-space: nowrap;
  background: rgba(31,41,44,.8); border-radius: 16px; color: #fff;
}
.photo-wait { animation: fadeIn .16s .45s backwards; pointer-events: none; }
.photo-retry { cursor: pointer; }
@media (prefers-reduced-motion: reduce) { .original { transition: none; } }
</style>

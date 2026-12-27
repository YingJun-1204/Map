<script setup>
import { computed, ref } from 'vue';

// 行内容均为单行省略。步长包含底部间距，预渲染视口两侧供键盘连续导航。
const props = defineProps({ rows: Array, step: Number });
const top = ref(0);
const focus = ref(null);
const visible = computed(() => {
  const n = props.rows.length;
  const start = Math.max(0, Math.min(n - 16, Math.floor(top.value / props.step) - 4));
  const indices = [];
  for (let i = start; i < Math.min(n, start + 16); i++) indices.push(i);
  // 鼠标滚动时留住仍有键盘焦点的控件，避免焦点回到文档开头。
  const pos = focus.value;
  if (pos != null && pos < n && !indices.includes(pos)) {
    if (pos < start) indices.unshift(pos);
    else indices.push(pos);
  }
  return indices;
});
</script>

<template>
  <div role="list" @scroll.passive="top = $event.currentTarget.scrollTop">
    <div class="route-space" :style="{ height: rows.length * step + 'px' }">
      <div v-for="i in visible" :key="rows[i].id" class="route-row" role="listitem"
        :aria-posinset="i + 1" :aria-setsize="rows.length" :style="{ top: i * step + 'px' }"
        @focusin="focus = i" @focusout="focus = null">
        <slot :item="rows[i]" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.route-space { position: relative; flex: none; }
.route-row { position: absolute; left: 0; right: 0; }
</style>

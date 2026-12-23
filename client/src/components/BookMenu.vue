<script setup>
import { computed, nextTick, ref } from 'vue';
import { api } from '../api.js';

const props = defineProps({
  state: { type: Object, required: true },
  count: { type: Number, required: true },
  photos: Number,
  switching: Boolean,
  manage: Function,
});
const emit = defineEmits(['switch', 'renamed']);
const action = ref('');
const input = ref(null);
const name = ref('');
const error = ref('');
const pending = ref(false);
const titles = { create: '新建足迹册', rename: '重命名足迹册', remove: '删除足迹册' };
const current = computed(() => props.state.current);
const canSave = computed(() => {
  if (pending.value) return false;
  if (action.value === 'remove') return (!props.manage && !props.count) || name.value === current.value.name;
  return name.value.trim() && (action.value !== 'rename' || name.value.trim() !== current.value.name);
});

async function open(mode) {
  action.value = mode;
  error.value = '';
  name.value = mode === 'rename' ? current.value.name : '';
  await nextTick();
  input.value?.select();
}

async function submit() {
  if (!canSave.value) return;
  error.value = '';
  pending.value = true;
  try {
    const { id } = current.value;
    const confirmation = { name: props.manage ? name.value : current.value.name, footprints: props.count, photos: props.photos ?? props.state.photos };
    if (props.manage) {
      await props.manage(action.value, action.value === 'remove' ? confirmation : { name: name.value.trim() });
      open('');
    } else if (action.value === 'rename') {
      emit('renamed', await api.renameBook(id, name.value.trim()));
      open('');
    } else {
      if (action.value === 'create') await api.newBook(name.value.trim());
      else await api.deleteBook(id, confirmation);
      window.location.reload();
    }
  } catch (e) { error.value = e.message; }
  finally { pending.value = false; }
}
</script>

<template>
  <p class="um-sub"><template v-if="manage">本册 · </template>{{ count }} 条足迹 · {{ photos ?? state.photos }} 张照片<template v-if="!manage"> · 仅保存在本机</template></p>
  <template v-if="!action">
    <label class="field book-switch">
      <select aria-label="当前足迹册" :value="current.id" :disabled="switching || state.books.length < 2" @change="emit('switch', Number($event.target.value))">
        <option v-for="book in state.books" :key="book.id" :value="book.id">{{ book.name }}</option>
      </select>
    </label>
    <div class="book-actions">
      <button type="button" class="btn primary book-create" :disabled="switching" @click="open('create')">＋ 新建</button>
      <button type="button" class="btn ghost book-rename" :disabled="switching" @click="open('rename')">重命名</button>
      <button type="button" class="btn danger-ghost book-remove" :disabled="switching || state.books.length < 2"
        :title="state.books.length < 2 ? '至少保留一本足迹册' : '删除当前足迹册'" @click="open('remove')">删除</button>
    </div>
  </template>
  <form v-else class="book-edit" @submit.prevent="submit" @keydown.esc.stop="!pending && open('')">
    <div class="field">
      <span class="field-label">{{ titles[action] }}</span>
      <p v-if="action === 'remove'" class="book-warning">将永久删除「{{ current.name }}」和其中的 {{ count }} 条足迹、{{ photos ?? state.photos }} 张照片。此操作无法撤销。</p>
      <input v-if="action !== 'remove' || manage || count" ref="input" v-model="name" :disabled="pending" :maxlength="32"
        :placeholder="action === 'remove' ? '输入完整册名确认删除' : '例如，川西自驾'" aria-label="足迹册名称" />
    </div>
    <div v-if="error" class="form-error" role="alert">{{ error }}</div>
    <div class="book-actions">
      <button type="button" class="btn ghost" :disabled="pending" @click="open('')">取消</button>
      <button type="submit" :class="['btn', action === 'remove' ? 'book-danger' : 'primary']" :disabled="!canSave">
        {{ pending ? '处理中…' : action === 'remove' ? '确认删除' : action === 'create' ? '新建并打开' : '保存' }}
      </button>
    </div>
  </form>
</template>

<style scoped>
.book-edit { margin-top: 14px; }
.book-actions { display: flex; gap: 6px; margin-top: 10px; }
.book-actions .btn { flex: 1; font-size: 13px; padding: 8px 5px; min-height: 34px; }
.book-actions .btn:disabled { opacity: .52; cursor: not-allowed; }
.book-warning { margin: 2px 0 6px; color: var(--danger); line-height: 1.6; font-size: 13px; overflow-wrap: anywhere; }
.book-danger { background: var(--danger); color: #fff; }
</style>

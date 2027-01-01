<script setup>
import { readDraft, saveDraft, removeDraft } from '../drafts.js';
import { previewUrl, vThumbnail } from '../photos.js';
import { computed, onBeforeUnmount, ref, watch, nextTick } from 'vue';
import { CATEGORIES, compressImage, todayStr } from '../utils.js';

const MAX_PHOTOS = 10;

const props = defineProps({
  draftKey: String,
  resume: Boolean,
  demo: { type: Boolean, default: false },
  mode: { type: String, default: 'add' }, // 'add' | 'edit'
  prefill: { type: Object, default: () => ({}) },
  footprint: { type: Object, default: null },
  saving: { type: Boolean, default: false },
  error: { type: String, default: '' },
});
const emit = defineEmits(['close', 'submit']);

const src = props.mode === 'edit' && props.footprint ? props.footprint : props.prefill;

const title = ref(src.title || '');
const visitDate = ref(src.visitDate || todayStr());
const category = ref(src.category || '城市');
const address = ref(src.address || '');
const notes = ref(src.notes || '');
const lat = ref(Number(src.lat));
const lng = ref(Number(src.lng));
const province = ref(src.province || '');
const city = ref(src.city || '');
const inRoute = ref(src.inRoute !== false);
const today = todayStr();

const existing = ref((props.footprint?.photos || []).map((p) => ({ ...p, remove: false })));
const newFiles = ref([]);
const processing = ref(0);
const dragActive = ref(false);
const localError = ref('');
const fileInput = ref(null);
const titleEl = ref(null);
let unmounted = false;

// 其他页面保存后合并互不冲突的字段。双方都改过的内容由用户决定。
const fields = { title, visitDate, category, address, notes, lat, lng, city, province, inRoute };
const labels = { title:'地点名称', visitDate:'访问日期', category:'足迹类型', address:'地址',
  notes:'这一站的故事', lat:'纬度', lng:'经度', city:'城市', province:'省份', inRoute:'加入连线' };
const conflicts = ref([]);
const reviewed = ref(false);
const notice = ref(null);
const display = v => typeof v === 'boolean' ? (v ? '是' : '否') : (v || '空');
watch(() => props.footprint, (latest, base) => {
  if (!latest || !base || latest.id !== base.id) return;
  conflicts.value = [];
  for (const [key, field] of Object.entries(fields)) {
    if (base[key] === latest[key] || field.value === latest[key]) continue;
    if (field.value === base[key]) field.value = latest[key];
    else conflicts.value.push({ key, value: latest[key] });
  }
  const remove = new Set(existing.value.filter(p => p.remove).map(p => p.id));
  existing.value = latest.photos.map(p => ({ ...p, remove: remove.has(p.id) }));
  reviewed.value = true;
  nextTick(() => notice.value?.scrollIntoView({ block: 'nearest' }));
});

const values = () => Object.fromEntries(Object.entries(fields).map(([k,v]) => [k,v.value]));
const original = JSON.stringify(values());
const changed = computed(() => original !== JSON.stringify(values()) || newFiles.value.length > 0 ||
  processing.value > 0 || existing.value.some(p => p.remove));
const confirmClose = ref(false);
const saved = ref(readDraft(props.draftKey));
function persist() {
  if (!changed.value) return;
  const ok = saveDraft(props.draftKey, { values: values(), revision: props.footprint?.revision,
    files: newFiles.value.length + processing.value });
  if (ok === false) localError.value = '无法暂存草稿，请在离开前保存';
}
watch([changed, values, processing, () => newFiles.value.length], () => {
  if (changed.value) { saved.value = null; persist(); }
  else removeDraft(props.draftKey);
}, { flush: 'post' });
function restore() {
  const draft = saved.value;
  saved.value = null;
  for (const [k,v] of Object.entries(fields)) {
    if (typeof draft.values[k] !== typeof v.value) continue;
    if (props.footprint && draft.revision !== props.footprint.revision && v.value !== draft.values[k])
      conflicts.value.push({ key:k, value:v.value });
    v.value = draft.values[k];
  }
  if (conflicts.value.length) reviewed.value = true;
  if (draft.files) localError.value = '文字已恢复，请重新选择照片';
}
if (props.resume && saved.value) restore();
function requestClose() {
  if (props.saving || processing.value) { localError.value = '请等待照片处理完成'; return; }
  if (confirmClose.value) { confirmClose.value = false; return; }
  if (changed.value) { confirmClose.value = true; return; }
  emit('close');
}
function discard() {
  removeDraft(props.draftKey);
  emit('close');
}
function beforeLeave(e) {
  if (!changed.value && !props.saving) return;
  persist();
  e.preventDefault();
  e.returnValue = true;
}
window.addEventListener('beforeunload',beforeLeave);
defineExpose({ requestClose, changed, processing, persist });
function resolveField(item, useLatest) {
  if (useLatest) fields[item.key].value = item.value;
  conflicts.value = conflicts.value.filter(c => c.key !== item.key);
}

const keptExisting = computed(() => existing.value.filter((p) => !p.remove).length);
const photoCount = computed(() => keptExisting.value + newFiles.value.length);

async function addFiles(fileList) {
  localError.value = '';
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const room = MAX_PHOTOS - photoCount.value;
  if (room <= 0) {
    localError.value = `一条足迹最多保留 ${MAX_PHOTOS} 张照片`;
    return;
  }
  const accepted = files.slice(0, room);
  if (files.length > room) localError.value = `最多再添加 ${room} 张照片，多余的已忽略`;
  processing.value += accepted.length;
  try {
    // 并行压缩原图（长边 1800）+ 生成 420px 缩略图，列表与地图标记只加载缩略图。
    // 同时最多处理 2 张，避免一次选 10 张大图时解码内存飙升、界面卡顿。
    const results = new Array(accepted.length);
    let cursor = 0;
    async function worker() {
      while (cursor < accepted.length) {
        const idx = cursor;
        cursor += 1;
        const file = accepted[idx];
        try {
          const compressed = await compressImage(file);
          let thumb = null;
          try {
            thumb = await compressImage(compressed, { maxSide: 420, quality: 0.78, passthroughGif: false });
          } catch { /* 缩略图失败时由服务端回退原图，不影响上传 */ }
          results[idx] = { ok: true, file: compressed, thumb, url: URL.createObjectURL(compressed), name: file.name };
        } catch (err) {
          results[idx] = { ok: false, error: err?.message || '图片处理失败' };
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(2, accepted.length) }, () => worker()));
    // 压缩期间用户可能又选了文件，这里再校验一次总数；若弹窗已关闭则释放图片 URL
    for (const r of results) {
      if (!r) continue;
      if (unmounted || !r.ok || photoCount.value >= MAX_PHOTOS) {
        if (r.ok) URL.revokeObjectURL(r.url);
        if (!r.ok) localError.value = r.error;
        continue;
      }
      newFiles.value.push({ file: r.file, thumb: r.thumb, url: r.url, name: r.name });
    }
  } finally {
    processing.value -= accepted.length;
  }
}

function onPick(e) {
  addFiles(e.target.files);
  e.target.value = '';
}

function onDrop(e) {
  dragActive.value = false;
  addFiles(e.dataTransfer?.files);
}

function removeNew(index) {
  const [item] = newFiles.value.splice(index, 1);
  if (item) URL.revokeObjectURL(item.url);
}

function submit() {
  localError.value = '';
  if (conflicts.value.length || props.saving) return;
  if (photoCount.value > MAX_PHOTOS) {
    localError.value = '合并其他页面的照片后超过 10 张，请调整后再保存';
    return;
  }
  if (processing.value > 0) {
    localError.value = '照片还在处理中，请稍候再保存';
    return;
  }
  if (!title.value.trim()) {
    localError.value = '请填写地点名称';
    titleEl.value?.focus();
    return;
  }
  if (!visitDate.value) {
    localError.value = '请选择访问日期';
    return;
  }
  emit('submit', {
    mode: props.mode,
    id: props.footprint?.id,
    fields: {
      ...(props.footprint ? { revision: props.footprint.revision } : {}),
      title: title.value.trim(),
      visitDate: visitDate.value,
      category: category.value,
      address: address.value.trim(),
      city: city.value,
      province: province.value,
      lat: lat.value,
      lng: lng.value,
      notes: notes.value.trim(),
      inRoute: inRoute.value ? '1' : '0',
    },
    newFiles: newFiles.value.map((n) => ({ file: n.file, thumb: n.thumb })),
    removePhotoIds: existing.value.filter((p) => p.remove).map((p) => p.id),
  });
}

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload',beforeLeave);
  unmounted = true;
  newFiles.value.forEach((n) => URL.revokeObjectURL(n.url));
});
</script>

<template>
  <div class="modal-mask" @mousedown.self="requestClose">
    <div class="modal-card form-card" role="dialog" aria-modal="true">
      <header class="modal-head">
        <div>
          <span class="modal-kicker">{{ mode === 'edit' ? 'EDIT FOOTPRINT' : 'NEW FOOTPRINT' }}</span>
          <h2 class="serif">{{ mode === 'edit' ? '编辑足迹' : '记录新足迹' }}</h2>
        </div>
        <button type="button" class="icon-btn" title="关闭" :disabled="saving" @click="requestClose">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>

      <div v-if="saved" class="draft-bar">发现未保存的文字
        <button class="link-btn" @click="restore">恢复草稿</button>
        <button class="link-btn" @click="removeDraft(draftKey); saved = null">忽略</button>
      </div>
      <div class="modal-body">
        <div v-if="demo" class="auth-hint">体验中 · 足迹和照片不会上传，刷新或退出后清空。</div>
        <label class="field">
          <span class="field-label">地点名称 <i>*</i></span>
          <input ref="titleEl" v-model="title" type="text" maxlength="60" placeholder="例如：西湖断桥、黄山光明顶" />
        </label>

        <div class="field-row">
          <label class="field field-date">
            <span class="field-label">访问日期 <i>*</i></span>
            <input v-model="visitDate" type="date" :max="today" />
          </label>
          <div class="field">
            <span class="field-label">足迹类型</span>
            <div class="cat-chips">
              <button
                v-for="c in CATEGORIES"
                :key="c.key"
                type="button"
                class="cat-chip"
                :class="{ active: category === c.key }"
                :style="category === c.key ? { '--chip': c.color } : null"
                @click="category = c.key"
              >{{ c.emoji }} {{ c.label || c.key }}</button>
            </div>
          </div>
        </div>

        <label class="field">
          <span class="field-label">地址 / 位置描述</span>
          <input v-model="address" type="text" maxlength="200" placeholder="例如：浙江省杭州市西湖区龙井路 1 号" />
        </label>

        <label class="field">
          <span class="field-label">这一站的故事</span>
          <textarea v-model="notes" rows="4" maxlength="5000" placeholder="吃了什么、看到了什么、当时的心情…"></textarea>
        </label>

        <div class="field">
          <span class="field-label">照片 <em>{{ processing > 0 ? `正在处理 ${processing} 张…` : `已选 ${photoCount} / ${MAX_PHOTOS}，${demo ? "仅在本页预览" : "上传前自动压缩"}` }}</em></span>
          <div
            class="photo-edit-grid"
            :class="{ 'drag-over': dragActive }"
            @dragover.prevent="dragActive = true"
            @dragleave.prevent="dragActive = false"
            @drop.prevent="onDrop"
          >
            <div v-for="p in existing" :key="'e' + p.id" class="pe-item" :class="{ removed: p.remove }">
              <img v-if="previewUrl(p)" v-thumbnail="previewUrl(p)" alt="" loading="lazy" />
              <span v-else class="pe-filename">{{ p.name || '照片' }}</span>
              <button type="button" class="pe-btn" :title="p.remove ? '恢复这张照片' : '移除这张照片'" @click="p.remove = !p.remove">{{ p.remove ? '↺' : '×' }}</button>
              <span v-if="p.remove" class="pe-mask">将删除</span>
            </div>
            <div v-for="(n, i) in newFiles" :key="'n' + n.url" class="pe-item">
              <img :src="n.url" alt="" />
              <button type="button" class="pe-btn" title="移除这张照片" @click="removeNew(i)">×</button>
            </div>
            <button
              v-if="photoCount < MAX_PHOTOS"
              type="button"
              class="pe-add"
              :class="{ active: dragActive }"
              @click="fileInput?.click()"
            >
              <span class="pe-add-plus">＋</span>
              <span>添加照片</span>
            </button>
          </div>
          <input ref="fileInput" class="visually-hidden" type="file" accept="image/*" multiple @change="onPick" />
        </div>

        <label class="route-toggle">
          <input v-model="inRoute" type="checkbox" />
          <span class="route-toggle-ui" aria-hidden="true"></span>
          <span class="route-toggle-text">
            <strong>加入旅行连线</strong>
            <em>开启「连线」时，按访问日期从早到晚连接已勾选的足迹</em>
          </span>
        </label>

        <div class="form-pos">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="2.6" /></svg>
          <span>落点坐标 {{ lng.toFixed(5) }}, {{ lat.toFixed(5) }}（GCJ-02）</span>
        </div>

        <div v-if="reviewed" ref="notice" class="auth-hint" role="alert">
          其他页面刚更新了这条足迹。已合并不同字段和照片，请核对后再保存。
          <div v-for="item in conflicts" :key="item.key" class="merge-choice">
            <b>{{ labels[item.key] }}有两份修改</b>
            <div>最新内容 · {{ display(item.value) }}</div>
            <div>当前草稿 · {{ display(fields[item.key].value) }}</div>
            <button class="btn ghost" @click="resolveField(item,true)">采用最新</button>
            <button class="btn ghost" @click="resolveField(item,false)">保留草稿</button>
          </div>
        </div>
        <div v-if="localError || error" class="form-error">{{ localError || error }}</div>
      </div>

      <footer v-if="confirmClose" class="modal-foot draft-bar" role="alert">
        <span>放弃未保存的修改？</span>
        <button class="btn ghost" @click="discard">放弃</button>
        <button class="btn primary" @click="confirmClose=false">继续编辑</button>
      </footer>
      <footer v-else class="modal-foot">
        <button type="button" class="btn ghost" :disabled="saving" @click="requestClose">取消</button>
        <button type="button" class="btn primary" :disabled="saving || processing > 0 || conflicts.length > 0" @click="submit">
          {{ saving ? '保存中…' : (processing > 0 ? '照片处理中…' : (mode === 'edit' ? '保存修改' : '点亮足迹')) }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.merge-choice { margin-top: 10px; text-align: left; overflow-wrap: anywhere; white-space: pre-wrap; }
.merge-choice div { margin: 5px 0; max-height: 96px; overflow: auto; }
</style>

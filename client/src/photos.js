// 仅在页面内保留当前会话的缩略图。原图只共享正在显示的请求，最后一个视图关闭即释放。
export function createPhotoPool({ limit = 160, bytes = 12 * 1024 * 1024, concurrency = 4, unauthorized } = {}) {
  const active = new Map();
  const idle = new Map();
  const waiting = new Set();
  let used = 0;
  let running = 0;

  function dispose(entry) {
    waiting.delete(entry);
    entry.controller?.abort();
    for (const img of entry.views) img.removeAttribute('src');
    entry.views.clear();
    if (entry.src) URL.revokeObjectURL(entry.src);
  }

  function forget(key) {
    const entry = active.get(key) || idle.get(key);
    if (!entry) return;
    if (idle.delete(key)) used -= entry.size;
    active.delete(key);
    dispose(entry);
  }

  async function load(entry) {
    const { key } = entry;
    entry.controller = new AbortController();
    try {
      const res = await fetch(key, {
        credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.any([entry.controller.signal, AbortSignal.timeout(30000)]),
        priority: entry.thumbnail ? 'low' : 'high',
      });
      if (active.get(key) !== entry) return;
      if (res.status === 401) unauthorized?.();
      if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) throw new Error('照片不可用');
      const blob = await res.blob();
      if (active.get(key) !== entry) return;
      entry.size = blob.size;
      entry.src = URL.createObjectURL(blob);
      for (const img of entry.views) img.src = entry.src;
    } catch {
      // 失败不进入缓存。旧请求的结果不得影响同名的新请求。
      if (active.get(key) === entry) {
        for (const img of entry.views) img.dispatchEvent?.(new Event('photoerror'));
        forget(key);
      }
    } finally {
      entry.controller = null;
    }
  }

  function pump() {
    while (running < concurrency && waiting.size) {
      const entry = waiting.values().next().value;
      waiting.delete(entry);
      running++;
      load(entry).finally(() => { running--; pump(); });
    }
  }

  function show(img, key, thumbnail) {
    let entry = active.get(key) || idle.get(key);
    if (!entry) {
      entry = { key, thumbnail, views: new Set(), size: 0 };
      if (thumbnail) waiting.add(entry);
    }
    if (idle.delete(key)) used -= entry.size;
    active.set(key, entry);
    entry.views.add(img);
    if (entry.src) img.src = entry.src;
    else if (!thumbnail && !entry.controller) load(entry);
    pump();

    return () => {
      if (!entry.views.delete(img)) return;
      img.removeAttribute('src');
      if (entry.views.size) return;
      if (!entry.thumbnail || !entry.src || entry.size > bytes) return forget(key);
      active.delete(key);
      idle.set(key, entry);
      used += entry.size;
      while (idle.size > limit || used > bytes) forget(idle.keys().next().value);
    };
  }

  function clear() {
    for (const key of active.keys()) forget(key);
    for (const key of idle.keys()) forget(key);
  }
  return { show, forget, clear };
}

let pool;
const bindings = new Map();
let observer;

export function setPhotoOwner(owner, unauthorized) {
  for (const img of bindings.keys()) unbindPhoto(img);
  pool?.clear();
  pool = owner == null ? null : createPhotoPool({ unauthorized });
}

export function forgetPhotos(photos) {
  for (const p of photos || []) {
    pool?.forget(p.thumbUrl);
    pool?.forget(p.url);
  }
}

// 网页版不为预览下载原图。本地版保留旧足迹没有缩略图时的预览。
export function previewUrl(p) {
  if (p?.thumbUrl && p.thumbUrl !== p.url) return p.thumbUrl;
  return globalThis.manjiDesktop?.isDesktop ? p?.url || '' : '';
}

function visibility(img, visible) {
  const binding = bindings.get(img);
  if (!binding) return;
  if (!visible) {
    binding.release?.();
    binding.release = null;
  } else if (!binding.release) {
    binding.release = pool?.show(img, binding.url, binding.thumbnail);
  }
}

export function unbindPhoto(img) {
  observer?.unobserve(img);
  bindings.get(img)?.release?.();
  bindings.delete(img);
  img.removeAttribute('src');
}

export function bindPhoto(img, url, thumbnail = true) {
  unbindPhoto(img);
  if (!url) return;
  // 体验样例、本机照片和表单的临时 URL 仍由原有生命周期管理。
  if (window.manjiDesktop?.isDesktop || !url.startsWith('/api/photos/')) {
    img.src = url;
    return;
  }
  if (!pool) return;
  bindings.set(img, { url, thumbnail });
  if (!thumbnail || !window.IntersectionObserver) return visibility(img, true);
  observer ??= new IntersectionObserver((entries) => {
    for (const e of entries) visibility(e.target, e.isIntersecting);
  });
  observer.observe(img);
}

function photoDirective(thumbnail) {
  return {
    mounted: (el, binding) => bindPhoto(el, binding.value, thumbnail),
    updated(el, { value, oldValue }) {
      if (value !== oldValue) bindPhoto(el, value, thumbnail);
    },
    beforeUnmount: unbindPhoto,
  };
}
export const vThumbnail = photoDirective(true);
export const vOriginal = photoDirective(false);

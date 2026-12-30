export const CATEGORIES = [
  { key: '城市', label: '城市打卡', emoji: '🏙️', color: '#d9703f' },
  { key: '自然', label: '自然', emoji: '⛰️', color: '#3f8f6e' },
  { key: '人文', label: '人文', emoji: '🏛️', color: '#b07a3f' },
  { key: '美食', label: '美食', emoji: '🍜', color: '#d9534f' },
  { key: '住宿', label: '住宿', emoji: '🛏️', color: '#6b7bd6' },
  { key: '其他', label: '其他', emoji: '📍', color: '#8a7f6e' },
];

const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.key, c]));

export function categoryMeta(key) {
  return CATEGORY_MAP.get(key) || CATEGORY_MAP.get('其他');
}

/** 分类的展示名称（数据库仍存 key，避免把「城市」这个分类和到访城市数量混淆） */
export function categoryLabel(key) {
  return CATEGORY_MAP.get(key)?.label || key || '其他';
}

/** 根据高德/OSM 的类型或名称猜测一个合适的分类 */
export function guessCategory(text = '') {
  const s = String(text);
  if (/餐饮|美食|餐厅|小吃|咖啡|茶|甜品|火锅|烧烤|面馆|食堂/.test(s)) return '美食';
  if (/酒店|宾馆|民宿|客栈|旅馆|度假村|住宿|青旅/.test(s)) return '住宿';
  if (/风景|公园|自然|景区|山|湖|海|岛|森林|峡谷|瀑布|草原|沙漠|湿地|温泉|峰|溪|江|河/.test(s)) return '自然';
  if (/博物馆|古迹|遗址|寺|庙|塔|纪念馆|文化|历史|建筑|故居|城墙|宫|园林|教堂|古镇|书院|美术馆|图书馆/.test(s)) return '人文';
  if (/城市|广场|街|商业|购物|中心|机场|车站/.test(s)) return '城市';
  return '城市';
}

const pad = (n) => String(n).padStart(2, '0');

export function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** '2025-05-01' → '2025年5月1日' */
export function formatDate(value) {
  if (!value) return '未填写日期';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return value;
  return `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日`;
}

export function yearOf(value) {
  return value && value.length >= 4 ? value.slice(0, 4) : '未知年份';
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 把 [{province, city, address}] 去重拼成一行地点描述 */
export function locationLine(fp) {
  if (!fp) return '';
  const parts = [];
  for (const v of [fp.province, fp.city]) {
    const t = String(v || '').trim();
    if (t && !parts.includes(t)) parts.push(t);
  }
  // 地址若以已展示的省 / 市开头（地图标点会自动写入完整地址），去掉重复前缀只保留更细的部分
  let detail = String(fp.address || '').trim();
  const prefixes = parts.filter(Boolean).sort((a, b) => b.length - a.length);
  let changed = true;
  while (detail && changed) {
    changed = false;
    for (const p of prefixes) {
      if (detail.startsWith(p)) {
        detail = detail.slice(p.length).trim();
        changed = true;
        break;
      }
    }
  }
  if (detail && !parts.includes(detail)) parts.push(detail);
  return parts.join(' · ');
}

/* ------------------------------------------------------------------ */
/* 坐标转换（WGS-84 → GCJ-02），用于浏览器定位                           */
/* ------------------------------------------------------------------ */
const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

function outOfChina(lng, lat) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}
function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}
function transformLng(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}
/** 返回 [lng, lat] */
export function wgs84ToGcj02(lng, lat) {
  if (outOfChina(lng, lat)) return [lng, lat];
  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
  dLng = (dLng * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
  return [lng + dLng, lat + dLat];
}

/** 把字节数格式化为易读文本（B / KB / MB / GB） */
export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) {
    const mb = n / (1024 * 1024);
    return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
  }
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** 复制文本到剪贴板：优先 Clipboard API，失败时回退到隐藏 textarea + execCommand（兼容 Electron） */
export async function copyText(value) {
  const text = String(value ?? '');
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* Electron 或非安全上下文可能拒绝，走下面的兜底 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* 图片压缩：上传前在浏览器里缩到长边 1800px 的 JPEG（借鉴 TREK / TravelMap） */
/* ------------------------------------------------------------------ */
/**
 * 图片压缩：上传前在浏览器里缩到长边 maxSide 的 JPEG（借鉴 TREK / TravelMap）
 * - 默认 maxSide=1800 用于原图；缩略图传 maxSide=420、quality=0.78
 * - passthroughGif=false 时也会把 GIF 压缩成静态 JPEG（用于缩略图）
 */
export async function compressImage(file, { maxSide = 1800, quality = 0.85, passthroughGif = true } = {}) {
  if (!file.type.startsWith('image/')) throw new Error(`「${file.name}」不是图片文件`);
  if (passthroughGif && file.type === 'image/gif') return file;
  if (globalThis.manjiDesktop?.resize && ((maxSide === 1800 && quality === 0.85) || (maxSide === 420 && quality === 0.78))) {
    const out = await globalThis.manjiDesktop.resize(file, maxSide === 420).catch(() => null);
    if (out) return out;
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`无法读取「${file.name}」，请换成 JPG / PNG 格式`);
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  // 只是生成缩略图（maxSide 很小）时不走「原样返回」捷径
  const alreadySmall = maxSide >= 1000 && scale === 1 && file.size <= 1.2 * 1024 * 1024 && ['image/jpeg', 'image/webp'].includes(file.type);
  if (alreadySmall) {
    bitmap.close?.();
    return file;
  }
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) return file;
  const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
  return new File([blob], name, { type: 'image/jpeg', lastModified: Date.now() });
}
import { todayStr, wgs84ToGcj02 } from './utils.js';

/** 1.5 km 内的照片自动归并成同一个候选足迹 */
export const CLUSTER_RADIUS_M = 1500;
/** 与后端 MAX_PHOTO_TOTAL 保持一致：一条足迹最多保存 10 张照片 */
export const MAX_CLUSTER_PHOTOS = 10;

/** 与演示页相同的 9 张示例照片（放在 public/album-samples，随桌面端离线可用） */
export const SAMPLE_PHOTOS = [
  'sh-01-bund.jpg',
  'sh-02-nanjing.jpg',
  'hz-01-duanqiao.jpg',
  'hz-02-gushan.jpg',
  'cd-01-kuanzhai.jpg',
  'cd-02-renmin.jpg',
  'no-gps-hotpot.jpg',
  'xa-01-zhonglou.jpg',
  'dl-01-erhai.jpg',
];

const EXIF_OPTIONS = {
  tiff: true,
  exif: true,
  gps: true,
  ifd0: true,
  iptc: false,
  xmp: false,
  icc: false,
  jfif: false,
  ihdr: false,
};

let exifrPromise = null;
let photoSeq = 0;

/** 按需加载 exifr：只有打开「相册落痕」时才下载，不拖慢首屏 */
export function loadExifr() {
  if (!exifrPromise) {
    exifrPromise = import('exifr').then((m) => m.default || m).catch((err) => {
      exifrPromise = null;
      throw err;
    });
  }
  return exifrPromise;
}

function cleanText(value) {
  return String(value ?? '').replace(/\0/g, '').trim();
}

function toDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function dateStrOf(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function deviceName(data) {
  const make = cleanText(data?.Make);
  const model = cleanText(data?.Model);
  if (!make && !model) return '';
  if (!make) return model;
  if (!model) return make;
  return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
}

export function isSupportedImage(file) {
  const type = String(file?.type || '');
  if (type.startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|heic|heif|tiff?)$/i.test(String(file?.name || ''));
}

/**
 * 解析单张照片的 EXIF：GPS（WGS-84 → GCJ-02）、拍摄时间、设备。
 * 不抛异常：无法解析时返回 { error }；没有 GPS 的照片照常返回，hasGps=false。
 * 注意：previewUrl 由调用方在重置/关闭时统一 revoke。
 */
export async function parsePhoto(file) {
  const base = {
    id: ++photoSeq,
    file,
    name: file?.name || `照片-${photoSeq}`,
    size: Number(file?.size) || 0,
    previewUrl: null,
    error: null,
  };
  if (!file || !isSupportedImage(file)) {
    return { ...base, error: '不是支持的图片格式' };
  }
  // 有些系统对 HEIC 不给 MIME，图片预览/压缩前仍先给一个 blob 地址用于缩略图
  const blobLike = file instanceof Blob ? file : null;
  base.previewUrl = blobLike ? URL.createObjectURL(blobLike) : null;

  let data = null;
  try {
    const exifr = await loadExifr();
    data = await exifr.parse(file, EXIF_OPTIONS);
  } catch {
    data = null; // 没有 EXIF 或格式不支持元数据解析，不影响照片后续处理
  }

  const wgsLat = Number(data?.latitude);
  const wgsLng = Number(data?.longitude);
  const hasGps =
    Number.isFinite(wgsLat) && Number.isFinite(wgsLng) &&
    Math.abs(wgsLat) <= 90 && Math.abs(wgsLng) <= 180 &&
    !(wgsLat === 0 && wgsLng === 0);

  let lat = null;
  let lng = null;
  if (hasGps) {
    // 照片里的 GPS 是 WGS-84；漫迹地图与数据库保存 GCJ-02（中国大陆范围内偏移）
    const [gcjLng, gcjLat] = wgs84ToGcj02(wgsLng, wgsLat);
    lat = gcjLat;
    lng = gcjLng;
  }

  const time = toDate(data?.DateTimeOriginal || data?.CreateDate || data?.ModifyDate);
  return {
    ...base,
    hasGps,
    lat,
    lng,
    wgsLat: hasGps ? wgsLat : null,
    wgsLng: hasGps ? wgsLng : null,
    time: time ? time.getTime() : null,
    dateStr: time ? dateStrOf(time) : todayStr(),
    hasTime: Boolean(time),
    device: deviceName(data),
  };
}

/** 球面距离（米） */
export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (lng2 - lng1) * toRad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function buildCluster(members) {
  const n = members.length;
  let lat = 0;
  let lng = 0;
  for (const p of members) {
    lat += p.lat;
    lng += p.lng;
  }
  lat /= n;
  lng /= n;

  const photos = [...members].sort((a, b) => {
    const ta = a.time ?? Number.POSITIVE_INFINITY;
    const tb = b.time ?? Number.POSITIVE_INFINITY;
    return ta - tb || a.id - b.id;
  });

  // 到访日期：取组内最有代表性的拍摄日（出现次数最多者，并列取较早的一天）
  const counts = new Map();
  for (const p of photos) {
    if (p.hasTime && p.dateStr) counts.set(p.dateStr, (counts.get(p.dateStr) || 0) + 1);
  }
  let dateStr = todayStr();
  let dateFromExif = false;
  if (counts.size) {
    dateFromExif = true;
    let bestCount = -1;
    for (const [d, count] of counts) {
      if (count > bestCount || (count === bestCount && d < dateStr)) {
        dateStr = d;
        bestCount = count;
      }
    }
  }

  const times = photos.map((p) => p.time).filter((t) => Number.isFinite(t));
  const timeStart = times.length ? Math.min(...times) : null;
  const timeEnd = times.length ? Math.max(...times) : null;

  // 组内最远两点距离，用于在卡片上提示「这组足迹跨了多远」
  let spanMeters = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = haversineMeters(photos[i].lat, photos[i].lng, photos[j].lat, photos[j].lng);
      if (d > spanMeters) spanMeters = d;
    }
  }

  return {
    id: `c-${photoSeq}-${Math.round(lat * 1e5)}-${Math.round(lng * 1e5)}-${n}`,
    lat,
    lng,
    photos,
    dateStr,
    dateFromExif,
    timeStart,
    timeEnd,
    spanMeters,
    count: n,
  };
}

/**
 * 按距离做连通分量聚类（单链接）：与某张照片相距 ≤ radius 的照片归入同一候选足迹。
 * 输入仅包含带 GPS 的照片；返回按到访日期倒序排列的候选足迹（尚未附加可编辑字段）。
 */
export function clusterPhotos(gpsPhotos, radius = CLUSTER_RADIUS_M) {
  const list = (gpsPhotos || []).filter((p) => p && p.hasGps && Number.isFinite(p.lat) && Number.isFinite(p.lng));
  const n = list.length;
  const visited = new Uint8Array(n);
  const clusters = [];
  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const stack = [i];
    const members = [];
    while (stack.length) {
      const cur = stack.pop();
      members.push(list[cur]);
      for (let j = 0; j < n; j++) {
        if (visited[j]) continue;
        if (haversineMeters(list[cur].lat, list[cur].lng, list[j].lat, list[j].lng) <= radius) {
          visited[j] = 1;
          stack.push(j);
        }
      }
    }
    clusters.push(buildCluster(members));
  }
  clusters.sort((a, b) => (a.dateStr < b.dateStr ? 1 : a.dateStr > b.dateStr ? -1 : b.count - a.count));
  return clusters;
}

/**
 * 给没有 GPS 的照片按拍摄时间找最可能的归属足迹（默认 18 小时内）。
 * 找不到（无拍摄时间 / 所有候选足迹也无时间 / 间隔过远）返回 null。
 */
export function suggestClusterForPhoto(photo, clusters, maxGapMs = 18 * 3600 * 1000) {
  if (!photo || !Number.isFinite(photo.time)) return null;
  let bestId = null;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const c of clusters || []) {
    if (!c || !Number.isFinite(c.timeStart) || !Number.isFinite(c.timeEnd)) continue;
    let gap = 0;
    if (photo.time < c.timeStart) gap = c.timeStart - photo.time;
    else if (photo.time > c.timeEnd) gap = photo.time - c.timeEnd;
    if (gap < bestGap) {
      bestGap = gap;
      bestId = c.id;
    }
  }
  return bestGap <= maxGapMs ? bestId : null;
}

function uniqueParts(...parts) {
  const out = [];
  for (const p of parts) {
    const t = cleanText(p);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

function shortPlaceName(name) {
  return cleanText(name).replace(/(?:市|特别行政区)$/, '') || cleanText(name);
}

/** 去掉「钟楼(地铁站)」这类括号补充，让足迹名更像地名本身 */
function tidyPoiName(name) {
  const raw = cleanText(name);
  const stripped = raw.replace(/[（(](?:地铁站|公交站|停车场|出入口|分店|店)[^）)]*[）)]\s*$/g, '').trim();
  return stripped || raw;
}

/** 相册草稿的分类猜测：只看名称与高德 POI 类型，避免「莲湖区」「上海」这类行政区名里的字误判 */
function guessDraftCategory(name, type = '') {
  const s = String(name || '');
  const t = String(type || '');
  if (/餐饮|美食|餐厅|小吃|咖啡|茶社|茶楼|茶馆|甜品|火锅|烧烤|面馆|食堂|饭店/.test(s) || /餐饮服务/.test(t)) return '美食';
  if (/酒店|宾馆|民宿|客栈|旅馆|度假村|住宿|青旅/.test(s) || /住宿服务/.test(t)) return '住宿';
  if (/博物馆|古迹|遗址|寺|庙|塔|纪念馆|文化|历史|故居|城墙|宫|园林|教堂|古镇|书院|美术馆|图书馆|钟楼|鼓楼|城楼|牌坊/.test(s)) return '人文';
  // 道路、广场、楼宇即便名字里带「江/海/山」也按城市看（如「滨江大道」）
  if (/(?:大道|大街|步行街|路|巷|广场|中心|大厦|大楼|园区|新区)$/.test(s) && !/风景|公园|景区/.test(s)) return '城市';
  if (/风景|公园|景区|森林|峡谷|瀑布|草原|沙漠|湿地|温泉|山|湖|海|岛|峰|溪|江|河/.test(s) || /风景名胜|公园广场/.test(t)) return '自然';
  if (/科教文化服务/.test(t) && /博物馆|展览馆|美术馆|图书馆/.test(t)) return '人文';
  return '城市';
}

/** 把 /api/reverse 的结果转成足迹表单默认值；失败/无结果时给出可手动修改的兜底 */
export function draftFromReverse(result, fallbackTitle = '新足迹') {
  if (!result) {
    return { title: fallbackTitle, address: '', city: '', province: '', category: '城市' };
  }
  const province = cleanText(result.province);
  const city = cleanText(result.city) || province;
  const district = cleanText(result.district);
  const type = cleanText(result.type);
  const poi = tidyPoiName(result.name);
  const township = cleanText(result.township).replace(/(?:街道|镇|乡)$/, '');
  let name =
    poi ||
    cleanText(result.neighborhood) ||
    district ||
    shortPlaceName(city) ||
    province ||
    fallbackTitle;
  // 逆地理落点常落在写字楼里；如果是商务楼宇，用所在街道/镇名（如「外滩」）比大楼名更像旅行足迹
  if (poi && /商务住宅|楼宇|写字楼|公司企业/.test(type) && township) {
    name = township;
  }
  const address =
    cleanText(result.address) ||
    uniqueParts(province, city, district, result.township, result.neighborhood).join('');
  return {
    title: name,
    address,
    city,
    province,
    category: guessDraftCategory(name, type),
  };
}

/** 读取随应用打包的 9 张示例照片（用于「用示例相册试试」，无需联网也能用） */
export async function loadSampleFiles() {
  const base = `${import.meta.env.BASE_URL || '/'}album-samples/`;
  return Promise.all(
    SAMPLE_PHOTOS.map(async (name) => {
      const res = await fetch(`${base}${encodeURIComponent(name)}`);
      if (!res.ok) throw new Error(`示例照片加载失败（${res.status}）`);
      const blob = await res.blob();
      return new File([blob], name, { type: blob.type || 'image/jpeg' });
    }),
  );
}
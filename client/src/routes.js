// 旅行连线：大圆航线与交通方式的共享数据、几何与默认规则。
// 约定：每一站的 routeMode 描述「从上一站抵达这一站」的交通方式；
// 第一站没有来路，其 routeMode 不参与绘制。

import { geo } from './geo.ts';
const EARTH_RADIUS_KM = 6371.0088;
const rad = (deg) => deg * Math.PI / 180;
const deg = (r) => r * 180 / Math.PI;

export const ROUTE_MODE_OPTIONS = ['auto', 'plane', 'train', 'drive', 'ferry'];
export const ROUTE_MODE_ORDER = ['plane', 'train', 'drive', 'ferry'];

export const ROUTE_MODES = {
  plane: {
    key: 'plane', label: '飞机', route: '大圆航线', title: '飞机 · 按球面最短的大圆航线飞行',
    color: '#c2582f', color2: '#df8b4e', darkColor: '#e58a57', darkColor2: '#f0aa77',
    iconPath: 'M21.5 15.5v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5V8.5l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13.5 19v-6l8 2.5z',
  },
  train: {
    key: 'train', label: '火车', route: '铁路', title: '火车 · 按铁路行程画成柔和曲线',
    color: '#2f6b5f', color2: '#4e8c7e', darkColor: '#5b9d91', darkColor2: '#79b5a9',
    iconPath: 'M12 2c-4 0-8 .5-8 4v9.5C4 17.43 5.57 19 7.5 19L6 20.5v.5h2.23l2-2H14l2 2h2.5v-.5L17 19c1.93 0 3.5-1.57 3.5-3.5V6c0-3.5-4-4-8.5-4zM7.5 17c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm3.5-6H6V6h5v5zm5.5 6c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm1.5-6h-5V6h5v5z',
  },
  drive: {
    key: 'drive', label: '自驾', route: '自驾公路', title: '自驾 · 按公路行程画成柔和曲线',
    color: '#a8752f', color2: '#c9a05a', darkColor: '#c49a55', darkColor2: '#d8b272',
    iconPath: 'M18.92 6.01C18.72 5.42 18.16 5 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h12v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-8l-2.08-5.99zM6.5 16c-.83 0-1.5-.67-1.5-1.5S5.67 13 6.5 13s1.5.67 1.5 1.5S7.33 16 6.5 16zm11 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zM5 11l1.5-4.5h11L19 11H5z',
  },
  ferry: {
    key: 'ferry', label: '轮渡', route: '海上轮渡', title: '轮渡 · 按海上航线画成柔和曲线',
    color: '#2d6f8c', color2: '#5a9bb5', darkColor: '#5a9ab5', darkColor2: '#7bb4cc',
    iconPath: 'M20 21c-1.39 0-2.78-.47-4-1.32-2.44 1.71-5.56 1.71-8 0C6.78 20.53 5.39 21 4 21H2v2h2c1.38 0 2.74-.35 4-.99 2.52 1.29 5.48 1.29 8 0 1.26.65 2.62.99 4 .99h2v-2h-2zM3.95 19H4c1.6 0 3.02-.88 4-2 .98 1.12 2.4 2 4 2s3.02-.88 4-2c.98 1.12 2.4 2 4 2h.05l1.89-6.68c.08-.26.06-.54-.06-.78s-.34-.42-.6-.5L20 10.62V6c0-1.1-.9-2-2-2h-3V1H9v3H6c-1.1 0-2 .9-2 2v4.62l-1.29.42c-.26.08-.48.26-.6.5s-.14.52-.06.78L3.95 19zM6 6h12v3.97L12 8 6 9.97V6z',
  },
};

export function normalizeRouteMode(value) {
  return typeof value === 'string' && ROUTE_MODE_OPTIONS.includes(value) ? value : 'auto';
}

export function haversineKm(a, b) {
  if (geo.distance) return geo.distance(a.lat, a.lng, b.lat, b.lng);
  const la1 = rad(a.lat), lo1 = rad(a.lng), la2 = rad(b.lat), lo2 = rad(b.lng);
  const dLa = la2 - la1;
  const dLo = lo2 - lo1;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 没手动指定时的推荐：短途自驾、中长途火车、长途飞机（轮渡需要用户手动选择） */
export function autoRouteMode(km) {
  if (!Number.isFinite(km)) return 'plane';
  if (km < 150) return 'drive';
  if (km < 900) return 'train';
  return 'plane';
}

export function resolveRouteMode(mode, km) {
  const raw = normalizeRouteMode(mode);
  return raw === 'auto' ? autoRouteMode(km) : raw;
}

/**
 * 火车 / 自驾 / 轮渡的柔和行程曲线：基于投影后的起终点（屏幕 / 图层像素坐标）生成二次贝塞尔采样点。
 * index 为路段序号，奇偶交替决定弯曲方向，避免长链路线总往同一侧偏。
 */
export function groundCurveScreenPts(a, b, index, mode, n = 28) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const k = mode === 'drive' ? 0.2 : mode === 'ferry' ? 0.19 : 0.17;
  const bulge = Math.min(46, Math.max(6, len * k)) * (index % 2 === 0 ? 1 : -1);
  const cx = (a.x + b.x) / 2 + nx * bulge * 2;
  const cy = (a.y + b.y) / 2 + ny * bulge * 2;
  const pts = new Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    pts[i] = {
      x: u * u * a.x + 2 * u * t * cx + t * t * b.x,
      y: u * u * a.y + 2 * u * t * cy + t * t * b.y,
    };
  }
  return pts;
}

/**
 * 球面大圆插值：返回连续的经纬度点（经度可能超出 ±180，便于跨日期变更线时在墨卡托平面连续绘制）。
 */
export function greatCirclePoints(a, b, n = 48) {
  const la1 = rad(a.lat), lo1 = rad(a.lng), la2 = rad(b.lat), lo2 = rad(b.lng);
  const v1 = [Math.cos(la1) * Math.cos(lo1), Math.cos(la1) * Math.sin(lo1), Math.sin(la1)];
  const v2 = [Math.cos(la2) * Math.cos(lo2), Math.cos(la2) * Math.sin(lo2), Math.sin(la2)];
  const dot = Math.max(-1, Math.min(1, v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-7) {
    return [{ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng }];
  }
  const sinO = Math.sin(omega);
  const pts = [];
  let prevLng = a.lng;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const s1 = Math.sin((1 - t) * omega) / sinO;
    const s2 = Math.sin(t * omega) / sinO;
    const x = s1 * v1[0] + s2 * v2[0];
    const y = s1 * v1[1] + s2 * v2[1];
    const z = s1 * v1[2] + s2 * v2[2];
    const lat = deg(Math.atan2(z, Math.hypot(x, y)));
    let lng = deg(Math.atan2(y, x));
    while (lng - prevLng > 180) lng -= 360;
    while (lng - prevLng < -180) lng += 360;
    prevLng = lng;
    pts.push({ lat, lng });
  }
  return pts;
}

export function formatRouteKm(km) {
  if (!Number.isFinite(km)) return '';
  return `${Math.round(km).toLocaleString('zh-CN')} km`;
}
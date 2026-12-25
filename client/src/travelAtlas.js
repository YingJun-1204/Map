// 行迹图志：等级、称号、大区、成就与足迹导入规则（纯逻辑，无 Vue 依赖）
import { ATLAS_MAP } from './travelAtlasData.js';

export { ATLAS_MAP };

export const ATLAS_STORAGE_KEY = 'shj-atlas-v1';
/** 旧版键名：仅用于读取并迁移用户此前保存的标记 */
export const LEGACY_STORAGE_KEY = 'shj-conquest-v1';
export const MAX_SCORE = 170;

/** 五级足迹笔刷 + 擦除；颜色为地图填色（纸面固定暖色系） */
export const LEVELS = [
  { id: 0, name: '未到', action: '擦除', desc: '清除标记', score: 0, color: '#e8dec9', text: '#958873' },
  { id: 1, name: '路过', action: '路过', desc: '车窗外的一次经过', score: 1, color: '#c2ccbb', text: '#3f4a40' },
  { id: 2, name: '出差', action: '出差', desc: '去过但没空玩', score: 2, color: '#86a1b2', text: '#f9f4e8' },
  { id: 3, name: '游玩', action: '游玩', desc: '专门去旅行打卡', score: 3, color: '#dd8a4f', text: '#fff8ee' },
  { id: 4, name: '短居', action: '短居', desc: '住过一个月以上', score: 4, color: '#c05a30', text: '#fff8ee' },
  { id: 5, name: '居住', action: '居住', desc: '在此长住过', score: 5, color: '#2f4d42', text: '#f6ecd2' },
];

export const TITLES = [
  { min: 0, name: '足不出户' },
  { min: 1, name: '初出茅庐' },
  { min: 4, name: '渐入佳境' },
  { min: 8, name: '短途旅人' },
  { min: 13, name: '半壁江山' },
  { min: 19, name: '山川行者' },
  { min: 26, name: '山河故人' },
  { min: 32, name: '近在咫尺' },
  { min: 34, name: '行者无疆' },
];

export const REGION_ORDER = ['华北', '东北', '华东', '华中', '华南', '西南', '西北'];

export const REGION_TOTAL = {};
for (const p of ATLAS_MAP.provinces) REGION_TOTAL[p.region] = (REGION_TOTAL[p.region] || 0) + 1;

/** 使用引线标注的省区（以及台湾）：标签落在浅色底图上，始终使用深墨色并带纸色描边 */
export function isOuterLabel(p) {
  return Boolean(p.label.leader) || p.id === '710000';
}

export function labelColor(id, lv, provinceMap) {
  if (!lv) return '#948772';
  const p = provinceMap?.get(id);
  const outer = p ? isOuterLabel(p) : (id === '710000');
  return outer ? '#3a3025' : (LEVELS[lv] || LEVELS[0]).text;
}

export const TINY_IDS = ['110000', '120000', '310000', '810000', '820000'];

const COASTAL = ['210000', '130000', '120000', '370000', '320000', '310000', '330000', '350000', '440000', '450000', '460000', '710000', '810000', '820000'];
const WEST = ['650000', '540000', '630000', '620000', '640000'];
const MUNI = ['110000', '120000', '310000', '500000'];
const ISLANDS = ['710000', '810000', '820000'];

export const BADGES = [
  { key: 'coast', icon: '海', name: '沿海一线', desc: '沿海省区点亮 6 个', test: (s) => COASTAL.filter((id) => s[id]).length >= 6 },
  { key: 'west', icon: '西', name: '西部远征', desc: '新疆、西藏、青海、甘肃、宁夏点亮 3 个', test: (s) => WEST.filter((id) => s[id]).length >= 3 },
  { key: 'muni', icon: '直', name: '直辖四城', desc: '北京、上海、天津、重庆全部点亮', test: (s) => MUNI.every((id) => s[id]) },
  { key: 'island', icon: '岛', name: '宝岛双城', desc: '台湾、香港、澳门全部点亮', test: (s) => ISLANDS.every((id) => s[id]) },
  { key: 'poles', icon: '极', name: '两极穿越', desc: '最北的黑龙江与最南的海南都点亮', test: (s) => Boolean(s['230000'] && s['460000']) },
  { key: 'seven', icon: '满', name: '大区满贯', desc: '七大地理区全部点亮', test: (s) => REGION_ORDER.every((r) => ATLAS_MAP.provinces.some((p) => p.region === r && s[p.id])) },
  { key: 'deep', icon: '居', name: '深度旅居', desc: '短居 + 居住的省区达到 5 个', test: (s) => ATLAS_MAP.provinces.filter((p) => (s[p.id] || 0) >= 4).length >= 5 },
  { key: 'all', icon: '疆', name: '行者无疆', desc: '34 个省级行政区全部点亮', test: (s) => ATLAS_MAP.provinces.every((p) => s[p.id]) },
];

/** 演示用示例足迹：19 个省区，6 大地理区 */
export const SAMPLE_STATE = {
  '330000': 5, '310000': 4, '320000': 3, '340000': 3, '350000': 3, '370000': 2,
  '110000': 3, '120000': 1, '130000': 1, '440000': 2, '450000': 3, '530000': 3,
  '510000': 3, '500000': 3, '610000': 3, '410000': 2, '360000': 1, '420000': 1, '430000': 1,
};

/** 省份名称 → adcode（支持「安徽省 / 北京 / 内蒙古自治区 / 香港特别行政区」等写法） */
export function provinceIdFromName(name) {
  const n = String(name || '').trim();
  if (!n) return '';
  for (const p of ATLAS_MAP.provinces) {
    if (n === p.short || n.startsWith(p.short)) return p.id;
  }
  return '';
}

/** 清洗任意来源的等级映射：仅保留合法省区与 1–5 的整数等级 */
export function sanitizeState(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const valid = new Set(ATLAS_MAP.provinces.map((p) => p.id));
  for (const [id, lv] of Object.entries(raw)) {
    const n = Number(lv);
    if (valid.has(id) && Number.isInteger(n) && n >= 1 && n <= 5) out[id] = n;
  }
  return out;
}

/**
 * 根据漫迹足迹生成图志初始状态。
 * 同一省区只要有足迹就点亮为「游玩」，之后可在面板里改成路过 / 出差 / 短居 / 居住。
 * 返回 { state, provinces }，provinces 为命中的省区短名列表。
 */
export function atlasFromFootprints(footprints) {
  const hit = new Map();
  for (const fp of footprints || []) {
    const id = provinceIdFromName(fp?.province) || provinceIdFromName(fp?.address);
    if (!id) continue;
    hit.set(id, (hit.get(id) || 0) + 1);
  }
  const state = {};
  const names = [];
  for (const p of ATLAS_MAP.provinces) {
    if (hit.has(p.id)) {
      state[p.id] = 3; // 游玩：最中性的默认档位，不臆测居住/出差
      names.push(p.short);
    }
  }
  return { state, provinces: names };
}

/** 计算得分、称号、大区与徽章 */
export function computeAtlas(state) {
  const s = state || {};
  let score = 0;
  let lit = 0;
  let depth = 0;
  const regionLit = {};
  for (const r of REGION_ORDER) regionLit[r] = 0;
  for (const p of ATLAS_MAP.provinces) {
    const lv = s[p.id] || 0;
    if (!lv) continue;
    score += (LEVELS[lv] || LEVELS[0]).score;
    lit += 1;
    regionLit[p.region] += 1;
    if (lv >= 4) depth += 1;
  }
  const regionsTouched = REGION_ORDER.filter((r) => regionLit[r] > 0).length;
  const regionsFull = REGION_ORDER.filter((r) => regionLit[r] === REGION_TOTAL[r]).length;
  const pct = Math.round((lit / 34) * 100);

  let titleIdx = 0;
  TITLES.forEach((t, i) => { if (lit >= t.min) titleIdx = i; });
  const title = TITLES[titleIdx];
  const next = TITLES[titleIdx + 1] || null;

  const unlocked = BADGES.filter((b) => b.test(s));
  return {
    score,
    lit,
    depth,
    pct,
    regionsTouched,
    regionsFull,
    regionLit,
    title,
    titleIdx,
    next,
    nextNeed: next ? next.min - lit : 0,
    unlocked,
    unlockedKeys: new Set(unlocked.map((b) => b.key)),
  };
}
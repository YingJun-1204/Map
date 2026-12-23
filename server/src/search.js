import { getAmapKey } from './settings.js';
import { wgs84ToGcj02 } from './coord.js';

export function searchProvider() {
  return getAmapKey() ? 'amap' : 'photon';
}

// 高德错误码 → 面向用户的说明
const AMAP_ERRORS = {
  INVALID_USER_KEY: '高德 Key 无效，请检查 AMAP_KEY 配置',
  INVALID_USER_SCODE: '高德 Key 类型不对，请确认申请的是「Web服务」Key',
  DAILY_QUERY_OVER_LIMIT: '高德搜索今日配额已用完，请明天再试或更换 Key',
  INSUFFICIENT_PRIVILEGES: '高德 Key 权限不足，请检查 Key 配置',
};

function amapErrorMessage(data) {
  return AMAP_ERRORS[data?.infocode] || `高德搜索失败：${data?.info || data?.infocode || '未知错误'}`;
}

/** 校验一个候选高德 Key 是否可用（用于本地版「设置自己的 Key」） */
export async function verifyAmapKey(key) {
  const u = new URL('https://restapi.amap.com/v3/place/text');
  u.searchParams.set('key', key);
  u.searchParams.set('keywords', '北京');
  u.searchParams.set('offset', '1');
  u.searchParams.set('page', '1');
  let data;
  try {
    data = await fetchJson(u, 8000);
  } catch {
    throw new Error('无法连接高德服务，请检查网络后重试');
  }
  if (data.status !== '1') throw new Error(amapErrorMessage(data));
  return true;
}

async function fetchJson(url, timeout = 8000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    headers: { 'User-Agent': 'ShanhaiJi/1.0 (personal travel map)', Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`上游服务返回 HTTP ${res.status}`);
  return res.json();
}

const str = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('') : '');

/** 高德 Web 服务 POI 关键字搜索（返回坐标已是 GCJ-02） */
async function searchAmap(q) {
  const key = getAmapKey();
  const u = new URL('https://restapi.amap.com/v3/place/text');
  u.searchParams.set('key', key);
  u.searchParams.set('keywords', q);
  u.searchParams.set('offset', '8');
  u.searchParams.set('page', '1');
  u.searchParams.set('extensions', 'base');
  const data = await fetchJson(u);
  if (data.status !== '1') throw new Error(amapErrorMessage(data));
  return (data.pois || [])
    .map((p) => {
      const [lngStr, latStr] = String(p.location || '').split(',');
      const lng = Number(lngStr);
      const lat = Number(latStr);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
      const province = str(p.pname);
      const city = str(p.cityname) || province;
      const typeParts = String(p.type || '').split(';').filter(Boolean);
      return {
        id: `amap:${p.id || `${lng},${lat}`}`,
        name: str(p.name) || '未知地点',
        address: str(p.address),
        province,
        city,
        district: str(p.adname),
        type: typeParts.slice(0, 2).join(' · '),
        lat,
        lng,
        source: 'amap',
      };
    })
    .filter(Boolean);
}

// Photon 在部分中文地址里返回省级简称（如 ZJ），这里补全成中文省名
const PROVINCE_ABBR = {
  BJ: '北京市', TJ: '天津市', HE: '河北省', SX: '山西省', NM: '内蒙古自治区', LN: '辽宁省', JL: '吉林省',
  HL: '黑龙江省', SH: '上海市', JS: '江苏省', ZJ: '浙江省', AH: '安徽省', FJ: '福建省', JX: '江西省',
  SD: '山东省', HA: '河南省', HB: '湖北省', HN: '湖南省', GD: '广东省', GX: '广西壮族自治区', HI: '海南省',
  CQ: '重庆市', SC: '四川省', GZ: '贵州省', YN: '云南省', XZ: '西藏自治区', SN: '陕西省', GS: '甘肃省',
  QH: '青海省', NX: '宁夏回族自治区', XJ: '新疆维吾尔自治区', TW: '台湾省', HK: '香港特别行政区', MO: '澳门特别行政区',
};

function normalizeProvince(raw) {
  const s = String(raw || '').trim();
  return PROVINCE_ABBR[s.toUpperCase()] || s;
}

// OSM 的 osm_key/osm_value → 中文类型标签（Photon 回退模式下展示用）
const OSM_TYPE_LABELS = {
  'tourism:attraction': '景点', 'tourism:museum': '博物馆', 'tourism:viewpoint': '观景台', 'tourism:artwork': '艺术装置',
  'tourism:hotel': '酒店', 'tourism:guest_house': '民宿', 'tourism:gallery': '美术馆', 'tourism:zoo': '动物园',
  'tourism:aquarium': '水族馆', 'tourism:theme_park': '主题公园', 'tourism:picnic_site': '野餐点', 'tourism:information': '游客中心',
  'historic:castle': '城堡', 'historic:monument': '纪念碑', 'historic:ruins': '遗址', 'historic:temple': '寺庙',
  'historic:city_gate': '城门', 'historic:memorial': '纪念馆', 'historic:yes': '历史古迹', 'historic:building': '历史建筑',
  'amenity:restaurant': '餐厅', 'amenity:cafe': '咖啡馆', 'amenity:school': '学校', 'amenity:university': '大学',
  'amenity:hospital': '医院', 'amenity:place_of_worship': '宗教场所', 'amenity:bus_station': '汽车站', 'amenity:theatre': '剧院',
  'amenity:library': '图书馆', 'amenity:marketplace': '市场', 'amenity:townhall': '市政厅', 'amenity:bank': '银行',
  'leisure:park': '公园', 'leisure:garden': '花园', 'leisure:nature_reserve': '自然保护区', 'leisure:stadium': '体育场',
  'natural:peak': '山峰', 'natural:water': '水域', 'natural:bay': '海湾', 'natural:beach': '海滩', 'natural:island': '岛屿',
  'natural:wood': '森林', 'natural:waterfall': '瀑布', 'natural:cave_entrance': '溶洞', 'natural:spring': '泉',
  'natural:lake': '湖泊', 'natural:mountain_range': '山脉', 'natural:volcano': '火山', 'natural:glacier': '冰川',
  'railway:station': '火车站', 'railway:halt': '车站', 'aeroway:aerodrome': '机场', 'aeroway:terminal': '航站楼',
  'building:yes': '建筑', 'building:museum': '博物馆', 'building:hotel': '酒店', 'building:commercial': '商业建筑',
  'building:train_station': '车站', 'building:university': '大学', 'building:hospital': '医院',
  'place:city': '城市', 'place:town': '城镇', 'place:village': '村庄', 'place:county': '区县', 'place:state': '省/州',
  'place:province': '省', 'place:country': '国家', 'place:suburb': '城区', 'place:quarter': '街区', 'place:neighbourhood': '街区',
  'place:residential': '住宅区', 'place:island': '岛屿', 'place:municipality': '直辖市', 'place:district': '城区',
  'highway:pedestrian': '步行街', 'highway:residential': '街道', 'highway:tertiary': '道路', 'highway:secondary': '道路',
  'highway:primary': '道路', 'highway:footway': '步道', 'highway:service': '道路', 'highway:unclassified': '道路',
  'waterway:river': '河流', 'waterway:stream': '溪流', 'waterway:canal': '运河', 'bridge:yes': '桥梁',
  'shop:mall': '商场', 'shop:supermarket': '超市', 'junction:yes': '路口',
};
const OSM_KEY_LABELS = {
  tourism: '景点', historic: '历史古迹', amenity: '生活服务', leisure: '休闲', natural: '自然', railway: '铁路',
  aeroway: '机场', building: '建筑', place: '地点', highway: '道路', waterway: '水系', shop: '购物', landuse: '区域',
  bridge: '桥梁', man_made: '设施', junction: '路口', boundary: '行政区',
};
const LOW_VALUE_PLACE = new Set(['residential', 'neighbourhood', 'quarter', 'city_block', 'hamlet', 'isolated_dwelling', 'farm', 'allotments']);
const GOOD_KEYS = new Set(['tourism', 'historic', 'leisure', 'natural', 'amenity', 'railway', 'aeroway', 'bridge', 'waterway', 'shop']);
const GOOD_PLACES = { city: 16, town: 12, county: 10, province: 10, state: 10, municipality: 14, district: 8, suburb: 4, island: 6 };

/** 免 Key 搜索时的相关度打分：国内优先、名称匹配优先，住宅区/普通道路等低价值结果降权 */
function scorePhotonResult(r, q, p) {
  let s = r.inChina ? 100 : 0;
  const name = r.name.toLowerCase();
  const ql = q.toLowerCase();
  if (name === ql) s += 30;
  else if (name.startsWith(ql)) s += 18;
  else if (name.includes(ql)) s += 10;
  if (GOOD_KEYS.has(p.osm_key)) s += 20;
  if (p.osm_key === 'building') s += 6;
  if (p.osm_key === 'place') {
    s += GOOD_PLACES[p.osm_value] ?? 0;
    if (LOW_VALUE_PLACE.has(p.osm_value)) s -= 25;
  }
  if (p.osm_key === 'highway') s -= 12;
  if (p.osm_key === 'landuse' || p.osm_key === 'man_made') s -= 5;
  return s;
}

/** Photon（基于 OpenStreetMap，免 Key）：返回 WGS-84，需要转成 GCJ-02 */
async function searchPhoton(q) {
  // 注意：Photon 不支持 lang=zh（会返回 400），默认会带出中文地名
  const u = new URL('https://photon.komoot.io/api/');
  u.searchParams.set('q', q);
  u.searchParams.set('limit', '10');
  const data = await fetchJson(u);
  const results = [];
  for (const feature of data.features || []) {
    const coords = feature?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const p = feature.properties || {};
    const name = p.name || p.street || [p.city, p.county].filter(Boolean).join('') || q;
    const province = normalizeProvince(p.state);
    const city = p.city || p.county || province;
    const parts = [];
    for (const part of [p.state, p.city, p.county, p.district, p.street, p.housenumber]) {
      if (part && !parts.includes(part)) parts.push(part);
    }
    const [gcjLng, gcjLat] = wgs84ToGcj02(coords[0], coords[1]);
    const item = {
      id: `photon:${p.osm_id || `${coords[0]},${coords[1]}`}`,
      name,
      address: parts.join(' '),
      province,
      city,
      district: p.district || p.county || '',
      type: OSM_TYPE_LABELS[`${p.osm_key}:${p.osm_value}`] || OSM_KEY_LABELS[p.osm_key] || '',
      lat: gcjLat,
      lng: gcjLng,
      source: 'photon',
      inChina: p.country === '中国' || p.countrycode === 'CN',
    };
    results.push({ item, score: scorePhotonResult(item, q, p) });
  }
  results.sort((a, b) => b.score - a.score);
  // 同名同城去重
  const seen = new Set();
  const out = [];
  for (const { item } of results) {
    const key = `${item.name}|${item.city}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= 10) break;
  }
  return out;
}

export async function searchPlaces(q) {
  return searchProvider() === 'amap' ? searchAmap(q) : searchPhoton(q);
}

/** 逆地理编码（仅高德可用） */
export async function reverseGeocode(lng, lat) {
  const key = getAmapKey();
  if (!key) return null;
  const u = new URL('https://restapi.amap.com/v3/geocode/regeo');
  u.searchParams.set('key', key);
  u.searchParams.set('location', `${Number(lng).toFixed(6)},${Number(lat).toFixed(6)}`);
  u.searchParams.set('extensions', 'all');
  u.searchParams.set('radius', '300');
  const data = await fetchJson(u);
  if (data.status !== '1' || !data.regeocode) return null;
  const rg = data.regeocode;
  const ac = rg.addressComponent || {};
  const province = str(ac.province);
  const city = str(ac.city) || province;
  const district = str(ac.district);
  const township = str(ac.township);
  const neighborhood = str(ac.neighborhood?.name);
  const building = str(ac.building?.name);
  const pois = Array.isArray(rg.pois) ? rg.pois : [];
  const aois = Array.isArray(rg.aois) ? rg.aois : [];
  const firstPoi = pois.find((p) => str(p?.name)) || {};
  const firstAoi = aois.find((a) => str(a?.name)) || {};
  return {
    address: str(rg.formatted_address),
    province,
    city,
    district,
    township,
    neighborhood,
    building,
    name: str(firstPoi.name) || str(firstAoi.name),
    type: str(firstPoi.type) || str(firstAoi.type),
    adcode: str(ac.adcode),
  };
}
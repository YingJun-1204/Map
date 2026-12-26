import L from 'leaflet';
import {
  greatCirclePoints, haversineKm, normalizeRouteMode, resolveRouteMode, groundCurveScreenPts,
} from './routes.js';

/**
 * 迷雾探索图层（WebGL 水墨立体云海版）
 * ---------------------------------------------------------------------------
 * 参考《影之刃零》地图的迷雾观感：未踏足处不是一块蒙版或均匀噪点，而是成团成缕、
 * 有受光面与背光面的立体云海；足迹所在之处像敲响铃铛一样被「拨开」——
 * 一圈涟漪之后，风从落点向外把云团推开、翻卷、变薄，波前透出一线月光，云散见月明。
 *
 * 实现：
 *   · 原生 WebGL Fragment Shader（不引入 Three.js），全屏画布挂在 Leaflet 的
 *     自定义 fogPane（z-index 350：瓦片之上、连线与标记之下，不拦截地图事件）；
 *   · 3 层云海：域扭曲（Domain Warping）+ 双层 fbm → smoothstep 塑成积云团块 →
 *     朝光方向导数（偏移采样明暗差）做假方向光照，层与层之间不同尺度、流速、视差；
 *   · 地理附着：视口左上角的投影坐标传入 Shader，拖动地图时远景云层慢于近景（视差），
 *     缩放时云团随缩放比例变大并在高倍后收敛为细云，不会死贴在屏幕上；
 *   · 已点亮区域：对所有可见足迹做平滑并集距离场（Smooth Minimum SDF），再用低频噪声
 *     扰动距离场边缘，得到云絮吞吐的不规则边界；边界外侧留厚度阴影，内侧允许极轻薄
 *     的游云尾飘过；
 *   · 解锁动画（1.8s，整体 easeOutExpo）：涟漪微光 → 风场推开云雾（径向推力 + 涡流 +
 *     月光透云亮边）→ 云散定型；
 *   · 不支持 WebGL 时降级为 Canvas 2D 的柔化版（雾底 + 不规则擦亮 + 涟漪/亮边）。
 */

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const mod = (v, m) => ((v % m) + m) % m;
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
const smoothstepJs = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * 还原 Leaflet 离散缩放动画的 CSS 缓动曲线 cubic-bezier(0, 0, 0.25, 1)（250ms）。
 * 曲线：x(u) = 0.75u² + 0.25u³，y(u) = 3u² - 2u³；给定时间进度 t 反解 u 再取 y。
 */
function zoomEase(t) {
  t = clamp(t, 0, 1);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  let lo = 0;
  let hi = 1;
  let u = t;
  for (let i = 0; i < 14; i += 1) {
    const x = 0.75 * u * u + 0.25 * u * u * u;
    if (Math.abs(x - t) < 1e-5) break;
    if (x < t) lo = u; else hi = u;
    u = (lo + hi) / 2;
  }
  return u * u * (3 - 2 * u);
}

/** Leaflet 离散缩放动画（CSS transition）时长（毫秒） */
const ZOOM_ANIM_MS = 250;

/** 「拨开云雾见月明」解锁动画总时长（毫秒） */
const REVEAL_MS = 1800;
/** Shader 里 uniform 数组的容量：可见足迹点 / 同时活跃的解锁动画 */
const MAX_POINTS = 64;
const MAX_REVEALS = 8;

const ANCHOR = L.latLng(35.0, 105.0); // 投影坐标的参考锚点：让 world 偏移数值保持很小，避免高缩放时抖动

/** 三层云海的基准尺度（zoom 4.6 时，每 1 个噪声 tile 对应的 CSS 像素）、视差与流速（tile / 秒） */
const LAYERS = {
  cells: [520, 300, 170],
  parallax: [0.68, 0.86, 1.0],
  drift: [
    [0.0075, 0.0028],
    [-0.0062, 0.0095],
    [0.015, -0.010],
  ],
  refZoom: 4.6,
};

const rgb = (r, g, b) => new Float32Array([r / 255, g / 255, b / 255]);

/**
 * 配色：
 *   light —— 宣纸白 + 极淡青灰阴影，干净通透、国风留白，不发黄发褐；
 *   dark  —— 墨黑 + 黛蓝云底 + 月白/微冷银灰的受光亮边，暗夜月照云海。
 */
const PALETTES = {
  light: {
    hi: rgb(255, 255, 253),
    mid: rgb(243, 246, 247),
    sh: rgb(218, 227, 232),
    deep: rgb(193, 206, 214),
    baseMix: [0.42, 0.90],
    glowA: rgb(238, 197, 126), // 淡金
    glowB: rgb(217, 112, 63), // 朱砂
    rim: rgb(255, 246, 224),
    css: { a: '#f4f7f7', b: '#e3ebee', glowA: '238,197,126', glowB: '217,112,63', glow: '#fff3d6' },
  },
  dark: {
    hi: rgb(238, 244, 252),
    mid: rgb(126, 147, 172),
    sh: rgb(38, 53, 76),
    deep: rgb(10, 15, 25),
    baseMix: [0.06, 0.38],
    glowA: rgb(236, 242, 253), // 月白
    glowB: rgb(250, 226, 176), // 微金
    rim: rgb(210, 226, 248),
    css: { a: '#172233', b: '#0b111b', glowA: '236,242,253', glowB: '250,226,176', glow: '#dce8fb' },
  },
};

/** 擦亮半径（CSS 像素）随缩放级别增长 */
function radiusForZoom(z) {
  return clamp(104 * Math.pow(1.3, z - 4.6), 64, 320);
}

/** 路线两侧拨开的窄走廊半宽（CSS 像素）：随缩放略增，保持「能看清轨迹」但不做大片真空 */
function routeHalfWidthForZoom(z) {
  return clamp(24 * Math.pow(1.08, z - 5.5), 20, 34);
}

/* ---------------------------- 可平铺噪声贴图 ---------------------------- */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TILE = 256;
/**
 * 生成可无缝平铺的多尺度值噪声，并归一化为 z-score（均值 0、标准差 1）。
 * octaves 越少越平滑圆润（用于积云的大团块与域扭曲）；越多细节越碎（用于云絮）。
 */
function makeNoiseTile(seed, octaves = 4, basePeriod = 3, gain = 0.5) {
  const rand = mulberry32(seed);
  const raw = new Float32Array(TILE * TILE);
  let ampSum = 0;
  for (let o = 0, period = basePeriod, amp = 1; o < octaves; o += 1, period *= 2, amp *= gain) {
    const grid = new Float32Array(period * period);
    for (let i = 0; i < grid.length; i += 1) grid[i] = rand();
    for (let y = 0; y < TILE; y += 1) {
      const gy = (y / TILE) * period;
      const y0 = gy | 0;
      const fy0 = gy - y0;
      const fy = fy0 * fy0 * (3 - 2 * fy0);
      const y1 = (y0 + 1) % period;
      const row0 = y0 * period;
      const row1 = y1 * period;
      const out = y * TILE;
      for (let x = 0; x < TILE; x += 1) {
        const gx = (x / TILE) * period;
        const x0 = gx | 0;
        const fx0 = gx - x0;
        const fx = fx0 * fx0 * (3 - 2 * fx0);
        const x1 = (x0 + 1) % period;
        const a = grid[row0 + x0] + (grid[row0 + x1] - grid[row0 + x0]) * fx;
        const b = grid[row1 + x0] + (grid[row1 + x1] - grid[row1 + x0]) * fx;
        raw[out + x] += (a + (b - a) * fy) * amp;
      }
    }
    ampSum += amp;
  }
  let sum = 0;
  for (let i = 0; i < raw.length; i += 1) { raw[i] /= ampSum; sum += raw[i]; }
  const mean = sum / raw.length;
  let varc = 0;
  for (let i = 0; i < raw.length; i += 1) { const dv = raw[i] - mean; varc += dv * dv; }
  const std = Math.sqrt(varc / raw.length) || 1;
  for (let i = 0; i < raw.length; i += 1) raw[i] = (raw[i] - mean) / std;
  return raw;
}

/**
 * RGBA 四通道噪声贴图（256×256，REPEAT 平铺）：
 *   R = 云形大团块（2 octave，圆润的积云轮廓），G/B = 域扭曲向量（2 octave），
 *   A = 细节云絮（3 octave，高频小起伏）。
 * z-score 映射到 0..1（0.5 ± 0.24），在 Shader 里再通过 smoothstep 塑形。
 */
let NOISE_DATA = null;
function noiseTextureData() {
  if (NOISE_DATA) return NOISE_DATA;
  const channels = [
    { seed: 20261224, octaves: 2, period: 3, gain: 0.42 }, // R 云形
    { seed: 77123, octaves: 2, period: 3, gain: 0.42 }, // G 扭曲 x
    { seed: 99137, octaves: 2, period: 3, gain: 0.42 }, // B 扭曲 y
    { seed: 41119, octaves: 3, period: 4, gain: 0.5 }, // A 细节
  ];
  const out = new Uint8Array(TILE * TILE * 4);
  for (let c = 0; c < 4; c += 1) {
    const cfg = channels[c];
    const tile = makeNoiseTile(cfg.seed, cfg.octaves, cfg.period, cfg.gain);
    for (let i = 0; i < TILE * TILE; i += 1) {
      out[i * 4 + c] = Math.round(clamp(0.5 + tile[i] * 0.24, 0, 1) * 255);
    }
  }
  NOISE_DATA = out;
  return out;
}

/* ------------------------------ GLSL 源码 ------------------------------ */

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

#define MAX_PTS 64
#define MAX_REVEAL 8

varying vec2 v_uv;

uniform sampler2D u_noise;
uniform sampler2D u_routeMask; // 路线走廊蒙版：alpha = 离路线越近越亮
uniform float u_routeOn;     // 是否有可见连线（0/1），无连线时采样结果乘 0
uniform vec2  u_css;         // 视口 CSS 尺寸
uniform float u_time;        // 秒
uniform float u_fade;        // 迷雾显隐总控 0..1

uniform vec4  u_pts[MAX_PTS];     // x, y (CSS px, y 向下), 擦亮半径, 解锁进度(-1 表示常态)
uniform int   u_cnt;
uniform vec4  u_reveal[MAX_REVEAL]; // x, y, 基准半径, 解锁进度 0..1
uniform int   u_revealCnt;

uniform vec2  u_world1;      // 视口左上角相对锚点的世界像素（mod 520）
uniform vec2  u_world2;      // 同上（mod 185）

uniform float u_cellA;
uniform float u_cellB;
uniform float u_cellC;
uniform vec2  u_offA;
uniform vec2  u_offB;
uniform vec2  u_offC;
uniform vec2  u_driftA;
uniform vec2  u_driftB;
uniform vec2  u_driftC;

uniform vec3  u_cHi;
uniform vec3  u_cMid;
uniform vec3  u_cSh;
uniform vec3  u_cDeep;
uniform vec2  u_baseMix;   // 底雾从 deep→sh 混到 mid 的比例区间（浅色更通透，深色更沉）
uniform vec3  u_glowA;
uniform vec3  u_glowB;
uniform vec3  u_rim;

vec4 nz(vec2 p) { return texture2D(u_noise, p); }

/**
 * 单层云：域扭曲 → 平滑积云团块 + 细节云絮 → smoothstep 塑形 → 朝光方向导数做假方向明暗。
 * 返回 vec4(puff, n, deriv, d2.a)
 *   puff  : 0..1 团块轮廓（蓬松积云）
 *   n     : 0..1 原始混合密度
 *   deriv : 朝光方向导数，>0 表示迎光（密度朝光源递减）
 */
vec4 cloudAt(vec2 p, vec2 lightStep) {
  vec4 w1 = nz(p * 0.45 + vec2(0.37, 0.61));
  vec2 q = p + (w1.gb - 0.5) * 0.26;
  vec4 d1 = nz(q);
  vec4 d2 = nz(q * 1.9 + vec2(3.9, 7.3));
  float n = d1.r * 0.82 + d2.a * 0.18;
  // 阶跃平滑：把连续的噪声捏成有轮廓、有鼓起感的积云团块
  float puff = smoothstep(0.40, 0.58, n);
  float nl = nz(q + lightStep).r;
  float deriv = d1.r - nl;
  return vec4(puff, n, deriv, d2.a);
}

vec3 shadeCloud(float lit, float puff) {
  vec3 c = mix(u_cDeep, u_cSh, smoothstep(0.0, 0.32, lit));
  c = mix(c, u_cMid, smoothstep(0.24, 0.66, lit));
  c = mix(c, u_cHi, smoothstep(0.60, 0.96, lit) * (0.55 + 0.45 * puff));
  return c;
}

void main() {
  vec2 px = vec2(v_uv.x, 1.0 - v_uv.y) * u_css;

  /* ---------- 1. 解锁动画：涟漪 / 风场 / 亮边 ---------- */
  vec3 glowPrem = vec3(0.0);
  float glowAlpha = 0.0;
  vec2 windDisp = vec2(0.0);
  float rimTot = 0.0;

  for (int i = 0; i < MAX_REVEAL; i++) {
    if (i >= u_revealCnt) break;
    vec4 rv = u_reveal[i];
    float t = rv.w;
    if (t < 0.0 || t >= 1.0) continue;
    vec2 dv = px - rv.xy;
    float dist = length(dv);
    float R = max(rv.z, 24.0);
    if (dist > R * 2.6 + 150.0) continue;
    vec2 dirv = dv / max(dist, 1.0);
    vec2 tang = vec2(-dirv.y, dirv.x);

    // 阶段一（0 ~ 0.3s）：极细的水墨声波涟漪 + 中心微微提亮
    float p1 = clamp(t / 0.175, 0.0, 1.0);
    float e1 = 1.0 - (1.0 - p1) * (1.0 - p1) * (1.0 - p1);
    float ripR = R * 0.62 * e1;
    float ripW = 2.0 + 3.5 * p1;
    float dr = dist - ripR;
    float ring = exp(-(dr * dr) / (ripW * ripW)) * (1.0 - p1) * smoothstep(0.0, 0.03, t);
    float dr2 = dist - ripR * 0.58;
    float ring2 = exp(-(dr2 * dr2) / (ripW * ripW * 5.0)) * (1.0 - p1) * 0.55 * smoothstep(0.02, 0.06, t);
    float cg = exp(-(dist * dist) / max(R * R * 0.16, 1.0)) * (1.0 - smoothstep(0.0, 0.26, t)) * 0.55;
    vec3 rcol = mix(u_glowA, u_glowB, clamp(p1 * 1.15, 0.0, 1.0));
    float rg = clamp(ring + ring2, 0.0, 0.92);
    if (rg > 0.002) {
      glowPrem = rcol * rg + glowPrem * (1.0 - rg);
      glowAlpha = rg + glowAlpha * (1.0 - rg);
    }
    if (cg > 0.002) {
      glowPrem = u_glowA * cg + glowPrem * (1.0 - cg);
      glowAlpha = cg + glowAlpha * (1.0 - cg);
    }

    // 阶段二（0.15s ~ 1.4s）：径向推力场 + 轻微涡流，把云团向外拨开、翻卷
    float wT = clamp((t - 0.083) / 0.694, 0.0, 1.0);
    if (wT > 0.0 && wT < 1.0) {
      float eW = 1.0 - pow(1.0 - wT, 2.6);
      float rW = R * (0.55 + 1.0 * eW) + 8.0;
      float env = smoothstep(0.0, 0.12, wT) * (1.0 - smoothstep(0.70, 1.0, wT));
      float width = R * 0.40 + 30.0;
      float qq = (dist - rW) / width;
      float pI = exp(-qq * qq) * env;
      windDisp += (dirv + tang * 0.42) * pI * (R * 0.55 + 26.0);
      float rimQ = (dist - rW) / (width * 0.40);
      rimTot = max(rimTot, exp(-rimQ * rimQ) * env);
    }
  }

  /* ---------- 2. 三层视差云海（采样坐标先减去风场位移 → 云被向外推开） ---------- */
  vec2 pA = px / u_cellA - windDisp * 0.80 / u_cellA + u_offA + u_driftA * u_time;
  vec2 pB = px / u_cellB - windDisp * 1.05 / u_cellB + u_offB + u_driftB * u_time;
  vec2 pC = px / u_cellC - windDisp * 1.40 / u_cellC + u_offC + u_driftC * u_time;

  vec4 cA = cloudAt(pA, vec2(-22.0, -28.0) / u_cellA);
  vec4 cB = cloudAt(pB, vec2(-16.0, -20.0) / u_cellB);
  vec4 cC = cloudAt(pC, vec2(-9.0, -11.0) / u_cellC);

  float litA = clamp(0.50 + cA.z * 4.2 + (cA.y - 0.5) * 0.35, 0.0, 1.0);
  float litB = clamp(0.50 + cB.z * 4.2 + (cB.y - 0.5) * 0.35, 0.0, 1.0);
  float litC = clamp(0.50 + cC.z * 4.2 + (cC.y - 0.5) * 0.35, 0.0, 1.0);

  // 底雾：保持几乎不透明（逻辑遮蔽），同时给云海打底体积
  float big = clamp(cA.y * 0.62 + cB.y * 0.38, 0.0, 1.0);
  float bigSoft = smoothstep(0.34, 0.68, big);
  vec3 baseLo = mix(u_cDeep, u_cSh, 0.50);
  vec3 col = mix(baseLo, u_cMid, mix(u_baseMix.x, u_baseMix.y, bigSoft));
  float alpha = 0.984 + 0.014 * bigSoft;

  // 远 → 中 → 近，逐层覆盖
  float aA = cA.x * 0.62;
  col = mix(col, shadeCloud(litA, cA.x), aA);
  alpha = alpha + aA * (1.0 - alpha);

  float aB = cB.x * 0.50;
  col = mix(col, shadeCloud(litB, cB.x), aB);
  alpha = alpha + aB * (1.0 - alpha);

  float aC = cC.x * 0.36;
  col = mix(col, shadeCloud(litC, cC.x), aC);
  alpha = alpha + aC * (1.0 - alpha);

  /* ---------- 3. 足迹并集 SDF / 路线走廊 + 噪声扰动边界 + 边缘立体感 ---------- */
  vec4 e1 = nz((px + u_world1) / 520.0 + vec2(0.0, u_time * 0.0022));
  vec4 e2 = nz((px + u_world2) / 185.0 + vec2(3.1, -u_time * 0.0065));

  float clearMask = 0.0;
  float boundaryProx = 0.0;
  float dug = 0.0;
  if (u_cnt > 0) {
    float d = 1.0e4;
    for (int i = 0; i < MAX_PTS; i++) {
      if (i >= u_cnt) break;
      vec4 pt = u_pts[i];
      float di = length(px - pt.xy) - pt.z;
      // 平滑最小（polynomial smooth min）：相邻足迹自然融合成片
      float h = clamp(0.5 + 0.5 * (di - d) / 44.0, 0.0, 1.0);
      d = mix(di, d, h) - 44.0 * h * (1.0 - h);
    }
    // 低频噪声扰动距离场边缘：丝缕吞吐的不规则云絮边，而不是正圆羽化
    float sd = d + (e1.r - 0.5) * 200.0 + (e2.b - 0.5) * 80.0;
    float edgeW = 42.0 + 26.0 * e2.a;
    clearMask = 1.0 - smoothstep(-edgeW, edgeW, sd);
    boundaryProx = smoothstep(-250.0, -6.0, sd);
    dug = smoothstep(-12.0, 42.0, sd) * (1.0 - smoothstep(42.0, 170.0, sd)) * 0.48;
  }

  // 路线走廊：只沿航线窄幅拨开云雾，蒙版 alpha 越高越靠近轨迹；用缩小振幅的低频噪声咬出云絮边，
  // 走廊中心（rm≈1）始终完全透出，边缘则参差吞吐，避免生硬的等宽真空带
  float rm = texture2D(u_routeMask, v_uv).a * u_routeOn;
  float routeNoise = ((e2.b - 0.5) * 0.60 + (e1.r - 0.5) * 0.28) * u_routeOn;
  float clearRoute = smoothstep(0.42, 0.70, rm + routeNoise);
  clearMask = max(clearMask, clearRoute);
  boundaryProx = max(boundaryProx, smoothstep(0.10, 0.50, rm) * 0.5);
  float dugRoute = smoothstep(0.12, 0.45, rm) * (1.0 - smoothstep(0.45, 0.82, rm));
  dug = max(dug, dugRoute * 0.42);

  if (u_cnt > 0 || u_routeOn > 0.5) {
    // 外侧厚度阴影：让拨开的洞有「挖开云层」的立体感
    col = mix(col, u_cDeep, dug);
  }

  float aFog = alpha * (1.0 - clearMask * 0.988);
  vec3 prem = col * aFog;

  // 极轻薄的顶层游云：少量云尾缓慢飘过已点亮区域边缘
  if (u_cnt > 0 || u_routeOn > 0.5) {
    float wisp = smoothstep(0.50, 0.80, cC.y) * (0.045 + 0.26 * boundaryProx);
    wisp = min(wisp * clearMask, 0.30);
    vec3 wcol = mix(u_cMid, u_cHi, 0.72);
    prem = wcol * wisp + prem * (1.0 - wisp);
    aFog = wisp + aFog * (1.0 - wisp);
  }

  /* ---------- 4. 月光透云亮边 + 合成（预乘 alpha 输出） ---------- */
  float cloudVis = clamp(cA.x * 0.50 + cB.x * 0.35 + cC.x * 0.35, 0.0, 1.0);
  float rimA = clamp(rimTot * (0.35 + 0.65 * cloudVis), 0.0, 0.9) * 0.9;
  if (rimA > 0.002) {
    glowPrem = u_rim * rimA + glowPrem * (1.0 - rimA);
    glowAlpha = rimA + glowAlpha * (1.0 - rimA);
  }

  vec3 outPrem = glowPrem + prem * (1.0 - glowAlpha);
  float outA = glowAlpha + aFog * (1.0 - glowAlpha);
  outA = clamp(outA, 0.0, 1.0) * u_fade;
  outPrem = clamp(outPrem, 0.0, 1.0) * u_fade;
  outPrem = min(outPrem, vec3(outA));
  gl_FragColor = vec4(outPrem, outA);
}
`;

/* ------------------------- WebGL 支持探测（缓存） ------------------------- */

let WEBGL_OK = null;
function webglSupported() {
  if (WEBGL_OK !== null) return WEBGL_OK;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) { WEBGL_OK = false; return false; }
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) { WEBGL_OK = false; return false; }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    const ok = Boolean(gl.getProgramParameter(prog, gl.LINK_STATUS));
    gl.deleteProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    WEBGL_OK = ok;
    return ok;
  } catch {
    WEBGL_OK = false;
    return false;
  }
}

const UNIFORM_NAMES = [
  'u_noise', 'u_routeMask', 'u_routeOn', 'u_css', 'u_time', 'u_fade', 'u_pts', 'u_cnt', 'u_reveal', 'u_revealCnt',
  'u_world1', 'u_world2',
  'u_cellA', 'u_cellB', 'u_cellC',
  'u_offA', 'u_offB', 'u_offC',
  'u_driftA', 'u_driftB', 'u_driftC',
  'u_cHi', 'u_cMid', 'u_cSh', 'u_cDeep', 'u_baseMix', 'u_glowA', 'u_glowB', 'u_rim',
];

export class FogLayer {
  constructor(map, { theme = 'light' } = {}) {
    this.map = map;
    this.theme = PALETTES[theme] ? theme : 'light';
    this.pal = PALETTES[this.theme];

    let canvas = L.DomUtil.create('canvas', 'map-fog');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.visibility = 'hidden';
    // 放在 Leaflet 自己的 pane 体系里：瓦片(200)之上、连线(400)与标记(600)之下
    let pane = map.getPane('fogPane');
    if (!pane) {
      pane = map.createPane('fogPane');
      pane.style.zIndex = '350';
      pane.style.pointerEvents = 'none';
    }
    pane.appendChild(canvas);
    this.canvas = canvas;
    this.pane = pane;

    this.gl = null;
    this.ctx2d = null;
    this.mode = '2d';
    this.program = null;
    this.tex = null;
    this.routeTex = null;
    this.quadBuf = null;
    this.aPos = -1;
    this.u = {};

    // 路线走廊蒙版：Canvas 2D 画出的柔边亮带（每帧最多按视口更新一次），WebGL 采样其 alpha，
    // 2D 降级时直接 destination-out；既支持任意多段航线，也避免在片元里逐段求距离拖慢性能
    this.routeMask = document.createElement('canvas');
    this.routeMask.width = 1;
    this.routeMask.height = 1;
    this.routeCtx = this.routeMask.getContext('2d');

    // 先尝试原生 WebGL；不行（不支持或着色器编译失败）就改用 2D 降级
    if (webglSupported() && this._initGL()) {
      this.mode = 'webgl';
      this.canvas.dataset.fogRenderer = 'webgl';
    } else {
      if (this._glLocked) {
        // 这张画布已经被 WebGL 上下文占住，换一张新画布再走 2D
        canvas.remove();
        this.pane.removeChild(this.pane.lastChild);
        canvas = L.DomUtil.create('canvas', 'map-fog');
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.visibility = 'hidden';
        this.pane.appendChild(canvas);
        this.canvas = canvas;
      }
      this.mode = '2d';
      this.ctx2d = canvas.getContext('2d');
      this.canvas.dataset.fogRenderer = '2d';
    }

    this.w = 0;
    this.h = 0;
    this.dpr = 1;

    this.points = []; // { id, lat, lng }
    this.knownIds = null;
    this.starts = new Map(); // 足迹 id → 解锁动画起始时间（ms）；等待错峰时可为未来时间
    this.reveals = []; // 独立的 triggerReveal 揭示：{ lat, lng, start }
    this.routeStops = [];
    this.routeLegs = [];
    this.routeSig = '';
    this._maskKey = '';
    this._maskUploadedKey = '';
    this._maskHasPaths = false;

    this.enabled = false;
    this.target = 0;
    this.progress = 0;
    this.raf = 0;
    this.prev = 0;
    this.lastDraw = 0;
    this.forceDraw = true;

    // uniform 缓冲（固定容量，避免每帧分配）
    this.ptsBuf = new Float32Array(MAX_POINTS * 4);
    this.revBuf = new Float32Array(MAX_REVEALS * 4);

    // 缩放衔接：Leaflet 离散缩放（滚轮 / 双击 / 按钮 / 滑块）走 CSS 过渡，这里用自己的
    // 虚拟相机按同一条缓动曲线实时重绘云海；flyTo / 双指捏合由 map 自己逐帧更新，直接跟随即可
    this.zoomAnim = null;

    this.onMove = () => this.request(true);
    this.onZoomAnim = (e) => this._beginZoomAnim(e);
    this.onZoomEnd = () => {
      this.zoomAnim = null;
      this.forceDraw = true;
      this.request(true);
    };
    this.onResize = () => {
      this.resize();
      this.request(true);
    };
    this.onContextLost = (e) => {
      e.preventDefault();
      this.glLost = true;
    };
    this.onContextRestored = () => {
      this.glLost = false;
      if (this._initGL()) this.request(true);
    };

    map.on('move', this.onMove);
    map.on('zoomanim', this.onZoomAnim);
    map.on('zoomend', this.onZoomEnd);
    map.on('resize', this.onResize);
    if (this.mode === 'webgl') {
      canvas.addEventListener('webglcontextlost', this.onContextLost, false);
      canvas.addEventListener('webglcontextrestored', this.onContextRestored, false);
    }
    this.resize();
  }

  /* ------------------------------ WebGL 初始化 ------------------------------ */

  _buildProgram(gl) {
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.warn('[fogLayer] shader 编译失败，降级为 Canvas 2D：', gl.getShaderInfoLog(sh));
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    const ok = gl.getProgramParameter(prog, gl.LINK_STATUS);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!ok) {
      console.warn('[fogLayer] program 链接失败，降级为 Canvas 2D：', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  _initGL() {
    const canvas = this.canvas;
    const attrs = {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true, // 便于像素回归检查与截图；开销极小
      powerPreference: 'high-performance',
    };
    let gl = null;
    try {
      gl = canvas.getContext('webgl', attrs) || canvas.getContext('experimental-webgl', attrs);
    } catch {
      gl = null;
    }
    if (!gl) return false;
    this._glLocked = true;

    if (this.program) { try { gl.deleteProgram(this.program); } catch { /* ignore */ } this.program = null; }
    if (this.tex) { try { gl.deleteTexture(this.tex); } catch { /* ignore */ } this.tex = null; }

    const program = this._buildProgram(gl);
    if (!program) return false;

    const loc = {};
    for (const name of UNIFORM_NAMES) loc[name] = gl.getUniformLocation(program, name);
    this.u = loc;
    this.program = program;
    this.aPos = gl.getAttribLocation(program, 'a_pos');

    // 全屏四边形
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.quadBuf = buf;

    // 噪声贴图
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TILE, TILE, 0, gl.RGBA, gl.UNSIGNED_BYTE, noiseTextureData());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.tex = tex;

    // 路线走廊蒙版贴图（TEXTURE1，CLAMP_TO_EDGE，线性过滤）
    if (this.routeTex) { try { gl.deleteTexture(this.routeTex); } catch { /* ignore */ } }
    const routeTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, routeTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    this.routeTex = routeTex;
    this._maskUploadedKey = '';
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    this.gl = gl;
    this.glLost = false;
    return true;
  }

  /* ------------------------------ 对外接口 ------------------------------ */

  /** 同步足迹列表；检测到新增足迹且迷雾可见时，自动为该点触发「拨开云雾见月明」 */
  setPoints(list) {
    const prev = this.knownIds;
    const nextKnown = new Set();
    const next = [];
    const now = performance.now();
    for (const f of list || []) {
      if (!Number.isFinite(f.lat) || !Number.isFinite(f.lng)) continue;
      nextKnown.add(f.id);
      next.push({ id: f.id, lat: f.lat, lng: f.lng });
      if (prev && !prev.has(f.id) && (this.target > 0 || this.progress > 0)) {
        // 若同一位置刚被 triggerReveal 手动触发过，则复用那个起始时间（避免重复风场）
        const near = this._findRecentManual(f.lat, f.lng, now);
        if (near) {
          this.starts.set(f.id, near.start);
          this.reveals.splice(this.reveals.indexOf(near), 1);
        } else {
          this.starts.set(f.id, now);
        }
      }
    }
    for (const id of [...this.starts.keys()]) {
      if (!nextKnown.has(id)) this.starts.delete(id);
    }
    this.knownIds = nextKnown;
    this.points = next;
    this.request(true);
  }

  /**
   * 同步连线走廊：stops 与 RouteLayer 保持同一份有序站点（{ id, lat, lng, routeMode }）。
   * 连线可见时，在雾层中沿实际航线窄幅拨开一条柔边走廊，让轨迹不被云雾盖住；
   * 传入空列表或 visible=false 时恢复完整云海。
   */
  setRoute(stops, visible = true) {
    const list = [];
    for (const f of stops || []) {
      if (!f || !Number.isFinite(f.lat) || !Number.isFinite(f.lng)) continue;
      list.push({
        id: f.id,
        lat: f.lat,
        lng: f.lng,
        routeMode: normalizeRouteMode(f.routeMode),
      });
    }
    const on = visible !== false && list.length >= 2;
    const sig = `${on ? '1' : '0'}|${list.map((s) => `${s.id}:${s.lat}:${s.lng}:${s.routeMode}`).join('|')}`;
    if (sig === this.routeSig) return;
    this.routeSig = sig;
    this.routeStops = on ? list : [];
    this.routeLegs = [];
    this._maskKey = '';
    this._maskHasPaths = false;
    if (on) {
      for (let i = 1; i < list.length; i += 1) {
        const from = list[i - 1];
        const to = list[i];
        const km = haversineKm(from, to);
        const mode = resolveRouteMode(to.routeMode, km);
        this.routeLegs.push({
          index: i - 1,
          from,
          to,
          mode,
          geo: mode === 'plane' ? greatCirclePoints(from, to, 48) : null,
        });
      }
    }
    this.request(true);
  }

  /**
   * 手动触发一次「拨开云雾见月明」：latlng 支持 L.LatLng / [lat, lng] / { lat, lng }。
   * 新增足迹时 setPoints 会自动触发，不必手动调用；没有对应足迹的场景（如外部事件、调试）
   * 可调用本方法，它会在该经纬度临时擦亮一片雾并播完 1.8s 动画后收回。
   */
  triggerReveal(latlng) {
    if (!(this.target > 0 || this.progress > 0)) return false;
    let lat;
    let lng;
    try {
      const ll = L.latLng(latlng);
      lat = ll?.lat;
      lng = ll?.lng;
    } catch { /* 非法入参 */ }
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    const now = performance.now();
    // 同一位置刚由新增足迹触发过 → 直接复用，不重复
    for (const pt of this.points) {
      const start = this.starts.get(pt.id);
      if (start !== undefined && Math.abs(pt.lat - lat) < 1e-5 && Math.abs(pt.lng - lng) < 1e-5 && Math.abs(now - start) < 400) {
        return true;
      }
    }
    const recent = this._findRecentManual(lat, lng, now);
    if (recent) return true;
    this.reveals.push({ lat, lng, start: now });
    this.request(true);
    return true;
  }

  _findRecentManual(lat, lng, now) {
    for (const rv of this.reveals) {
      if (Math.abs(rv.lat - lat) < 1e-5 && Math.abs(rv.lng - lng) < 1e-5 && Math.abs(now - rv.start) < 400) return rv;
    }
    return null;
  }

  setEnabled(on) {
    on = Boolean(on);
    if (this.enabled === on) return;
    this.enabled = on;
    this.target = on ? 1 : 0;
    if (on) {
      // 重新开启：所有足迹错峰播放解锁动画
      const now = performance.now();
      this.starts = new Map();
      this.points.forEach((pt, i) => this.starts.set(pt.id, now + Math.min(i, 40) * 60));
    }
    this.request(true);
  }

  setTheme(theme) {
    const key = PALETTES[theme] ? theme : 'light';
    if (key === this.theme) return;
    this.theme = key;
    this.pal = PALETTES[key];
    this.request(true);
  }

  destroy() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.map.off('move', this.onMove);
    this.map.off('zoomanim', this.onZoomAnim);
    this.map.off('zoomend', this.onZoomEnd);
    this.map.off('resize', this.onResize);
    this.zoomAnim = null;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost, false);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored, false);
    if (this.gl) {
      try {
        this.gl.deleteProgram(this.program);
        this.gl.deleteTexture(this.tex);
        if (this.routeTex) this.gl.deleteTexture(this.routeTex);
        this.gl.deleteBuffer(this.quadBuf);
        this.gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch { /* ignore */ }
      this.gl = null;
    }
    this.canvas.remove();
    this.points = [];
    this.reveals = [];
    this.starts.clear();
    this.routeStops = [];
    this.routeLegs = [];
    this.routeSig = '';
    this._maskKey = '';
    this._maskUploadedKey = '';
    this._maskHasPaths = false;
    if (this.routeMask) {
      this.routeMask.width = 1;
      this.routeMask.height = 1;
    }
    this.routeCtx = null;
    this.routeMask = null;
    this.routeTex = null;
  }

  /* ------------------------------ 动画调度 ------------------------------ */

  request(force = false) {
    if (force) this.forceDraw = true;
    if (!(this.target > 0 || this.progress > 0)) return;
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  _hasRevealAnim(now) {
    if (this.reveals.length) return true;
    for (const start of this.starts.values()) {
      if (now - start < REVEAL_MS + 40) return true;
    }
    return false;
  }

  tick = (now) => {
    this.raf = 0;
    const dt = this.prev ? Math.min(80, now - this.prev) : 16;
    this.prev = now;

    if (this.progress !== this.target) {
      const duration = this.target > this.progress ? 900 : 420;
      const step = dt / duration;
      this.progress = this.target > this.progress
        ? Math.min(1, this.progress + step)
        : Math.max(0, this.progress - step);
      this.forceDraw = true;
    }

    const keep = this.target > 0 || this.progress > 0;
    if (!keep) {
      this.canvas.style.visibility = 'hidden';
      this.prev = 0;
      this.clear();
      return;
    }

    this.resize();
    const animating = this.progress !== this.target || this._hasRevealAnim(now) || Boolean(this.zoomAnim);
    // 有解锁动画 / 正在显隐 / 地图在动 → 每帧；纯静止漂移 → ~30fps 足够柔顺
    if (this.forceDraw || animating || now - this.lastDraw >= 33) {
      this.draw(now);
      this.lastDraw = now;
      this.forceDraw = false;
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  resize() {
    const size = this.map.getSize();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(1, size.x);
    const h = Math.max(1, size.y);
    if (this.w === w && this.h === h && this.dpr === dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.forceDraw = true;
  }

  clear() {
    if (this.mode === 'webgl' && this.gl) {
      const gl = this.gl;
      if (!gl.isContextLost()) {
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      return;
    }
    if (this.ctx2d) {
      this.ctx2d.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx2d.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  /* --------------------------- 缩放衔接（虚拟相机） --------------------------- */

  /**
   * Leaflet 离散缩放（滚轮 / 双击 / 按钮 / 滑块）：zoomanim 回调里 map 状态仍是旧视图，
   * 随后 map._move(目标) 立即把 zoom/pixelOrigin 切到目标，瓦片靠各容器 CSS transform 过渡。
   * 这里抓下旧视图 O0 与目标左上角 O1，求出屏幕上的不动锚点 A：
   *   O1 = s·O0 + (s-1)·A  →  A = (O1 - s·O0) / (s-1)
   * 动画期间按同一缓动曲线算虚拟缩放 s_t 与虚拟左上角 O_t = s_t·(O0 + A) - A，
   * 让 shader 以连续分数缩放级别重绘，结束后再切回实时地图状态（两者在 e=1 处重合）。
   */
  _beginZoomAnim(e) {
    const map = this.map;
    if (!(this.target > 0 || this.progress > 0)) {
      this.zoomAnim = null;
      return;
    }
    const z0 = map.getZoom();
    const z1 = e && e.zoom;
    if (!(z1 > 0) || Math.abs(z1 - z0) < 1e-4) return;
    const s = map.getZoomScale(z1, z0);
    if (!Number.isFinite(s) || Math.abs(s - 1) < 1e-4) return;

    const size = map.getSize();
    const pane = map.containerPointToLayerPoint([0, 0]).multiplyBy(-1);
    const topLeft = map.containerPointToLatLng([0, 0]);
    const o0 = map.project(topLeft, z0);
    const c1 = map.project(e.center, z1);
    const o1x = c1.x - size.x / 2 + pane.x;
    const o1y = c1.y - size.y / 2 + pane.y;

    this.zoomAnim = {
      start: performance.now(),
      dur: ZOOM_ANIM_MS,
      z0,
      s,
      o0x: o0.x,
      o0y: o0.y,
      ax: (o1x - s * o0.x) / (s - 1),
      ay: (o1y - s * o0.y) / (s - 1),
    };
    this.forceDraw = true;
    this.request(true);
  }

  /** 当前渲染视图：{ zoom, ox, oy }，ox/oy 为视口左上角对应的世界像素（当前 zoom 下） */
  _viewAt(now) {
    const map = this.map;
    if (this.zoomAnim) {
      const a = this.zoomAnim;
      const k = (now - a.start) / a.dur;
      if (k < 1) {
        const e = zoomEase(Math.max(0, k));
        const st = 1 + (a.s - 1) * e;
        return {
          zoom: a.z0 + Math.log(st) / Math.LN2,
          ox: a.o0x + (st - 1) * (a.o0x + a.ax),
          oy: a.o0y + (st - 1) * (a.o0y + a.ay),
        };
      }
      this.zoomAnim = null;
      this.forceDraw = true;
    }
    const zoom = map.getZoom();
    const topLeft = map.containerPointToLatLng([0, 0]);
    const o = map.project(topLeft, zoom);
    return { zoom, ox: o.x, oy: o.y };
  }

  /* --------------------------- 路线走廊蒙版 --------------------------- */

  /**
   * 按当前视图把连线走廊画进低分辨率离屏蒙版：
   *   · 与 RouteLayer 用同一套几何（飞机取大圆采样点，火车 / 自驾 / 轮渡取共享二次贝塞尔）；
   *   · 多遍不同线宽、不同 alpha 的圆头描边叠出柔边亮带（中心 1，向外渐隐到 0）；
   *   · 支持跨日期变更线的世界副本；只有视图 / 连线变化才重画，静止漂移时直接复用。
   * 返回当前是否存在可见的路线走廊。
   */
  _updateRouteMask(view) {
    if (!this.routeLegs.length || this.w <= 0 || this.h <= 0) {
      this._maskKey = '';
      this._maskHasPaths = false;
      return false;
    }
    const key = `${this.routeSig}|${view.zoom.toFixed(4)}|${view.ox.toFixed(2)}|${view.oy.toFixed(2)}|${this.w}x${this.h}`;
    if (key === this._maskKey) return this._maskHasPaths;

    const { w, h } = this;
    const map = this.map;
    const zoom = view.zoom;
    const halfW = routeHalfWidthForZoom(zoom);
    const worldSize = 256 * Math.pow(2, zoom);
    const scale = Math.min(0.25, 512 / Math.max(w, h));
    const mw = Math.max(1, Math.round(w * scale));
    const mh = Math.max(1, Math.round(h * scale));
    const mask = this.routeMask;
    if (mask.width !== mw || mask.height !== mh) {
      mask.width = mw;
      mask.height = mh;
    }
    const ctx = this.routeCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, mw, mh);

    const project = (lat, lng) => {
      const p = map.project([lat, lng], zoom);
      return { x: p.x - view.ox, y: p.y - view.oy };
    };
    const cullPad = halfW * 1.4 + 70;
    const paths = [];
    const addLegPath = (pts) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      if (maxY < -cullPad || minY > h + cullPad) return;
      const kLo = Math.ceil((-cullPad - maxX) / worldSize);
      const kHi = Math.floor((w + cullPad - minX) / worldSize);
      if (kHi < kLo) return;
      const kEnd = Math.min(kHi, kLo + 2); // 最多画 3 份世界副本，避免极端缩放下无谓描边
      for (let k = kLo; k <= kEnd; k += 1) {
        const ox = k * worldSize;
        const path = new Path2D();
        path.moveTo(pts[0].x + ox, pts[0].y);
        for (let i = 1; i < pts.length; i += 1) path.lineTo(pts[i].x + ox, pts[i].y);
        paths.push(path);
      }
    };

    for (const leg of this.routeLegs) {
      if (leg.mode === 'plane' && leg.geo) {
        addLegPath(leg.geo.map((g) => project(g.lat, g.lng)));
      } else {
        const a = project(leg.from.lat, leg.from.lng);
        const b = project(leg.to.lat, leg.to.lng);
        const dx = b.x - a.x;
        if (dx > worldSize / 2) b.x -= worldSize;
        else if (dx < -worldSize / 2) b.x += worldSize;
        addLegPath(groundCurveScreenPts(a, b, leg.index, leg.mode, 28));
      }
    }

    if (!paths.length) {
      this._maskKey = key;
      this._maskHasPaths = false;
      return false;
    }

    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // 多遍描边叠出柔边：中心 alpha=1，外缘渐隐；Shader 再叠低频噪声咬出云絮般的吞吐边
    const passes = [
      [2.2, 0.20],
      [1.7, 0.32],
      [1.25, 0.48],
      [0.9, 0.72],
      [0.55, 1.0],
    ];
    for (const [mul, alpha] of passes) {
      ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
      ctx.lineWidth = halfW * mul;
      for (const p of paths) ctx.stroke(p);
    }
    this._maskKey = key;
    this._maskHasPaths = true;
    return true;
  }

  /* ---------------------------- 每帧几何收集 ---------------------------- */

  /**
   * 把足迹与解锁动画整理成屏幕坐标（CSS px，y 向下）：
   *   pts     —— vec4 [x, y, 当前擦亮半径, 解锁进度(-1 常态)]
   *   reveals —— vec4 [x, y, 基准半径, 解锁进度 0..1]
   */
  _collect(now, view) {
    const map = this.map;
    const { w, h } = this;
    const zoom = view.zoom;
    const project = (lat, lng) => {
      const p = map.project([lat, lng], zoom);
      return { x: p.x - view.ox, y: p.y - view.oy };
    };
    const baseR = radiusForZoom(zoom);
    const margin = baseR * 3.0 + 260;
    const pts = [];
    const reveals = [];
    let animating = false;

    for (const pt of this.points) {
      const start = this.starts.get(pt.id);
      let grow = 1;
      let t = -1;
      if (start !== undefined) {
        const age = now - start;
        if (age < 0) { animating = true; continue; } // 错峰等待中
        if (age < REVEAL_MS) {
          t = age / REVEAL_MS;
          // 阶段一（0~0.1s）擦亮半径仍为 0；阶段二起按 easeOutExpo 快速拨开、缓慢收尾
          const p2 = clamp((t - 0.06) / 0.8, 0, 1);
          grow = easeOutExpo(p2);
          animating = true;
        } else {
          this.starts.delete(pt.id);
        }
      }
      const xy = project(pt.lat, pt.lng);
      if (xy.x < -margin || xy.x > w + margin || xy.y < -margin || xy.y > h + margin) {
        if (t >= 0) reveals.push([xy.x, xy.y, baseR, t]);
        continue;
      }
      if (t >= 0) {
        reveals.push([xy.x, xy.y, baseR, t]);
        if (t < 0.06 || grow <= 0.001) continue; // 涟漪阶段先不挖洞
      }
      pts.push([xy.x, xy.y, baseR * grow, t]);
    }

    // triggerReveal 触发的独立揭示（没有足迹接盘，末段把擦亮半径收回，避免突然闭合）
    for (let i = this.reveals.length - 1; i >= 0; i -= 1) {
      const rv = this.reveals[i];
      const age = now - rv.start;
      if (age < 0) { animating = true; continue; }
      const t = age / REVEAL_MS;
      if (t >= 1) { this.reveals.splice(i, 1); continue; }
      animating = true;
      const xy = project(rv.lat, rv.lng);
      if (xy.x < -margin || xy.x > w + margin || xy.y < -margin || xy.y > h + margin) continue;
      reveals.push([xy.x, xy.y, baseR, t]);
      if (t >= 0.06) {
        let grow = easeOutExpo(clamp((t - 0.06) / 0.8, 0, 1));
        grow *= 1 - smoothstepJs(0.86, 1.0, t);
        if (grow > 0.001) pts.push([xy.x, xy.y, baseR * grow, t]);
      }
    }

    // shader 里 uniform 数组有容量上限：超出时保留离屏幕中心最近的（按顺序无关的 smin）
    let limited = pts;
    if (pts.length > MAX_POINTS) {
      const cx = w / 2;
      const cy = h / 2;
      limited = pts
        .map((p) => ({ p, d: (p[0] - cx) * (p[0] - cx) + (p[1] - cy) * (p[1] - cy) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, MAX_POINTS)
        .map((x) => x.p);
    }
    // 解锁动画：最新的优先（进度最小的是刚触发的）
    reveals.sort((a, b) => a[3] - b[3]);
    const revLimited = reveals.slice(0, MAX_REVEALS);
    return { pts: limited, reveals: revLimited, animating };
  }

  /* ------------------------------- 绘制入口 ------------------------------- */

  draw(now) {
    if (this.w <= 0 || this.h <= 0 || this.progress <= 0) return;
    if (this.mode === 'webgl') this._drawGL(now);
    else this._draw2D(now);
  }

  /* ------------------------------ WebGL 绘制 ------------------------------ */

  _drawGL(now) {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return;
    if (this.glLost) return;
    this.canvas.style.visibility = 'visible';
    // 画布挂在 Leaflet pane 里会被平移，这里把它钉回视口左上角
    L.DomUtil.setPosition(this.canvas, this.map.containerPointToLayerPoint([0, 0]));

    const { w, h, pal, u } = this;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(this.aPos);
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(u.u_noise, 0);

    gl.uniform2f(u.u_css, w, h);
    gl.uniform1f(u.u_time, now * 0.001);
    gl.uniform1f(u.u_fade, easeOutCubic(this.progress));

    // 视口投影：当前视图（静止或缩放动画中的虚拟相机）左上角 → 世界像素
    const view = this._viewAt(now);
    const zoom = view.zoom;

    // 路线走廊蒙版：仅在视图 / 连线变化时重画并上传；着色器采样 alpha 后叠噪声扰动边缘
    const routeOn = this._updateRouteMask(view);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.routeTex);
    gl.uniform1i(u.u_routeMask, 1);
    gl.uniform1f(u.u_routeOn, routeOn ? 1 : 0);
    if (routeOn && this._maskUploadedKey !== this._maskKey) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.routeMask);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      this._maskUploadedKey = this._maskKey;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);

    const anchorPt = this.map.project(ANCHOR, zoom);
    const wrx = view.ox - anchorPt.x;
    const wry = view.oy - anchorPt.y;
    gl.uniform2f(u.u_world1, mod(wrx, 520), mod(wry, 520));
    gl.uniform2f(u.u_world2, mod(wrx, 185), mod(wry, 185));

    // 云层：缩放时云团随地图放大（地理附着），超过约 1.4 级后保持像素尺度，让高倍下仍有云团细节
    const zf = Math.pow(2, clamp(zoom - LAYERS.refZoom, -1.6, 1.4));
    const cells = [LAYERS.cells[0] * zf, LAYERS.cells[1] * zf, LAYERS.cells[2] * zf];
    const off = (i) => [mod((wrx * LAYERS.parallax[i]) / cells[i], 1), mod((wry * LAYERS.parallax[i]) / cells[i], 1)];
    const oA = off(0);
    const oB = off(1);
    const oC = off(2);
    gl.uniform1f(u.u_cellA, cells[0]);
    gl.uniform1f(u.u_cellB, cells[1]);
    gl.uniform1f(u.u_cellC, cells[2]);
    gl.uniform2f(u.u_offA, oA[0], oA[1]);
    gl.uniform2f(u.u_offB, oB[0], oB[1]);
    gl.uniform2f(u.u_offC, oC[0], oC[1]);
    gl.uniform2f(u.u_driftA, LAYERS.drift[0][0], LAYERS.drift[0][1]);
    gl.uniform2f(u.u_driftB, LAYERS.drift[1][0], LAYERS.drift[1][1]);
    gl.uniform2f(u.u_driftC, LAYERS.drift[2][0], LAYERS.drift[2][1]);

    gl.uniform3fv(u.u_cHi, pal.hi);
    gl.uniform3fv(u.u_cMid, pal.mid);
    gl.uniform3fv(u.u_cSh, pal.sh);
    gl.uniform3fv(u.u_cDeep, pal.deep);
    gl.uniform2f(u.u_baseMix, pal.baseMix[0], pal.baseMix[1]);
    gl.uniform3fv(u.u_glowA, pal.glowA);
    gl.uniform3fv(u.u_glowB, pal.glowB);
    gl.uniform3fv(u.u_rim, pal.rim);

    // 足迹 SDF 与解锁动画
    const { pts, reveals } = this._collect(now, view);
    this.ptsBuf.fill(0);
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      const o = i * 4;
      this.ptsBuf[o] = p[0];
      this.ptsBuf[o + 1] = p[1];
      this.ptsBuf[o + 2] = p[2];
      this.ptsBuf[o + 3] = p[3];
    }
    this.revBuf.fill(0);
    for (let i = 0; i < reveals.length; i += 1) {
      const r = reveals[i];
      const o = i * 4;
      this.revBuf[o] = r[0];
      this.revBuf[o + 1] = r[1];
      this.revBuf[o + 2] = r[2];
      this.revBuf[o + 3] = r[3];
    }
    gl.uniform4fv(u.u_pts, this.ptsBuf);
    gl.uniform1i(u.u_cnt, pts.length);
    gl.uniform4fv(u.u_reveal, this.revBuf);
    gl.uniform1i(u.u_revealCnt, reveals.length);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /* --------------------------- Canvas 2D 降级绘制 --------------------------- */

  _draw2D(now) {
    const ctx = this.ctx2d;
    if (!ctx) return;
    this.canvas.style.visibility = 'visible';
    L.DomUtil.setPosition(this.canvas, this.map.containerPointToLayerPoint([0, 0]));
    const { w, h, dpr, pal } = this;
    const css = pal.css;
    const view = this._viewAt(now);
    const { pts, reveals } = this._collect(now, view);
    const fade = easeOutCubic(this.progress);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);

    // 雾底：柔和渐变
    const g = ctx.createLinearGradient(0, 0, w * 0.65, h);
    g.addColorStop(0, css.a);
    g.addColorStop(1, css.b);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    // 擦亮：径向渐变 + 周边小团块，尽量往不规则云絮边靠
    ctx.globalCompositeOperation = 'destination-out';
    for (const [x, y, R] of pts) {
      if (R < 2) continue;
      const r1 = R * 1.12;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r1);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(0.55, 'rgba(0,0,0,1)');
      grad.addColorStop(0.78, 'rgba(0,0,0,0.78)');
      grad.addColorStop(0.92, 'rgba(0,0,0,0.28)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r1, 0, TAU);
      ctx.fill();
      for (let k = 0; k < 9; k += 1) {
        const ang = (k / 9) * TAU + ((k * k) % 5) * 0.37;
        const rr = R * (0.82 + 0.14 * Math.sin(k * 2.3 + x * 0.01));
        const bx = x + Math.cos(ang) * rr;
        const by = y + Math.sin(ang) * rr;
        const br = R * (0.22 + 0.08 * Math.cos(k * 1.7));
        const bg = ctx.createRadialGradient(bx, by, 0, bx, by, br);
        bg.addColorStop(0, 'rgba(0,0,0,0.82)');
        bg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, TAU);
        ctx.fill();
      }
    }

    // 路线走廊：用柔边蒙版在足迹擦亮的基础上再擦出一条窄幅通道
    if (this._updateRouteMask(view)) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(this.routeMask, 0, 0, w, h);
    }

    // 涟漪与波前亮边
    ctx.globalCompositeOperation = 'source-over';
    for (const [x, y, R, t] of reveals) {
      const p1 = clamp(t / 0.175, 0, 1);
      const e1 = easeOutCubic(p1);
      const ringR = R * 0.62 * e1;
      const fadeR = (1 - p1) * clamp(t / 0.03, 0, 1) * fade;
      if (fadeR > 0.01 && ringR > 0.5) {
        const col = p1 < 0.5 ? css.glowA : css.glowB;
        ctx.strokeStyle = `rgba(${col},${(0.85 * fadeR).toFixed(3)})`;
        ctx.lineWidth = 1.6 + 2.4 * p1;
        ctx.beginPath();
        ctx.arc(x, y, ringR, 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = `rgba(${col},${(0.22 * fadeR).toFixed(3)})`;
        ctx.lineWidth = 8 + 10 * p1;
        ctx.beginPath();
        ctx.arc(x, y, ringR, 0, TAU);
        ctx.stroke();
      }
      const wT = clamp((t - 0.083) / 0.694, 0, 1);
      if (wT > 0 && wT < 1) {
        const eW = 1 - Math.pow(1 - wT, 2.6);
        const rW = R * (0.55 + eW) + 8;
        const env = clamp(wT / 0.12, 0, 1) * (1 - smoothstepJs(0.70, 1.0, wT));
        ctx.strokeStyle = `rgba(${css.glowA},${(0.5 * env * fade).toFixed(3)})`;
        ctx.lineWidth = 4 + 5 * env;
        ctx.beginPath();
        ctx.arc(x, y, rW, 0, TAU);
        ctx.stroke();
      }
    }

    // 整层显隐
    if (fade < 0.999) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = `rgba(0,0,0,${fade.toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
  }
}
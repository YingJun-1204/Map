/**
 * GlobeGL —— 足迹徽章里那颗 3D 点阵地球的 WebGL 渲染器（原生 WebGL 1，无第三方库）。
 *
 * 整体只有 4 次 draw call：
 *   1) 全屏片元着色器：把球体当作解析球面逐像素求交，直接在片元里完成
 *      海洋光照、经纬网、点阵陆地（由 160×76 陆地掩码纹理 + 屏幕空间导数抗锯齿）、
 *      星空与大气辉光——不传任何顶点，清晰度只取决于设备像素比；
 *   2) 足迹弧线：每条弧线一条三角带（顶点着色器里算球面插值 + 屏幕空间展开），叠加发光；
 *   3) 弧线流动微光：gl.POINTS 精灵；
 *   4) 足迹点：gl.POINTS 精灵（光晕 / 扩散环 / 核心高光全部在片元里画）。
 *
 * 相对 Canvas 2D 版：每帧不再构建 3000+ 圆弧路径、不再逐帧 new 渐变对象，主线程每帧只剩
 * 一次状态上传 + 4 次 draw call；DPR 可放心开到 2 仍然很轻。
 */

const COLS = 160;
const ROWS = 76;
const SEG = 42; // 每条弧线的分段数

const SHARED_CAM = `
uniform vec2 u_rotY;
uniform vec2 u_rotP;
uniform vec2 u_center;
uniform float u_rs;
uniform vec2 u_view;
uniform float u_baseR;

vec3 rotF(vec3 v) {
  float x1 = v.x * u_rotY.x + v.z * u_rotY.y;
  float z1 = v.z * u_rotY.x - v.x * u_rotY.y;
  return vec3(x1, v.y * u_rotP.x - z1 * u_rotP.y, v.y * u_rotP.y + z1 * u_rotP.x);
}

vec2 toNdc(vec3 b) {
  vec2 s = u_center + vec2(b.x, b.y) * u_rs;
  return vec2(s.x / u_view.x * 2.0 - 1.0, s.y / u_view.y * 2.0 - 1.0);
}
`;

/* ---------------------------------- 球体 ---------------------------------- */
const VERT_SPHERE = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const FRAG_SPHERE = `
precision highp float;

uniform sampler2D u_land;
uniform vec2 u_rotY;
uniform vec2 u_rotP;
uniform vec2 u_center;
uniform float u_rs;
uniform vec2 u_view;
uniform float u_baseR;
uniform float u_time;
uniform float u_haloA;

float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

vec3 rotFrag(vec3 v) {
  float x1 = v.x * u_rotY.x + v.z * u_rotY.y;
  float z1 = v.z * u_rotY.x - v.x * u_rotY.y;
  return vec3(x1, v.y * u_rotP.x - z1 * u_rotP.y, v.y * u_rotP.y + z1 * u_rotP.x);
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 q = (frag - u_center) / u_rs;
  float r2 = dot(q, q);
  float r = sqrt(r2);
  float minDim = min(u_view.x, u_view.y);
  vec2 p = (frag - u_center) / minDim;

  /* 夜空底色 */
  float bgd = length(p);
  vec3 col = mix(vec3(0.118, 0.212, 0.267), vec3(0.059, 0.122, 0.165), smoothstep(0.0, 0.34, bgd));
  col = mix(col, vec3(0.024, 0.051, 0.071), smoothstep(0.30, 0.62, bgd));

  if (r > 1.0) {
    /* 球外：星尘闪烁 + 大气辉光 */
    vec2 sg = p / 0.115;
    vec2 gid = floor(sg);
    vec2 gf = fract(sg) - 0.5;
    float h = hash21(gid);
    vec2 so = (vec2(fract(h * 13.7), fract(h * 71.3)) - 0.5) * 0.55;
    float distP = length(gf - so) * 0.115;
    float tw = 0.55 + 0.45 * sin(u_time * 0.0015 * (0.6 + h) + h * 40.0);
    float star = smoothstep(0.0034, 0.0010, distP) * step(0.60, h) * tw;
    col += vec3(0.78, 0.86, 0.92) * star * 0.58;

    float halo = pow(clamp(1.0 - (r - 1.0) / 0.24, 0.0, 1.0), 2.2);
    col += vec3(1.0, 0.72, 0.46) * halo * 0.26 * u_haloA;
  } else {
    /* 球面：屏幕点 → 解析球面点 → 反向旋转回地球坐标系 */
    float z = sqrt(max(1.0 - r2, 0.0));
    vec3 pc = vec3(q.x, q.y, z);
    float y0 = pc.y * u_rotP.x + pc.z * u_rotP.y;
    float z1 = -pc.y * u_rotP.y + pc.z * u_rotP.x;
    float x0 = pc.x * u_rotY.x - z1 * u_rotY.y;
    float z0 = z1 * u_rotY.x + pc.x * u_rotY.y;
    vec3 g = vec3(x0, y0, z0);

    float lat = asin(clamp(g.y, -1.0, 1.0));
    float lon = atan(x0, z0);
    float cosLat = sqrt(max(1.0 - g.y * g.y, 0.0004));

    /* 海洋光照 */
    vec3 L = normalize(vec3(-0.5, 0.62, 0.6));
    float diff = max(dot(pc, L), 0.0);
    vec3 ocean = mix(vec3(0.027, 0.071, 0.102), vec3(0.176, 0.314, 0.380), 0.22 + 0.5 * diff + 0.28 * z);
    ocean *= 0.72 + 0.36 * z;
    ocean *= 1.0 - 0.5 * smoothstep(0.55, 1.0, r);
    float spec = pow(max(dot(pc, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 40.0);
    ocean += vec3(0.55, 0.72, 0.85) * spec * 0.32;
    col = ocean;

    /* 经纬两方向的屏幕像素/弧度（解析雅可比，不依赖 fwidth 扩展） */
    float sinLon = x0 / cosLat;
    float cosLon = z0 / cosLat;
    vec3 eLat = vec3(-g.y * sinLon, cosLat, -g.y * cosLon);
    vec3 eLon = vec3(cosLon, 0.0, -sinLon);
    vec2 pLat = rotFrag(eLat).xy * u_rs;
    vec2 pLon = rotFrag(eLon).xy * u_rs;

    /* 经纬网（30° 一条） */
    float latDeg = degrees(lat);
    float lonDeg = degrees(lon);
    float nearestLat = abs(fract(latDeg / 30.0 + 0.5) - 0.5) * 30.0 * 0.0174532925;
    float nearestLon = abs(fract(lonDeg / 30.0 + 0.5) - 0.5) * 30.0 * 0.0174532925;
    float linePx = min(nearestLat * length(pLat), nearestLon * cosLat * length(pLon));
    float grat = (1.0 - smoothstep(0.45, 1.35, linePx)) * smoothstep(0.04, 0.30, z);
    col += vec3(0.62, 0.78, 0.86) * grat * 0.085;

    /* 点阵陆地：等经纬网格 + 陆地掩码 + 屏幕空间圆点（解析距离，无导数扩展） */
    vec2 cellUV = vec2((lon / 6.2831853 + 0.5) * 160.0, (0.5 - lat / 3.14159265) * 76.0);
    vec2 cell = floor(cellUV);
    vec2 lookup = (clamp(cell, vec2(0.0), vec2(159.0, 75.0)) + 0.5) / vec2(160.0, 76.0);
    float land = texture2D(u_land, lookup).r;

    vec2 f = fract(cellUV) - 0.5;
    vec2 deltaPx = pLat * (-f.y * (3.14159265 / 76.0)) + pLon * (f.x * (6.2831853 / 160.0) * cosLat);
    float dotD = length(deltaPx);
    float dotR = max(u_rs * (0.0052 + 0.0036 * z), 0.58);
    float dotMask = smoothstep(dotR + 0.55, dotR - 0.55, dotD);
    dotMask *= land * smoothstep(0.06, 0.38, z);
    float bright = mix(0.30, 1.0, smoothstep(0.08, 0.62, z));
    vec3 dotCol = vec3(0.95, 0.86, 0.70) * bright;
    col = mix(col, dotCol, clamp(dotMask, 0.0, 1.0));

    /* 球缘暖色轮廓光 */
    col += vec3(1.0, 0.88, 0.72) * smoothstep(0.988, 0.998, r) * 0.34 * u_haloA;
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

/* ------------------------------- 弧线三角带 ------------------------------- */
const VERT_ARC = `
${SHARED_CAM}
attribute vec3 a_a;
attribute vec3 a_b;
attribute vec2 a_om;
attribute float a_t;
attribute float a_side;
varying float v_side;
varying float v_t;
varying float v_fade;

vec3 arcPoint(vec3 a, vec3 b, vec2 om, float t) {
  t = clamp(t, 0.0, 1.0);
  float w0 = sin((1.0 - t) * om.x) * om.y;
  float w1 = sin(t * om.x) * om.y;
  float lift = 1.0 + 0.075 * sin(3.14159265 * t);
  return (a * w0 + b * w1) * lift;
}

void main() {
  float d = 1.0 / ${SEG}.0;
  vec3 p0 = rotF(arcPoint(a_a, a_b, a_om, a_t));
  vec3 pPrev = rotF(arcPoint(a_a, a_b, a_om, a_t - d));
  vec3 pNext = rotF(arcPoint(a_a, a_b, a_om, a_t + d));

  v_fade = smoothstep(0.015, 0.15, p0.z);
  v_side = a_side;
  v_t = a_t;

  vec2 s0 = u_center + p0.xy * u_rs;
  vec2 sp = u_center + pPrev.xy * u_rs;
  vec2 sn = u_center + pNext.xy * u_rs;
  vec2 tg = sn - sp;
  float tl = length(tg);
  tg = tl > 1e-4 ? tg / tl : vec2(1.0, 0.0);
  vec2 nrm = vec2(-tg.y, tg.x);
  float halfW = max(1.1, u_baseR * 0.0082) * 2.2;
  vec2 pos = s0 + nrm * a_side * halfW;
  vec2 ndc = vec2(pos.x / u_view.x * 2.0 - 1.0, pos.y / u_view.y * 2.0 - 1.0);

  if (p0.z <= 0.015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  } else {
    gl_Position = vec4(ndc, 0.0, 1.0);
  }
}
`;

const FRAG_ARC = `
precision mediump float;
uniform float u_time;
varying float v_side;
varying float v_t;
varying float v_fade;

void main() {
  float d = abs(v_side);
  float core = exp(-d * d * 4.2);
  float glow = exp(-d * d * 1.3) * 0.42;
  float flow = 0.78 + 0.22 * sin(v_t * 18.0 - u_time * 0.0014);
  vec3 col = vec3(1.0, 0.62, 0.36) * (core * 0.46 + glow * 0.52) * flow * v_fade;
  col += vec3(1.0, 0.84, 0.62) * core * core * 0.20 * v_fade;
  gl_FragColor = vec4(col, 1.0);
}
`;

/* ------------------------------ 弧线流动微光 ------------------------------ */
const VERT_COMET = `
${SHARED_CAM}
attribute vec3 a_a;
attribute vec3 a_b;
attribute vec2 a_om;
attribute float a_idx;
uniform float u_time;
varying float v_alpha;

void main() {
  float t = fract(u_time * 0.00017 + a_idx * 0.271);
  float w0 = sin((1.0 - t) * a_om.x) * a_om.y;
  float w1 = sin(t * a_om.x) * a_om.y;
  float lift = 1.0 + 0.075 * sin(3.14159265 * t);
  vec3 p0 = rotF((a_a * w0 + a_b * w1) * lift);
  v_alpha = smoothstep(0.08, 0.22, p0.z);
  gl_Position = vec4(toNdc(p0), 0.0, 1.0);
  gl_PointSize = max(8.0, u_baseR * 0.14);
  if (p0.z <= 0.08) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
  }
}
`;

const FRAG_COMET = `
precision mediump float;
varying float v_alpha;

void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float g = pow(max(1.0 - d, 0.0), 2.4);
  vec3 col = mix(vec3(1.0, 0.60, 0.34), vec3(1.0, 0.95, 0.84), smoothstep(0.62, 0.0, d));
  col *= g * 0.95 * v_alpha;
  gl_FragColor = vec4(col, 1.0);
}
`;

/* -------------------------------- 足迹点 -------------------------------- */
const VERT_PIN = `
${SHARED_CAM}
attribute vec3 a_dir;
attribute float a_idx;
uniform float u_time;
uniform float u_appearAt;
uniform float u_pinCount;
varying float v_appear;
varying float v_ph;
varying float v_glowR;
varying float v_pulseR;
varying float v_coreR;
varying float v_ringW;

void main() {
  vec3 b = rotF(a_dir);
  float appear = clamp((u_time - u_appearAt - a_idx * 45.0) / 460.0, 0.0, 1.0);
  appear = 1.0 - pow(1.0 - appear, 3.0);
  float isLast = step(u_pinCount - 1.5, a_idx);
  float ph = fract(u_time * 0.00055 + a_idx * 0.173);

  v_appear = appear;
  v_ph = ph;
  v_glowR = u_baseR * (0.052 + 0.024 * b.z) * mix(1.0, 1.24, isLast);
  v_pulseR = u_baseR * (0.016 + ph * 0.062) * appear;
  v_coreR = u_baseR * (0.0155 + 0.006 * b.z) * appear * mix(1.0, 1.16, isLast);
  v_ringW = max(0.8, u_baseR * 0.006);

  gl_Position = vec4(toNdc(b), 0.0, 1.0);
  gl_PointSize = max(1.0, v_glowR * 3.9);
  if (b.z <= 0.05 || appear <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
  }
}
`;

const FRAG_PIN = `
precision highp float;
varying float v_appear;
varying float v_ph;
varying float v_glowR;
varying float v_pulseR;
varying float v_coreR;
varying float v_ringW;

void main() {
  vec2 pc = (gl_PointCoord - 0.5) * 2.0;
  float halfSpan = max(v_glowR * 1.95, 0.001);
  float dist = length(pc) * halfSpan;

  float gd = dist / max(v_glowR, 0.001);
  float glow = clamp(exp(-gd * gd * 2.1) * 0.62, 0.0, 1.0) * v_appear;

  float ring = smoothstep(v_ringW + 0.7, v_ringW - 0.7, abs(dist - v_pulseR));
  ring *= (1.0 - v_ph) * 0.72 * v_appear;

  float core = smoothstep(v_coreR + 0.7, v_coreR - 0.7, dist) * v_appear;

  vec2 hp = pc * halfSpan - vec2(-0.16, 0.20) * v_coreR;
  float hi = smoothstep(v_coreR * 0.44 + 0.5, v_coreR * 0.44 - 0.5, length(hp)) * v_appear;

  /* 预乘 alpha，普通 source-over 混合：多个足迹点叠加也不会糊成一片白 */
  vec3 col = vec3(1.0, 0.55, 0.30) * glow * 0.60;
  col += vec3(1.0, 0.68, 0.42) * ring * 0.85;
  col += vec3(1.0, 0.50, 0.27) * core;
  col += vec3(1.0, 0.93, 0.84) * hi * 0.92;
  float alpha = clamp(glow * 0.60 + ring * 0.80 + core + hi, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

/* ------------------------------ GL 基础工具 ------------------------------ */
function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || 'shader compile failed';
    gl.deleteShader(sh);
    throw new Error(info);
  }
  return sh;
}

function makeProgram(gl, vsSrc, fsSrc) {
  const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'program link failed';
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

/**
 * 探测浏览器是否能跑这套 WebGL 渲染器（拿不到 WebGL / 导数扩展 / highp 时返回 false，由调用方降级 2D）。
 */
export function probeGlobeGL() {
  try {
    const c = document.createElement('canvas');
    c.width = 8;
    c.height = 8;
    const gl = c.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true });
    if (!gl) return false;
    const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    if (!hp || hp.precision === 0) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ land: Uint8Array }} opts  land：160×76 的 0/255 陆地掩码，按纬度从北到南排列
 */
export function createGlobeGL(canvas, opts) {
  const land = opts && opts.land;
  if (!land || land.length !== COLS * ROWS) return null;

  let gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true });
  if (!gl) return null;

  let W = 0;
  let H = 0;
  let lost = false;
  let resources = null;
  let model = { pins: 0, arcs: 0 };

  const init = () => {
    const progSphere = makeProgram(gl, VERT_SPHERE, FRAG_SPHERE);
    const progArc = makeProgram(gl, VERT_ARC, FRAG_ARC);
    const progComet = makeProgram(gl, VERT_COMET, FRAG_COMET);
    const progPin = makeProgram(gl, VERT_PIN, FRAG_PIN);

    const loc = (prog, names) => {
      const out = {};
      for (const n of names) out[n] = gl.getUniformLocation(prog, n);
      return out;
    };
    const attr = (prog, names) => {
      const out = {};
      for (const n of names) out[n] = gl.getAttribLocation(prog, n);
      return out;
    };

    const uSphere = loc(progSphere, ['u_land', 'u_rotY', 'u_rotP', 'u_center', 'u_rs', 'u_view', 'u_baseR', 'u_time', 'u_haloA']);
    const uArc = loc(progArc, ['u_rotY', 'u_rotP', 'u_center', 'u_rs', 'u_view', 'u_baseR', 'u_time']);
    const aArc = attr(progArc, ['a_a', 'a_b', 'a_om', 'a_t', 'a_side']);
    const uComet = loc(progComet, ['u_rotY', 'u_rotP', 'u_center', 'u_rs', 'u_view', 'u_baseR', 'u_time']);
    const aComet = attr(progComet, ['a_a', 'a_b', 'a_om', 'a_idx']);
    const uPin = loc(progPin, ['u_rotY', 'u_rotP', 'u_center', 'u_rs', 'u_view', 'u_baseR', 'u_time', 'u_appearAt', 'u_pinCount']);
    const aPin = attr(progPin, ['a_dir', 'a_idx']);

    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, COLS, ROWS, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, land);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    resources = {
      progSphere, progArc, progComet, progPin,
      uSphere, uArc, aArc, uComet, aComet, uPin, aPin,
      quadBuf, tex,
      arcBuf: gl.createBuffer(),
      arcVerts: 0,
      arcCount: 0,
      pinBuf: gl.createBuffer(),
      pinCount: 0,
      cometBuf: gl.createBuffer(),
      cometCount: 0,
    };
    buildBuffers();
  };

  /* 把模型的足迹点 / 弧线写进 VBO（只在数据变化时调用） */
  const buildBuffers = () => {
    if (!resources) return;
    const { pins = [], arcs = [] } = modelData;
    const pinCount = Math.min(pins.length, 64);
    const arcCount = Math.min(arcs.length, 63);
    const R = resources;

    /* 足迹点：vec3 unitDir + float index */
    const pinArr = new Float32Array(pinCount * 4);
    for (let i = 0; i < pinCount; i += 1) {
      const p = pins[i];
      pinArr[i * 4] = p.x;
      pinArr[i * 4 + 1] = p.y;
      pinArr[i * 4 + 2] = p.z;
      pinArr[i * 4 + 3] = i;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, R.pinBuf);
    gl.bufferData(gl.ARRAY_BUFFER, pinArr, gl.STATIC_DRAW);
    R.pinCount = pinCount;

    /* 弧线：每条 (SEG+1) 个采样 × 2 侧；每顶点 a_a(3) a_b(3) a_om(2) a_t(1) a_side(1) */
    const perArcVerts = (SEG + 1) * 2;
    const arcArr = new Float32Array(arcCount * perArcVerts * 10);
    const cometArr = new Float32Array(arcCount * 9);
    let o = 0;
    for (let i = 0; i < arcCount; i += 1) {
      const arc = arcs[i];
      const so = Math.max(arc.so || 0, 0.15);
      for (let k = 0; k <= SEG; k += 1) {
        const t = k / SEG;
        for (let s = 0; s < 2; s += 1) {
          arcArr[o] = arc.a.x; arcArr[o + 1] = arc.a.y; arcArr[o + 2] = arc.a.z;
          arcArr[o + 3] = arc.b.x; arcArr[o + 4] = arc.b.y; arcArr[o + 5] = arc.b.z;
          arcArr[o + 6] = arc.om; arcArr[o + 7] = 1 / so;
          arcArr[o + 8] = t;
          arcArr[o + 9] = s === 0 ? -1 : 1;
          o += 10;
        }
      }
      const co = i * 9;
      cometArr[co] = arc.a.x; cometArr[co + 1] = arc.a.y; cometArr[co + 2] = arc.a.z;
      cometArr[co + 3] = arc.b.x; cometArr[co + 4] = arc.b.y; cometArr[co + 5] = arc.b.z;
      cometArr[co + 6] = arc.om; cometArr[co + 7] = 1 / so;
      cometArr[co + 8] = i;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, R.arcBuf);
    gl.bufferData(gl.ARRAY_BUFFER, arcArr, gl.STATIC_DRAW);
    R.arcVerts = perArcVerts;
    R.arcCount = arcCount;

    gl.bindBuffer(gl.ARRAY_BUFFER, R.cometBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cometArr, gl.STATIC_DRAW);
    R.cometCount = arcCount;
  };

  let modelData = { pins: [], arcs: [] };

  const onLost = (e) => {
    e.preventDefault();
    lost = true;
    resources = null;
  };
  const onRestored = () => {
    lost = false;
    gl = canvas.getContext('webgl');
    if (!gl) return;
    try { init(); } catch { resources = null; }
  };
  canvas.addEventListener('webglcontextlost', onLost, false);
  canvas.addEventListener('webglcontextrestored', onRestored, false);

  try {
    init();
  } catch (err) {
    console.warn('[GlobeGL] init failed, fallback to 2D:', err && err.message);
    return null;
  }

  const setCameraUniforms = (prog, u, cam) => {
    gl.useProgram(prog);
    gl.uniform2f(u.u_rotY, cam.cosY, cam.sinY);
    gl.uniform2f(u.u_rotP, cam.cosP, cam.sinP);
    gl.uniform2f(u.u_center, cam.cx, cam.cy);
    gl.uniform1f(u.u_rs, cam.rs);
    gl.uniform2f(u.u_view, cam.cw, cam.ch);
    gl.uniform1f(u.u_baseR, cam.baseR);
    gl.uniform1f(u.u_time, cam.now);
  };

  const bindAttr = (location, size, stride, offset) => {
    if (location < 0) return;
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
  };

  return {
    resize() {
      const cwCss = canvas.clientWidth;
      const chCss = canvas.clientHeight;
      if (!cwCss || !chCss) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.max(1, Math.round(cwCss * dpr));
      const ch = Math.max(1, Math.round(chCss * dpr));
      if (cw !== W || ch !== H) {
        W = cw;
        H = ch;
        canvas.width = cw;
        canvas.height = ch;
      }
    },

    setModel(next) {
      modelData = {
        pins: (next && next.pins) || [],
        arcs: (next && next.arcs) || [],
      };
      model = { pins: modelData.pins.length, arcs: modelData.arcs.length };
      if (!lost && resources) buildBuffers();
    },

    render(state) {
      if (lost || !resources || !W || !H) return;
      const { now, yaw, pitch, viewK, appearAt } = state;
      const R = resources;
      const cw = W;
      const ch = H;
      const minDim = Math.min(cw, ch);
      const baseR = minDim * 0.415;
      const rs = baseR * viewK;
      const haloA = Math.min(Math.max(1.2 - viewK, 0.18), 1);
      const cam = {
        now,
        cw, ch,
        cx: cw / 2,
        cy: ch / 2,
        baseR,
        rs,
        cosY: Math.cos(yaw),
        sinY: Math.sin(yaw),
        cosP: Math.cos(pitch),
        sinP: Math.sin(pitch),
      };

      gl.viewport(0, 0, cw, ch);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);

      /* 1. 球体 + 夜空 */
      gl.disable(gl.BLEND);
      gl.useProgram(R.progSphere);
      setCameraUniforms(R.progSphere, R.uSphere, cam);
      gl.uniform1f(R.uSphere.u_haloA, haloA);
      gl.uniform1i(R.uSphere.u_land, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, R.tex);
      gl.bindBuffer(gl.ARRAY_BUFFER, R.quadBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(0);

      /* 2~4. 弧线 / 微光 / 足迹点：纯加色混合 */
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);

      if (R.arcCount > 0) {
        gl.useProgram(R.progArc);
        setCameraUniforms(R.progArc, R.uArc, cam);
        gl.bindBuffer(gl.ARRAY_BUFFER, R.arcBuf);
        const stride = 10 * 4;
        bindAttr(R.aArc.a_a, 3, stride, 0);
        bindAttr(R.aArc.a_b, 3, stride, 12);
        bindAttr(R.aArc.a_om, 2, stride, 24);
        bindAttr(R.aArc.a_t, 1, stride, 32);
        bindAttr(R.aArc.a_side, 1, stride, 36);
        for (let i = 0; i < R.arcCount; i += 1) {
          gl.drawArrays(gl.TRIANGLE_STRIP, i * R.arcVerts, R.arcVerts);
        }
        const names = ['a_a', 'a_b', 'a_om', 'a_t', 'a_side'];
        for (const n of names) gl.disableVertexAttribArray(R.aArc[n]);

        gl.useProgram(R.progComet);
        setCameraUniforms(R.progComet, R.uComet, cam);
        gl.bindBuffer(gl.ARRAY_BUFFER, R.cometBuf);
        const cStride = 9 * 4;
        bindAttr(R.aComet.a_a, 3, cStride, 0);
        bindAttr(R.aComet.a_b, 3, cStride, 12);
        bindAttr(R.aComet.a_om, 2, cStride, 24);
        bindAttr(R.aComet.a_idx, 1, cStride, 32);
        gl.drawArrays(gl.POINTS, 0, R.cometCount);
        for (const n of ['a_a', 'a_b', 'a_om', 'a_idx']) gl.disableVertexAttribArray(R.aComet[n]);
      }

      if (R.pinCount > 0) {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(R.progPin);
        setCameraUniforms(R.progPin, R.uPin, cam);
        gl.uniform1f(R.uPin.u_appearAt, appearAt);
        gl.uniform1f(R.uPin.u_pinCount, R.pinCount);
        gl.bindBuffer(gl.ARRAY_BUFFER, R.pinBuf);
        bindAttr(R.aPin.a_dir, 3, 16, 0);
        bindAttr(R.aPin.a_idx, 1, 16, 12);
        gl.drawArrays(gl.POINTS, 0, R.pinCount);
        gl.disableVertexAttribArray(R.aPin.a_dir);
        gl.disableVertexAttribArray(R.aPin.a_idx);
      }

      gl.disable(gl.BLEND);
    },

    destroy() {
      canvas.removeEventListener('webglcontextlost', onLost, false);
      canvas.removeEventListener('webglcontextrestored', onRestored, false);
      resources = null;
    },
  };
}
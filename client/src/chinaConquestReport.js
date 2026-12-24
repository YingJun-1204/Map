// 中国制霸战报：把当前足迹渲染成一张 1080 × 1500 的宣纸风分享海报（Canvas 2D，无外部依赖）
import { CHINA_MAP, LEVELS, REGION_ORDER, REGION_TOTAL, BADGES, computeConquest, isOuterLabel } from './chinaConquest.js';

const SERIF = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", serif';
const SANS = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", sans-serif';
const LATIN = '"Cormorant Garamond", "Times New Roman", "Songti SC", serif';
const MONO = 'ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", monospace';

const INK = '#2b261f';
const INK_SOFT = '#6a5f50';
const ACCENT = '#c9572b';
const GOLD = '#a8791f';

export const REPORT_WIDTH = 1080;
export const REPORT_HEIGHT = 1500;

/* ---------- 静态资源缓存：多次导出复用，避免重复解析路径和重绘纸底 ---------- */
const PATH_CACHE = new Map(); // adcode → Path2D
let seaPaths = null;
let paperLayer = null; // { canvas, w, h }

function getProvincePath(p) {
  let path = PATH_CACHE.get(p.id);
  if (!path) {
    path = new Path2D(p.d);
    PATH_CACHE.set(p.id, path);
  }
  return path;
}

function getSeaPaths() {
  if (!seaPaths) {
    seaPaths = {
      ctx: new Path2D(CHINA_MAP.sea.ctx),
      dash: new Path2D(CHINA_MAP.sea.dash),
      islands: new Path2D(CHINA_MAP.sea.islands),
    };
  }
  return seaPaths;
}

/** 纸底（渐变 + 暖光 + 纹理颗粒 + 双线边框）只画一次，导出时整张贴入 */
function getPaperLayer(W, H) {
  if (paperLayer && paperLayer.w === W && paperLayer.h === H) return paperLayer.canvas;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  drawPaper(canvas.getContext('2d'), W, H);
  paperLayer = { canvas, w: W, h: H };
  return canvas;
}

function rgba(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function roundedPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 等距字距文字（左起，返回总宽） */
function spacedText(ctx, str, x, y, spacing) {
  const chars = Array.from(str);
  ctx.textAlign = 'left';
  let cx = x;
  for (const ch of chars) {
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + spacing;
  }
  return cx - spacing - x;
}

function spacedTextRight(ctx, str, right, y, spacing) {
  const chars = Array.from(str);
  ctx.textAlign = 'left';
  let total = 0;
  for (const ch of chars) total += ctx.measureText(ch).width + spacing;
  total -= spacing;
  let cx = right - total;
  for (const ch of chars) {
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + spacing;
  }
}

function drawPaper(ctx, W, H) {
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#f8f2e5');
  bg.addColorStop(0.55, '#f2ead9');
  bg.addColorStop(1, '#ebe1cd');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  let glow = ctx.createRadialGradient(920, 80, 20, 920, 80, 620);
  glow.addColorStop(0, 'rgba(217,112,63,0.12)');
  glow.addColorStop(1, 'rgba(217,112,63,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  glow = ctx.createRadialGradient(90, 1320, 20, 90, 1320, 560);
  glow.addColorStop(0, 'rgba(47,77,66,0.10)');
  glow.addColorStop(1, 'rgba(47,77,66,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // 纸纹颗粒：线性同余，保证每次导出的纹理一致
  let seed = 20261224;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 900; i += 1) {
    ctx.fillStyle = `rgba(110,88,55,${(0.02 + rnd() * 0.035).toFixed(3)})`;
    ctx.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2, 1 + rnd() * 2);
  }

  // 双线边框
  ctx.strokeStyle = 'rgba(46,41,33,0.42)';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(26, 26, W - 52, H - 52);
  ctx.strokeStyle = 'rgba(46,41,33,0.2)';
  ctx.lineWidth = 0.9;
  ctx.strokeRect(36, 36, W - 72, H - 72);
}

function drawSeal(ctx, x, y) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-4 * Math.PI / 180);
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 4.5;
  ctx.strokeRect(-38, -38, 76, 76);
  ctx.lineWidth = 1;
  ctx.strokeStyle = rgba(ACCENT, 0.6);
  ctx.strokeRect(-31, -31, 62, 62);
  ctx.fillStyle = ACCENT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 23px ${SERIF}`;
  ctx.fillText('制', -14, 1);
  ctx.fillText('霸', 14, 1);
  ctx.restore();
}

function drawMap(ctx, state, S) {
  const card = { x: 60, y: 244, w: 960, h: 684 };
  roundedPath(ctx, card.x, card.y, card.w, card.h, 14);
  ctx.fillStyle = '#fbf6ea';
  ctx.fill();
  ctx.strokeStyle = 'rgba(46,41,33,0.18)';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  const pad = 14;
  const mScale = Math.min((card.w - pad * 2) / CHINA_MAP.viewW, (card.h - pad * 2) / CHINA_MAP.viewH);
  const tx = card.x + (card.w - CHINA_MAP.viewW * mScale) / 2;
  const ty = card.y + (card.h - CHINA_MAP.viewH * mScale) / 2;
  ctx.save();
  ctx.translate(tx, ty);
  ctx.scale(mScale, mScale);

  // 省份色块
  ctx.lineJoin = 'round';
  for (const p of CHINA_MAP.provinces) {
    const lvRaw = state[p.id] || 0;
    const lv = LEVELS[lvRaw] || LEVELS[0];
    const path = getProvincePath(p);
    ctx.fillStyle = lv.color;
    ctx.fill(path);
    ctx.strokeStyle = lvRaw ? 'rgba(46,41,33,0.45)' : 'rgba(46,41,33,0.28)';
    ctx.lineWidth = lvRaw ? 1.0 : 0.85;
    ctx.stroke(path);
  }

  // 引线
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(46,41,33,0.42)';
  for (const p of CHINA_MAP.provinces) {
    const L = p.label;
    if (!L.leader) continue;
    ctx.beginPath();
    ctx.moveTo(L.x, L.y);
    ctx.lineTo(L.leader[0], L.leader[1]);
    ctx.stroke();
  }

  // 省名
  ctx.textBaseline = 'middle';
  for (const p of CHINA_MAP.provinces) {
    const L = p.label;
    const lvRaw = state[p.id] || 0;
    const outer = isOuterLabel(p);
    ctx.font = `${lvRaw >= 3 ? 700 : 600} ${L.size}px ${SANS}`;
    ctx.textAlign = L.anchor === 'start' ? 'left' : (L.anchor === 'end' ? 'right' : 'center');
    ctx.fillStyle = outer ? (lvRaw ? '#3a3025' : '#948772') : (lvRaw ? LEVELS[lvRaw].text : '#948772');
    if (outer) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(248,243,233,0.92)';
      ctx.lineWidth = 3.2;
      ctx.strokeText(p.short, L.x, L.y + 0.5);
      ctx.restore();
    }
    ctx.fillText(p.short, L.x, L.y + 0.5);
  }

  // 南海诸岛附图
  const sb = CHINA_MAP.sea.box;
  roundedPath(ctx, sb.x, sb.y, sb.w, sb.h, sb.r);
  ctx.fillStyle = '#f2ebdb';
  ctx.fill();
  const sp = getSeaPaths();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = '#e7ddc8';
  ctx.fill(sp.ctx);
  ctx.fillStyle = 'rgba(78,66,50,0.78)';
  ctx.fill(sp.dash);
  ctx.fillStyle = '#6e5f49';
  ctx.fill(sp.islands);
  ctx.restore();
  ctx.strokeStyle = 'rgba(46,41,33,0.38)';
  ctx.lineWidth = 1;
  roundedPath(ctx, sb.x, sb.y, sb.w, sb.h, sb.r);
  ctx.stroke();
  ctx.font = `500 11px ${SERIF}`;
  ctx.fillStyle = INK_SOFT;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('南海诸岛', CHINA_MAP.sea.label.x, CHINA_MAP.sea.label.y);

  ctx.restore();
}

function drawTitleBlock(ctx, S) {
  const resY = 952;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `600 12px ${SANS}`;
  ctx.fillStyle = ACCENT;
  spacedText(ctx, 'MY CONQUEST TITLE', 72, resY + 34, 2.4);
  ctx.font = `900 60px ${SERIF}`;
  ctx.fillStyle = S.title.name === '中国制霸' ? GOLD : INK;
  spacedText(ctx, S.title.name, 68, resY + 104, 5);
  ctx.font = `500 17px ${SANS}`;
  ctx.fillStyle = INK_SOFT;
  ctx.fillText(`点亮 ${S.lit} / 34 省区 · 跨越 ${S.regionsTouched} 大地理区 · 解锁 ${S.unlocked.length} 枚徽章`, 72, resY + 140);

  // 右侧得分
  ctx.font = `600 12px ${SANS}`;
  ctx.fillStyle = INK_SOFT;
  spacedTextRight(ctx, 'CONQUEST SCORE', 1008, resY + 34, 2);
  ctx.textAlign = 'right';
  ctx.font = `700 70px ${LATIN}`;
  ctx.fillStyle = INK;
  ctx.fillText(String(S.score), 1008, resY + 108);
  ctx.font = `500 18px ${SANS}`;
  ctx.fillStyle = INK_SOFT;
  ctx.fillText('/ 170', 1008, resY + 138);
  ctx.font = `600 18px ${SANS}`;
  ctx.fillStyle = ACCENT;
  ctx.fillText(`制霸率 ${S.pct}%`, 1008, resY + 164);

  ctx.fillStyle = 'rgba(46,41,33,0.26)';
  ctx.fillRect(72, resY + 178, 936, 1.4);
  return resY;
}

function drawRegions(ctx, S, resY) {
  const regTop = resY + 200;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `700 14px ${SANS}`;
  ctx.fillStyle = INK;
  spacedText(ctx, '七大地理区', 72, regTop + 14, 2);

  const cols = [72, 552];
  const colW = 456;
  const rowH = 32;
  REGION_ORDER.forEach((r, i) => {
    const col = i < 4 ? 0 : 1;
    const row = i < 4 ? i : i - 4;
    const x = cols[col];
    const y = regTop + 34 + row * rowH;
    const n = S.regionLit[r];
    const tot = REGION_TOTAL[r];
    ctx.font = `700 15px ${SERIF}`;
    ctx.fillStyle = INK;
    ctx.textAlign = 'left';
    ctx.fillText(r, x, y + 11);
    const bx = x + 48;
    const bw = colW - 48 - 48;
    ctx.fillStyle = 'rgba(46,41,33,0.1)';
    roundedPath(ctx, bx, y + 1, bw, 9, 4.5);
    ctx.fill();
    if (n > 0) {
      ctx.fillStyle = n === tot ? GOLD : ACCENT;
      roundedPath(ctx, bx, y + 1, Math.max(9, bw * (n / tot)), 9, 4.5);
      ctx.fill();
    }
    ctx.font = `500 12px ${MONO}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = n === tot ? GOLD : INK_SOFT;
    ctx.fillText(`${n}/${tot}`, x + colW, y + 11);
  });
  return regTop + 34 + 4 * rowH + 14;
}

function drawBadges(ctx, S, badgeTop) {
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `700 14px ${SANS}`;
  ctx.fillStyle = INK;
  spacedText(ctx, '成就徽章', 72, badgeTop + 10, 2);
  ctx.font = `500 12px ${SANS}`;
  ctx.fillStyle = INK_SOFT;
  ctx.fillText(`已解锁 ${S.unlocked.length} / ${BADGES.length}`, 160, badgeTop + 10);

  if (!S.unlocked.length) {
    ctx.font = `500 15px ${SANS}`;
    ctx.fillStyle = INK_SOFT;
    ctx.fillText('暂无解锁 —— 去点亮版图，把徽章集齐。', 72, badgeTop + 50);
    return;
  }

  let cx = 72;
  let cy = badgeTop + 26;
  ctx.textBaseline = 'middle';
  for (const b of S.unlocked) {
    ctx.font = `700 15px ${SERIF}`;
    const textW = ctx.measureText(b.name).width;
    const chipW = 34 + 8 + textW + 16;
    if (cx + chipW > 1008) { cx = 72; cy += 44; }
    roundedPath(ctx, cx, cy, chipW, 34, 8);
    ctx.fillStyle = '#fff9f0';
    ctx.fill();
    ctx.strokeStyle = 'rgba(194,90,43,0.5)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    roundedPath(ctx, cx + 5, cy + 5, 24, 24, 5);
    ctx.fillStyle = ACCENT;
    ctx.fill();
    ctx.fillStyle = '#fff8ee';
    ctx.font = `700 13px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.fillText(b.icon, cx + 17, cy + 18);
    ctx.textAlign = 'left';
    ctx.fillStyle = INK;
    ctx.fillText(b.name, cx + 36, cy + 18);
    cx += chipW + 8;
  }
  ctx.textBaseline = 'alphabetic';
}

function drawFooter(ctx) {
  ctx.fillStyle = 'rgba(46,41,33,0.24)';
  ctx.fillRect(72, 1444, 936, 1);
  ctx.textAlign = 'left';
  ctx.font = `600 13px ${SANS}`;
  ctx.fillStyle = INK_SOFT;
  spacedText(ctx, '漫迹 MANJI  ·  中国制霸生成器', 72, 1470, 1.6);
  ctx.font = `500 13px ${SERIF}`;
  ctx.fillStyle = INK_SOFT;
  spacedTextRight(ctx, '足迹所至 · 山河皆有回声', 1008, 1470, 2);
}

/** 渲染制霸战报，返回离屏 canvas（1080 × 1500） */
export function renderConquestReport(state) {
  const S = computeConquest(state);
  const W = REPORT_WIDTH;
  const H = REPORT_HEIGHT;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');

  ctx.drawImage(getPaperLayer(W, H), 0, 0);

  // 页眉
  ctx.textBaseline = 'alphabetic';
  ctx.font = `600 14px ${SANS}`;
  ctx.fillStyle = ACCENT;
  spacedText(ctx, 'MANJI  ·  CHINA CONQUEST REPORT', 72, 94, 3);
  ctx.textAlign = 'left';
  ctx.font = `900 92px ${SERIF}`;
  ctx.fillStyle = INK;
  spacedText(ctx, '中国制霸', 66, 198, 8);
  drawSeal(ctx, 968, 150);
  ctx.font = `500 19px ${SANS}`;
  ctx.fillStyle = INK_SOFT;
  spacedText(ctx, '我的中国足迹 · 34 个省级行政区', 72, 226, 1.4);

  drawMap(ctx, state, S);
  const resY = drawTitleBlock(ctx, S);
  const badgeTop = drawRegions(ctx, S, resY);
  drawBadges(ctx, S, badgeTop);
  drawFooter(ctx);
  return cv;
}
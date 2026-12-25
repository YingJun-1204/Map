// 漫迹 50 秒品牌片《点亮》· 逐帧渲染与编码
// 用法：node render.mjs [--force] [--no-encode] [--workers 4]
// 原理：静态服务器 + 无头 Edge（1920×1080）+ window.__setTime(t) 确定性逐帧截图（含真实 30fps 序列解码等待）+ FFmpeg H.264 编码
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../scripts/cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const promoRoot = path.resolve(here);
const framesDir = path.join(promoRoot, 'frames');
const audioPath = path.join(promoRoot, 'audio', 'final_mix.wav');
const ffmpeg = fs.existsSync(path.join(promoRoot, 'tools', 'ffmpeg.exe')) ? path.join(promoRoot, 'tools', 'ffmpeg.exe') : 'ffmpeg';
const outMp4 = path.join(promoRoot, '漫迹_品牌宣传片_50s_1080p30.mp4');
const FPS = 30, DURATION = 50, TOTAL = FPS * DURATION;
const PORT = 8766, CDP_PORT = 9558;
const force = process.argv.includes('--force');
const noEncode = process.argv.includes('--no-encode');
const wi = process.argv.indexOf('--workers');
const workers = wi >= 0 ? Math.max(1, parseInt(process.argv[wi + 1] || '1', 10)) : 4;
fs.mkdirSync(framesDir, { recursive: true });
if (force) {
  // 50.0s / 1500 帧；清理旧版尾部多余帧避免干扰
  for (const f of fs.readdirSync(framesDir)) {
    const m = /^frame_(\d+)\.png$/.exec(f);
    if (m && Number(m[1]) >= TOTAL) fs.rmSync(path.join(framesDir, f));
  }
}

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.otf': 'font/otf', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.wav': 'audio/wav' };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  const filePath = path.join(promoRoot, urlPath === '/' ? 'src/index.html' : urlPath);
  if (!filePath.startsWith(promoRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(filePath).pipe(res);
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const frameName = (i) => `frame_${String(i).padStart(5, '0')}.png`;
const frameOk = (i) => { try { return fs.statSync(path.join(framesDir, frameName(i))).size > 20000; } catch { return false; } };

const browsers = [];
let failed = false;
const t0 = Date.now();
let renderedTotal = 0, skippedTotal = 0;
async function runWorker(k) {
  const browser = await launchBrowser({ width: 1920, height: 1080, port: CDP_PORT + k });
  browsers.push(browser);
  await browser.navigate(`http://127.0.0.1:${PORT}/src/index.html?render=1`);
  await browser.waitFor('window.__READY === true', 40000);
  let done = 0;
  const wk0 = Date.now();
  for (let i = k; i < TOTAL; i += workers) {
    const file = path.join(framesDir, frameName(i));
    if (!force && frameOk(i)) { skippedTotal += 1; continue; }
    const t = i / FPS;
    // 必须等待 __setTime 完成（序列帧 decode）后再等待两帧渲染，才能保证截图与时间线严格一致
    await browser.eval(`window.__setTime(${t}).then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))`);
    const { data } = await browser.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    done += 1; renderedTotal += 1;
    if (done % 20 === 0) {
      const rate = done / Math.max((Date.now() - wk0) / 1000, 1e-6);
      const el = (Date.now() - t0) / 1000;
      console.log(`[W${k}] 本机 ${String(done).padStart(4)} 帧  合计已渲 ${renderedTotal} 帧  t=${t.toFixed(2)}s  ${rate.toFixed(2)} fps/worker  已耗时 ${el.toFixed(0)}s`);
    }
  }
  if (browser.errors.length) console.log(`[W${k}] 页面错误:`, browser.errors);
}
try {
  await Promise.all(Array.from({ length: workers }, (_, k) => runWorker(k)));
  console.log(`逐帧渲染完成：新渲染 ${renderedTotal} 帧（跳过已有 ${skippedTotal} 帧），${workers} 路并行，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} catch (err) {
  failed = true;
  console.error('渲染失败:', err);
} finally {
  await Promise.allSettled(browsers.map((b) => b.close()));
  await new Promise((r) => server.close(r));
}
if (failed) process.exit(1);

const missing = [];
for (let i = 0; i < TOTAL; i += 1) if (!frameOk(i)) missing.push(i);
if (missing.length) { console.error('缺少帧:', missing.slice(0, 20)); process.exit(1); }

if (!noEncode) {
  const args = [
    '-hide_banner', '-loglevel', 'warning', '-y',
    '-framerate', String(FPS), '-start_number', '0', '-i', path.join(framesDir, 'frame_%05d.png'),
    '-i', audioPath,
    '-vf', 'scale=flags=lanczos+accurate_rnd+full_chroma_int:out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '15', '-profile:v', 'high', '-level', '4.1',
    '-x264-params', 'keyint=60:min-keyint=30:bframes=2:ref=4',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-t', String(DURATION), '-movflags', '+faststart',
    outMp4,
  ];
  console.log('开始编码 H.264 / AAC →', path.basename(outMp4));
  const r = spawnSync(ffmpeg, args, { cwd: promoRoot, stdio: 'inherit' });
  if (r.status !== 0) { console.error('FFmpeg 编码失败，退出码', r.status); process.exit(1); }
  console.log('成片已输出:', outMp4, (fs.statSync(outMp4).size / 1024 / 1024).toFixed(1) + ' MB');
}
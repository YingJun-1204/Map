// 预览工具：在单个无头浏览器会话里渲染任意时间点的 1920×1080 静帧
// 用法：node scripts/preview_times.mjs 1.2,3.4,8.8  或  node scripts/preview_times.mjs --sheet a,b,c
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../scripts/cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const promoRoot = path.resolve(here, '..');
const outDir = path.join(promoRoot, '.work', 'previews');
fs.mkdirSync(outDir, { recursive: true });
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const times = (args[0] || '0,2.6,5.4,8.8,13.8,16.8,18.6,24.2,27.8,33.2,37.2,40.8,46.5')
  .split(',').map((x) => Number(x.trim())).filter((x) => Number.isFinite(x));
const tag = (process.argv.find((a) => a.startsWith('--tag=')) || '--tag=cur').slice(6);

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.otf': 'font/otf', '.ttf': 'font/ttf', '.wav': 'audio/wav' };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  const filePath = path.join(promoRoot, urlPath === '/' ? 'src/index.html' : urlPath);
  if (!filePath.startsWith(promoRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(filePath).pipe(res);
});
const port = 8781;
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const b = await launchBrowser({ width: 1920, height: 1080, port: 9571 });
try {
  await b.navigate(`http://127.0.0.1:${port}/src/index.html?render=1`);
  await b.waitFor('window.__READY === true', 40000);
  console.log('ready. fonts:', await b.eval('({serif: document.fonts.check("68px ManjiSerif"), sans: document.fonts.check("16px ManjiSans"), geo: document.fonts.check("italic 20px ManjiGeorgia")})'));
  for (const t of times) {
    await b.eval(`window.__setTime(${t})`);
    await b.sleep(95);
    const file = path.join(outDir, `${tag}_t_${t.toFixed(2).padStart(5, '0')}.png`);
    await b.screenshot(file);
    console.log('shot', path.basename(file));
  }
  const errs = b.errors.filter((e) => !/favicon|net::ERR_/.test(e));
  if (errs.length) console.log('ERRORS:', errs);
  else console.log('no console errors');
} finally {
  await b.close();
  await new Promise((r) => server.close(r));
}
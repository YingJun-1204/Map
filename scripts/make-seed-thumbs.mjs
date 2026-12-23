// 为演示照片预生成 420px 缩略图：用无头 Edge 的 Canvas 压缩，不依赖任何原生图像库
// 运行：node scripts/make-seed-thumbs.mjs  → 输出到 server/seed/photos/thumbs/
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const photosDir = path.join(root, 'server', 'seed', 'photos');
const outDir = path.join(photosDir, 'thumbs');
const names = ['xihu', 'huangshan', 'waitan', 'gugong', 'chengdu', 'erhai'];

const server = http.createServer((req, res) => {
  const name = path.basename(decodeURIComponent(req.url.split('?')[0]));
  const file = path.join(photosDir, name);
  if (!fs.existsSync(file)) { res.statusCode = 404; res.end('not found'); return; }
  res.setHeader('Content-Type', 'image/jpeg');
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

fs.mkdirSync(outDir, { recursive: true });
const b = await launchBrowser({ width: 800, height: 600, port: 9341 });
try {
  await b.navigate(`http://127.0.0.1:${port}/${names[0]}.jpg`);
  for (const name of names) {
    const res = await b.eval(`(async () => {
      const blob = await (await fetch('/${name}.jpg')).blob();
      const bmp = await createImageBitmap(blob);
      const scale = Math.min(1, 420 / Math.max(bmp.width, bmp.height));
      const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bmp, 0, 0, w, h); bmp.close?.();
      const out = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.78));
      const buf = new Uint8Array(await out.arrayBuffer());
      let s = ''; const chunk = 0x8000;
      for (let i = 0; i < buf.length; i += chunk) s += String.fromCharCode.apply(null, buf.subarray(i, i + chunk));
      return { w, h, original: blob.size, bytes: out.size, b64: btoa(s) };
    })()`);
    fs.writeFileSync(path.join(outDir, `${name}.jpg`), Buffer.from(res.b64, 'base64'));
    console.log(`${name}.jpg  ${res.original} → ${res.bytes} 字节（${res.w}×${res.h}）`);
  }
} finally {
  await b.close();
  server.close();
}
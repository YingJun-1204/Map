// 用系统自带的 Edge（无头模式）把站点 favicon.svg 渲染成 256×256 PNG，
// 再封装成 Windows ICO（Vista+ 支持 PNG 压缩的图标），作为桌面端图标。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = path.resolve(desktopDir, '..');
const svgPath = path.join(projectRoot, 'client', 'public', 'favicon.svg');
const svg = fs.readFileSync(svgPath, 'utf8');

const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const edge = EDGE_PATHS.find((p) => fs.existsSync(p));
if (!edge) {
  console.error('未找到 Microsoft Edge，无法生成图标');
  process.exit(1);
}

const buildDir = path.join(desktopDir, 'build');
fs.mkdirSync(buildDir, { recursive: true });
const pngPath = path.join(buildDir, 'icon.png');
const icoPath = path.join(buildDir, 'icon.ico');

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
svg{display:block;width:256px;height:256px}
</style></head><body>${svg}</body></html>`;
const htmlPath = path.join(os.tmpdir(), `manji-icon-${Date.now()}.html`);
const profileDir = path.join(os.tmpdir(), `manji-icon-edge-${Date.now()}`);
fs.writeFileSync(htmlPath, html, 'utf8');
fs.rmSync(pngPath, { force: true });

const r = spawnSync(edge, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--no-first-run',
  `--user-data-dir=${profileDir}`,
  '--force-device-scale-factor=1',
  '--default-background-color=00000000',
  '--window-size=256,256',
  `--screenshot=${pngPath}`,
  `file:///${htmlPath.replace(/\\/g, '/')}`,
], { stdio: 'ignore', timeout: 30000 });
// Edge 的启动进程会先返回，截图由子进程稍后写入磁盘：轮询等待文件出现
// （期间不能删除 html 与 profileDir，子进程还要读取它们）
for (let i = 0; i < 80 && !fs.existsSync(pngPath); i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 150));
}
await new Promise((resolve) => setTimeout(resolve, 200));
fs.rmSync(htmlPath, { force: true });
fs.rmSync(profileDir, { recursive: true, force: true });

if (!fs.existsSync(pngPath)) {
  console.error('Edge 截图失败，未生成 icon.png', r.status);
  process.exit(1);
}
const png = fs.readFileSync(pngPath);
if (png.readUInt32BE(0) !== 0x89504e47) {
  console.error('icon.png 不是有效的 PNG');
  process.exit(1);
}

// ICONDIR(6) + ICONDIRENTRY(16) + PNG 数据
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
const entry = Buffer.alloc(16);
entry.writeUInt8(0, 0); // 256
entry.writeUInt8(0, 1); // 256
entry.writeUInt8(0, 2);
entry.writeUInt8(0, 3);
entry.writeUInt16LE(1, 4);
entry.writeUInt16LE(32, 6);
entry.writeUInt32LE(png.length, 8);
entry.writeUInt32LE(22, 12);
fs.writeFileSync(icoPath, Buffer.concat([header, entry, png]));
console.log(`[icon] 生成 desktop/build/icon.ico（${(png.length / 1024).toFixed(1)} KB 内嵌 PNG）`);
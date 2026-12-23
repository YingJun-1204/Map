// 把仓库里唯一一份后端源码与前端构建产物同步到 desktop/ 目录，
// 供本地运行（electron .）与 electron-builder 打包使用，避免维护两份代码。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = path.resolve(desktopDir, '..');

const copies = [
  { name: '后端源码', from: path.join(projectRoot, 'server', 'src'), to: path.join(desktopDir, 'server', 'src') },
  { name: '前端构建产物', from: path.join(projectRoot, 'client', 'dist'), to: path.join(desktopDir, 'client', 'dist') },
];

for (const { name, from, to } of copies) {
  if (!fs.existsSync(from)) {
    if (name === '前端构建产物') {
      console.error('未找到 client/dist，请先在项目根目录执行：npm --prefix client run build');
    } else {
      console.error(`未找到 ${from}`);
    }
    process.exit(1);
  }
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
  const count = fs.readdirSync(to, { recursive: true }).length;
  console.log(`[sync] ${name}: ${path.relative(projectRoot, from)} → desktop/${path.relative(desktopDir, to)} (${count} 项)`);
}
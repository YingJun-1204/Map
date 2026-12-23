// 清理 uploads 目录中「数据库里已经没有引用」的孤儿文件（例如上传中途崩溃、进程被杀留下的残片）
// 用法：
//   node --disable-warning=ExperimentalWarning scripts/cleanup-orphans.mjs          # 只预览，不删除
//   node --disable-warning=ExperimentalWarning scripts/cleanup-orphans.mjs --apply  # 真正删除
// 默认只清理修改时间超过 1 小时的文件，避免误删正在上传中的文件；可用 --hours=0 调整
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import { db } from '../src/db.js';

const apply = process.argv.includes('--apply');
const hoursArg = process.argv.find((a) => a.startsWith('--hours='));
const minAgeMs = Math.max(0, Number(hoursArg ? hoursArg.split('=')[1] : 1) || 0) * 60 * 60 * 1000;

const rows = db.prepare('SELECT filename, thumb_filename FROM photos').all();
const referenced = new Set();
for (const r of rows) {
  if (r.filename) referenced.add(r.filename);
  if (r.thumb_filename) referenced.add(r.thumb_filename);
}

const now = Date.now();
let total = 0;
let bytes = 0;
for (const name of fs.readdirSync(config.uploadsDir)) {
  if (referenced.has(name)) continue;
  const full = path.join(config.uploadsDir, name);
  let stat;
  try { stat = fs.statSync(full); } catch { continue; }
  if (!stat.isFile() || now - stat.mtimeMs < minAgeMs) continue;
  total += 1;
  bytes += stat.size;
  if (apply) {
    try { fs.unlinkSync(full); } catch (err) { console.warn(`删除失败 ${name}: ${err.message}`); }
  } else {
    console.log(`[预览] ${name}  ${(stat.size / 1024).toFixed(1)} KB`);
  }
}

const mb = (bytes / (1024 * 1024)).toFixed(2);
if (apply) console.log(`已清理孤儿文件 ${total} 个，释放 ${mb} MB`);
else console.log(`发现孤儿文件 ${total} 个，共 ${mb} MB（未删除，加 --apply 执行清理）`);
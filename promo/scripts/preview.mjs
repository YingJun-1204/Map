// 兼容入口：预览任意时间点静帧（实际实现见 preview_times.mjs）
// 用法：node scripts/preview.mjs 1.2,3.6,8.8   或   node scripts/preview_times.mjs --tag=a 1.2,3.6
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, [path.join(here, 'preview_times.mjs'), ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
// 只处理 SQLite 有引用的文件。复制时不删除源文件，不覆盖同名且内容不同的目标。
// 先备份，暂停写入后执行最终同步。--to-local 也可取回切换后新增的照片。
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { config } from '../src/config.js';
import { createStorage, localPath, photoName } from '../src/storage.js';

const mode = process.argv[2];
if (!['--to-cos', '--to-local', '--verify'].includes(mode)) {
  throw new Error('指定 --to-cos、--to-local 或 --verify');
}
const cos = createStorage('cos');
const local = createStorage('local');
const db = new DatabaseSync(path.join(config.dataDir, 'travel.db'), { readOnly: true });
const rows = db.prepare(`SELECT filename AS name, size_bytes AS size FROM photos
  UNION SELECT thumb_filename, thumb_size_bytes FROM photos WHERE thumb_filename!=''`).all();
db.close();

async function digest(store, name) {
  const hash = createHash('sha256');
  let size = 0;
  try {
    const { stream } = await store.read(name);
    for await (const chunk of stream) { size += chunk.length; hash.update(chunk); }
    return { size, hash: hash.digest('hex') };
  } catch (e) {
    if (e.status === 404 || e.code === 'ENOENT') return null;
    throw e;
  }
}

let copied = 0;
let bytes = 0;
for (const row of rows) {
  const name = photoName(row.name);
  let disk = await digest(local, name);
  let remote = await digest(cos, name);
  if (!remote && disk && mode === '--to-cos') {
    const ext = path.extname(name).slice(1).toLowerCase();
    await cos.put(name, localPath(name), 'image/' + (ext === 'jpg' ? 'jpeg' : ext));
    remote = await digest(cos, name);
    copied++;
  }
  if (!disk && remote && mode === '--to-local') {
    const target = localPath(name);
    const temp = target + '.restore-' + process.pid;
    const { stream } = await cos.read(name);
    await pipeline(stream, fs.createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(temp)) hash.update(chunk);
    if (hash.digest('hex') !== remote.hash) throw new Error('还原数据校验失败');
    await fs.promises.link(temp, target);
    await fs.promises.unlink(temp);
    disk = await digest(local, name);
    copied++;
  }
  if (!disk || !remote || disk.hash !== remote.hash || (row.size > 0 && row.size !== disk.size)) {
    throw new Error('照片缺失、大小或校验值不一致，停止切换。文件 ' + name);
  }
  await cos.assertPrivate(name);
  bytes += disk.size;
}
console.log(JSON.stringify({ mode, copied, verified: rows.length, bytes, anonymousDenied: rows.length }));

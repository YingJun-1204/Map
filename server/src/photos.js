import { pipeline } from 'node:stream/promises';
import { db } from './db.js';
import { createStorage, photoName } from './storage.js';

const storage = createStorage();
const disk = createStorage('local');
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_photo_filename ON photos(filename);
  CREATE INDEX IF NOT EXISTS idx_thumb_filename ON photos(thumb_filename);
  CREATE TABLE IF NOT EXISTS photo_cleanup (
    store TEXT NOT NULL, name TEXT NOT NULL, due INTEGER NOT NULL, PRIMARY KEY(store, name)
  );
`);
const owner = db.prepare(`SELECT 1 FROM photos p JOIN footprints f ON f.id = p.footprint_id
  WHERE (p.filename = ? OR p.thumb_filename = ?) AND f.user_id = ? LIMIT 1`);
const referenced = db.prepare('SELECT 1 FROM photos WHERE filename = ? OR thumb_filename = ? LIMIT 1');
const queue = db.prepare('INSERT OR REPLACE INTO photo_cleanup(store,name,due) VALUES (?,?,?)');
const release = db.prepare('DELETE FROM photo_cleanup WHERE store = ? AND name = ?');

export async function servePhoto(req, res) {
  const name = photoName(req.params.name);
  if (!owner.get(name, name, req.user.id)) return res.status(404).json({ error: '照片不存在' });
  const { stream, size } = await storage.read(name);
  res.type(name.slice(name.lastIndexOf('.')));
  res.set('Cross-Origin-Resource-Policy', 'same-origin');
  if (Number.isFinite(size) && size > 0) res.set('Content-Length', String(size));
  if (req.method === 'HEAD') { stream.destroy(); res.end(); return; }
  await pipeline(stream, res);
}

// 与删除记录同一事务登记，网络失败时保留任务，重启后继续清理。
export function retirePhotos(rows) {
  for (const { filename, thumb_filename } of rows) {
    for (const name of [filename, thumb_filename]) if (name) queue.run(storage.id, name, Date.now());
  }
}
const inProgress = new Set();
async function remove(name) {
  if (inProgress.has(name)) return;
  inProgress.add(name);
  try {
    if (!referenced.get(name, name)) await storage.remove(name);
    release.run(storage.id, name);
  } catch {
    queue.run(storage.id, name, Date.now() + 60000);
    console.warn('[photos] 文件清理未完成，将自动重试');
  } finally { inProgress.delete(name); }
}
async function drainCleanup() {
  const rows = db.prepare('SELECT name FROM photo_cleanup WHERE store=? AND due<=? LIMIT 100').all(storage.id, Date.now());
  for (let i = 0; i < rows.length; i += 4) {
    await Promise.all(rows.slice(i, i + 4).map(({ name }) => remove(name)));
  }
  return rows.length;
}

// 删除记录和登记清理任务已在同一事务完成。单个后台消费者限制并发，失败任务由定时器重试。
let draining = false;
let requested = false;
export function scheduleCleanup() {
  requested = true;
  if (draining) return;
  draining = true;
  setImmediate(async () => {
    try {
      do {
        requested = false;
        if (await drainCleanup() === 100) requested = true;
      } while (requested);
    } catch { console.warn('[photos] 清理队列暂不可用'); }
    finally { draining = false; }
  });
}
setInterval(scheduleCleanup, 60000).unref();
scheduleCleanup();

// COS 网络操作必须在 SQLite 写事务外。中途退出时，未提交的对象会在宽限期后清理。
export async function stagePhotos(files) {
  if (!storage.put) return;
  for (let i = 0; i < files.length; i += 3) {
    const batch = await Promise.allSettled(files.slice(i, i + 3).map(async (file) => {
      queue.run(storage.id, file.filename, Date.now() + 3600000);
      try {
        await storage.put(file.filename, file.path, file.mimetype);
        file.staged = true;
      } catch (e) {
        if (e.status === 409) release.run(storage.id, file.filename);
        throw e;
      }
    }));
    const failed = batch.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
export function commitPhotos(files) {
  for (const f of files) if (f.staged) release.run(storage.id, f.filename);
}
export async function finishPhotos(files, committed) {
  for (const f of files) {
    if (!committed && f.staged) await remove(f.filename);
    if (!committed || storage.put) {
      await disk.remove(f.filename).catch(() => console.warn('[photos] 临时文件清理失败'));
    }
  }
}

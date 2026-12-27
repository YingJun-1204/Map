// 仅由桌面回环服务挂载。独立数据库可整体清理，不读写足迹、照片、账号或地点搜索。
import { DatabaseSync } from 'node:sqlite';

const LIMIT = 256 * 1024 * 1024;
const MAX_TILE = 1024 * 1024;
const MINUTE = 60_000;
const STALE_LIMIT = 30 * 24 * 60 * MINUTE;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function address(params, retry) {
  const { style, x, y, z } = params;
  if (!['vector', 'satellite'].includes(style) || ![x, y, z].every(v => /^(0|[1-9]\d{0,5})$/.test(v)) ||
      +z < 3 || +z > 18 || +x >= 2 ** z || +y >= 2 ** z || !['0', '1', '2'].includes(retry)) return null;
  const sub = (+x + +y + +retry) % 4 + 1;
  const vector = style === 'vector';
  const host = (vector ? 'webrd0' : 'webst0') + sub + '.is.autonavi.com';
  const query = vector ? 'lang=zh_cn&size=1&scale=1&style=7' : 'style=6';
  return {
    key: [style, z, x, y].join('/'),
    url: 'https://' + host + '/appmaptile?' + query + '&x=' + x + '&y=' + y + '&z=' + z,
  };
}

async function download(fetchTile, url) {
  const response = await fetchTile(url, {
    signal: AbortSignal.timeout(6500), redirect: 'error', credentials: 'omit', cache: 'no-store',
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== 200 || !['image/png', 'image/jpeg'].includes(type) ||
      Number(response.headers.get('content-length')) > MAX_TILE) {
    await response.body?.cancel();
    throw new Error('底图响应异常');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_TILE) throw new Error('底图瓦片过大');
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  const valid = type === 'image/png'
    ? data.subarray(0, 8).equals(PNG) && data.subarray(-8, -4).toString('ascii') === 'IEND'
    : data[0] === 255 && data[1] === 216 && data.at(-2) === 255 && data.at(-1) === 217;
  if (!valid) throw new Error('底图瓦片不完整');
  const policy = response.headers.get('cache-control') || '';
  const maxAge = Number(policy.match(/(?:^|,)\s*max-age\s*=\s*(\d+)/i)?.[1] ?? 3600);
  const age = Math.max(0, Number(response.headers.get('age')) || 0);
  const ttl = Math.max(0, Math.min(86400, maxAge) - age) * 1000;
  const strict = /\bmust-revalidate\b/i.test(policy);
  // 上游可能返回 Age 已经超过 max-age 的瓦片。仍可保留离线副本，但不可当作新鲜命中。
  const store = !/\b(no-store|no-cache)\b/i.test(policy) && maxAge > 0 && (!strict || ttl > 0);
  return { type, data, ttl, strict, store };
}

function openStore(file, limit) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA auto_vacuum=FULL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
    CREATE TABLE IF NOT EXISTS tiles (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL,
      expires INTEGER NOT NULL, staleUntil INTEGER NOT NULL, used INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tile_lru ON tiles(used);`);
  const read = db.prepare('SELECT * FROM tiles WHERE id=?');
  const size = db.prepare('SELECT length(data) AS bytes FROM tiles WHERE id=?');
  const touch = db.prepare('UPDATE tiles SET used=? WHERE id=?');
  const save = db.prepare('INSERT OR REPLACE INTO tiles VALUES (?,?,?,?,?,?)');
  const remove = db.prepare('DELETE FROM tiles WHERE id=?');
  const oldest = db.prepare('SELECT id, length(data) AS bytes FROM tiles ORDER BY used, rowid LIMIT 64');
  const stats = db.prepare('SELECT count(*) AS count, COALESCE(sum(length(data)),0) AS bytes FROM tiles');
  db.prepare('DELETE FROM tiles WHERE staleUntil <= ?').run(Date.now());
  let bytes = stats.get().bytes;
  return {
    get(key, now) {
      const row = read.get(key);
      if (!row || now >= row.staleUntil) return null;
      if (now - row.used > MINUTE) touch.run(now, key);
      return row;
    },
    put(key, tile, now) {
      const original = size.get(key)?.bytes || 0;
      if (!tile.store || tile.data.length > limit) {
        remove.run(key);
        bytes -= original;
        return;
      }
      const expires = now + tile.ttl;
      const staleUntil = tile.strict ? expires : expires + STALE_LIMIT;
      let total = bytes + tile.data.length - original;
      db.exec('BEGIN');
      try {
        save.run(key, tile.type, tile.data, expires, staleUntil, now);
        while (total > limit) {
          for (const row of oldest.all()) {
            remove.run(row.id);
            total -= row.bytes;
            if (total <= limit) break;
          }
        }
        db.exec('COMMIT');
        bytes = total;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    stats: () => ({ ...stats.get(), limit }),
    clear() {
      db.exec('DELETE FROM tiles');
      bytes = 0;
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    },
    close: () => db.close(),
  };
}

export function registerTileCache(app, { file, fetchTile, online, limit = LIMIT }) {
  let store;
  let generation = 0;
  const pending = new Map();
  const cooldown = new Map();
  function disable() {
    try { store?.close(); } catch { /* 继续提供在线地图 */ }
    store = null;
    console.warn('离线地图缓存不可用，已切换到在线底图');
  }
  try { store = openStore(file, limit); } catch { disable(); }

  function refresh({ key, url }) {
    if (pending.has(key)) return pending.get(key);
    const current = generation;
    const task = download(fetchTile, url).then(tile => {
      if (current === generation) {
        try { store?.put(key, tile, Date.now()); } catch { disable(); }
        if (tile.ttl > 0) cooldown.delete(key);
        else if (tile.store && cooldown.size < 1024) cooldown.set(key, Date.now() + MINUTE);
      }
      return tile;
    }).finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
    pending.set(key, task);
    return task;
  }

  app.get('/api/local/tiles/:style/:z/:x/:y', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const source = address(req.params, req.query.retry ?? '0');
    if (!source) return res.sendStatus(400);
    const now = Date.now();
    let tile;
    try { tile = store?.get(source.key, now); } catch { disable(); }
    if (tile) {
      // 过期瓦片先显示再更新，网络慢或不可用时无需等待超时。
      if (tile.expires <= now && online() && !(cooldown.get(source.key) > now)) {
        if (cooldown.size >= 1024) cooldown.delete(cooldown.keys().next().value);
        cooldown.set(source.key, now + MINUTE);
        void refresh(source).catch(() => {});
      }
    } else {
      if (!online()) return res.sendStatus(503);
      try { tile = await refresh(source); } catch { return res.sendStatus(502); }
    }
    if (!res.destroyed) res.type(tile.type).send(Buffer.from(tile.data));
  });

  function report(res) {
    res.set('Cache-Control', 'no-store');
    if (!store) return res.status(503).json({ error: '缓存不可用，请检查磁盘空间后重启' });
    res.json(store.stats());
  }
  app.get('/api/local/tile-cache', (_req, res) => report(res));
  app.delete('/api/local/tile-cache', (_req, res) => {
    generation++;
    pending.clear();
    cooldown.clear();
    store?.clear();
    report(res);
  });
  return () => store?.close();
}

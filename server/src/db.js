import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

export const db = new DatabaseSync(path.join(config.dataDir, 'travel.db'));

db.exec('PRAGMA journal_mode = WAL;');
// WAL 模式下 synchronous=NORMAL 已能保证崩溃不损坏数据库，写入更快、磁盘 I/O 更少
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA busy_timeout = 3000;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email         TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  email       TEXT NOT NULL,
  purpose     TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  user_id     INTEGER,
  expires_at  INTEGER NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  consumed_at INTEGER,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS footprints (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  address     TEXT NOT NULL DEFAULT '',
  city        TEXT NOT NULL DEFAULT '',
  province    TEXT NOT NULL DEFAULT '',
  lat         REAL NOT NULL,
  lng         REAL NOT NULL,
  category    TEXT NOT NULL DEFAULT '城市',
  visit_date  TEXT NOT NULL DEFAULT '',
  notes       TEXT NOT NULL DEFAULT '',
  in_route    INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS photos (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  footprint_id   INTEGER NOT NULL REFERENCES footprints(id) ON DELETE CASCADE,
  filename       TEXT NOT NULL,
  thumb_filename TEXT NOT NULL DEFAULT '',
  original_name  TEXT NOT NULL DEFAULT '',
  sort_order     INTEGER NOT NULL DEFAULT 0,
  size_bytes     INTEGER NOT NULL DEFAULT 0,
  thumb_size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_footprints_user ON footprints(user_id, visit_date);
CREATE INDEX IF NOT EXISTS idx_photos_footprint ON photos(footprint_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_codes(email, purpose, created_at);
`);

// 旧库迁移：令牌版本号（改密/重置后让旧登录失效）与登录邮箱
const userColumns = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!userColumns.includes('token_version')) {
  db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0');
}
if (!userColumns.includes('email')) {
  db.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''");
}
// 邮箱唯一且不区分大小写（空字符串仅用于桌面本地账号；网页版账号必须有邮箱）
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(email COLLATE NOCASE) WHERE email != ''");

// 旧库迁移：是否参与旅行连线（默认参与，用户可在连线设置里自由勾选）
const footprintColumns = db.prepare('PRAGMA table_info(footprints)').all().map((c) => c.name);
if (!footprintColumns.includes('revision')) {
  db.exec('ALTER TABLE footprints ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
}
if (!footprintColumns.includes('in_route')) {
  db.exec('ALTER TABLE footprints ADD COLUMN in_route INTEGER NOT NULL DEFAULT 1');
}
// 旧库迁移：抵达这一站的交通方式（auto 为按距离自动推荐，也可显式指定 plane/train/drive/ferry）
if (!footprintColumns.includes('route_mode')) {
  db.exec("ALTER TABLE footprints ADD COLUMN route_mode TEXT NOT NULL DEFAULT 'auto'");
}

// 旧库迁移：补上缩略图字段（空字符串表示没有缩略图，前端回退到原图）
const photoColumns = db.prepare('PRAGMA table_info(photos)').all().map((c) => c.name);
if (!photoColumns.includes('thumb_filename')) {
  db.exec("ALTER TABLE photos ADD COLUMN thumb_filename TEXT NOT NULL DEFAULT ''");
}
// 旧库迁移：补上文件体积字段，用于配额统计与容量显示
if (!photoColumns.includes('size_bytes')) {
  db.exec('ALTER TABLE photos ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0');
}
if (!photoColumns.includes('thumb_size_bytes')) {
  db.exec('ALTER TABLE photos ADD COLUMN thumb_size_bytes INTEGER NOT NULL DEFAULT 0');
}

// 一次性回填历史照片的实际文件大小（仅在字段缺失或为 0 时执行）
function backfillPhotoSizes() {
  let rows;
  try {
    rows = db.prepare(
      'SELECT id, filename, thumb_filename, size_bytes, thumb_size_bytes FROM photos WHERE size_bytes = 0 OR (thumb_filename != \'\' AND thumb_size_bytes = 0)',
    ).all();
  } catch {
    return;
  }
  if (!rows.length) return;
  const statSize = (name) => {
    if (!name) return 0;
    try { return fs.statSync(path.join(config.uploadsDir, name)).size; } catch { return 0; }
  };
  const update = db.prepare('UPDATE photos SET size_bytes = ?, thumb_size_bytes = ? WHERE id = ?');
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      update.run(
        r.size_bytes || statSize(r.filename),
        r.thumb_filename ? (r.thumb_size_bytes || statSize(r.thumb_filename)) : 0,
        r.id,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.warn('[db] 回填照片大小失败:', err?.message || err);
  }
}
backfillPhotoSizes();

export const nowIso = () => new Date().toISOString();

export function localDateString(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
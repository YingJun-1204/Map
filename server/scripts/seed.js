// 写入演示数据：账号 demo@example.com / demo1234，以及 11 条足迹（6 张示例照片）
// 可重复执行：每次都会清空并重建演示账号的足迹，不影响其他账号
import { places } from '../src/demo.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, serverRoot } from '../src/config.js';
import { db, nowIso } from '../src/db.js';
import { hashPassword } from '../src/auth.js';

const DEMO_USER = 'demo@example.com';
const DEMO_PASSWORD = 'demo1234';
const seedPhotosDir = path.join(serverRoot, 'seed', 'photos');

let user = db.prepare('SELECT * FROM users WHERE email = ?').get(DEMO_USER);
if (!user) {
  const legacy = db.prepare("SELECT * FROM users WHERE username = 'demo' AND email = ''").get();
  if (legacy) {
    db.prepare('UPDATE users SET username = ?, email = ? WHERE id = ?').run(DEMO_USER, DEMO_USER, legacy.id);
    user = { ...legacy, username: DEMO_USER, email: DEMO_USER };
    console.log(`已把旧演示账号迁移为邮箱账号：${DEMO_USER} / ${DEMO_PASSWORD}`);
  } else {
    const info = db.prepare('INSERT INTO users (username, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(DEMO_USER, DEMO_USER, await hashPassword(DEMO_PASSWORD), nowIso());
    user = { id: Number(info.lastInsertRowid) };
    console.log(`已创建演示账号：${DEMO_USER} / ${DEMO_PASSWORD}`);
  }
} else {
  console.log(`演示账号 ${DEMO_USER} 已存在，重置其足迹数据`);
}

// 清掉 demo 的旧足迹（级联删除 photos 记录），并删除旧照片文件（含缩略图）
const oldPhotos = db.prepare(
  'SELECT p.filename, p.thumb_filename FROM photos p JOIN footprints f ON f.id = p.footprint_id WHERE f.user_id = ?',
).all(user.id);
db.prepare('DELETE FROM footprints WHERE user_id = ?').run(user.id);
for (const p of oldPhotos) {
  for (const name of [p.filename, p.thumb_filename]) {
    if (!name) continue;
    try { fs.unlinkSync(path.join(config.uploadsDir, name)); } catch { /* ignore */ }
  }
}

const insertFp = db.prepare(
  `INSERT INTO footprints (user_id, title, address, city, province, lat, lng, category, visit_date, notes, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);
const insertPhoto = db.prepare('INSERT INTO photos (footprint_id, filename, thumb_filename, original_name, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)');

let photoCount = 0;
for (const p of places) {
  const ts = nowIso();
  const info = insertFp.run(user.id, p.title, p.address, p.city, p.province, p.lat, p.lng, p.category, p.visitDate, p.notes, ts, ts);
  const footprintId = Number(info.lastInsertRowid);
  if (p.photo) {
    const src = path.join(seedPhotosDir, `${p.photo}.jpg`);
    if (fs.existsSync(src)) {
      const filename = `seed-${p.photo}-${crypto.randomBytes(3).toString('hex')}.jpg`;
      fs.copyFileSync(src, path.join(config.uploadsDir, filename));
      // 预生成的 420px 缩略图（见 scripts/make-seed-thumbs.mjs），没有就留空由前端回退原图
      let thumbFilename = '';
      const thumbSrc = path.join(seedPhotosDir, 'thumbs', `${p.photo}.jpg`);
      if (fs.existsSync(thumbSrc)) {
        thumbFilename = `seed-${p.photo}-thumb-${crypto.randomBytes(3).toString('hex')}.jpg`;
        fs.copyFileSync(thumbSrc, path.join(config.uploadsDir, thumbFilename));
      }
      insertPhoto.run(footprintId, filename, thumbFilename, `${p.photo}.jpg`, 0, ts);
      photoCount += 1;
    } else {
      console.warn(`缺少示例照片：${src}`);
    }
  }
}

console.log(`已写入 ${places.length} 条演示足迹、${photoCount} 张示例照片`);
console.log(`登录演示账号：${DEMO_USER} / ${DEMO_PASSWORD}`);
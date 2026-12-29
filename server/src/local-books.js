import { retirePhotos, scheduleCleanup } from './photos.js';

// 沿用旧库的外键。每本足迹册保留原 user_id，切换时只改偏好，不移动照片或足迹。
export function openLocalBooks(db) {
  db.exec('CREATE TABLE IF NOT EXISTS local_book (slot INTEGER PRIMARY KEY CHECK(slot = 1), book_id INTEGER NOT NULL)');
  const list = db.prepare('SELECT id, username AS name FROM users ORDER BY id');
  const books = list.all();
  if (!books.length) {
    const name = '我的足迹';
    const row = db.prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, '', ?)")
      .run(name, new Date().toISOString());
    books.push({ id: Number(row.lastInsertRowid), name });
  }
  const find = (id) => books.find((book) => book.id === id);
  const saved = db.prepare('SELECT book_id FROM local_book WHERE slot = 1').get();
  let current = find(saved?.book_id);
  if (!current) {
    const last = books.length > 1 && db.prepare('SELECT user_id FROM footprints ORDER BY updated_at DESC, id DESC LIMIT 1').get();
    select(find(last?.user_id) || books[0]);
  }

  function select(book) {
    db.prepare('INSERT OR REPLACE INTO local_book (slot, book_id) VALUES (1, ?)').run(book.id);
    current = book;
  }

  function state() {
    const counts = db.prepare(`SELECT COUNT(DISTINCT f.id) AS footprints, COUNT(p.id) AS photos
      FROM footprints f LEFT JOIN photos p ON p.footprint_id=f.id WHERE f.user_id=?`).get(current.id);
    return { books, current, ...counts };
  }

  // 在同一次请求中返回切换后的册信息和足迹，避免客户端重新加载地图。
  function opened(req, next) {
    req.user = current;
    next();
  }

  function nameOf(req, res) {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || Array.from(name).length > 32 || /[\x00-\x1f]/.test(name)) {
      res.status(400).json({ error: '请输入 1–32 个字符的足迹册名称' });
      return;
    }
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(name)) {
      res.status(409).json({ error: '已有同名足迹册，请换个名称' });
      return;
    }
    return name;
  }

  return {
    state,
    create(req, res, next) {
      const name = nameOf(req, res);
      if (!name) return;
      const result = db.prepare("INSERT INTO users (username,password_hash,created_at) VALUES (?, '', ?)")
        .run(name, new Date().toISOString());
      const book = { id: Number(result.lastInsertRowid), name };
      books.push(book);
      select(book);
      res.status(201);
      opened(req, next);
    },
    rename(req, res) {
      if (Number(req.params.id) !== current.id) return res.status(409).json({ error: '足迹册已切换' });
      const name = nameOf(req, res);
      if (!name) return;
      db.prepare('UPDATE users SET username=? WHERE id=?').run(name, current.id);
      current.name = name;
      res.json(state());
    },
    remove(req, res, nextHandler) {
      if (books.length <= 1) return res.status(409).json({ error: '至少保留一本足迹册' });
      const { footprints, photos } = state();
      if (Number(req.params.id) !== current.id || req.body?.name !== current.name ||
          req.body.footprints !== footprints || req.body.photos !== photos) {
        return res.status(409).json({ error: '名称或记录数量已变化，请刷新后确认' });
      }
      const index = books.indexOf(current);
      const next = books[index + 1] || books[index - 1];
      db.exec('BEGIN IMMEDIATE');
      try {
        retirePhotos(db.prepare(`SELECT p.filename, p.thumb_filename FROM photos p
          JOIN footprints f ON f.id=p.footprint_id WHERE f.user_id=?`).all(current.id));
        db.prepare('DELETE FROM users WHERE id=?').run(current.id);
        db.prepare('UPDATE local_book SET book_id=? WHERE slot=1').run(next.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      books.splice(index, 1);
      current = next;
      scheduleCleanup();
      opened(req, nextHandler);
    },
    switchBook(req, res, next) {
      const book = find(req.body?.id);
      if (!book) return res.status(400).json({ error: '找不到本地足迹册' });
      select(book);
      opened(req, next);
    },
    requireBook(req, res, next) {
      // 切换时仍在途的写入不能落入另一本册子。
      const id = req.get('X-Manji-Book');
      if (id && Number(id) !== current.id) return res.status(409).json({ error: '足迹册已切换，请刷新后重试' });
      req.user = current;
      next();
    },
  };
}

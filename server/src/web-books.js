import { retirePhotos, scheduleCleanup } from './photos.js';

// 网页版仍以 users 为登录、配额和照片所有权边界。册号仅用于在账号内分类。
export function openWebBooks(db) {
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS web_books (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL COLLATE NOCASE,
        selected INTEGER NOT NULL DEFAULT 0,
        UNIQUE(user_id, name)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_selected_book ON web_books(user_id) WHERE selected = 1;
      INSERT INTO web_books(user_id, name, selected)
        SELECT id, '我的足迹', 1 FROM users u WHERE NOT EXISTS (SELECT 1 FROM web_books b WHERE b.user_id=u.id);
      CREATE TRIGGER IF NOT EXISTS initial_web_book AFTER INSERT ON users BEGIN
        INSERT INTO web_books(user_id, name, selected) VALUES (NEW.id, '我的足迹', 1);
      END;
    `);
    if (!db.prepare('PRAGMA table_info(footprints)').all().some(c => c.name === 'book_id')) {
      db.exec('ALTER TABLE footprints ADD COLUMN book_id INTEGER REFERENCES web_books(id) ON DELETE CASCADE');
    }
    db.exec(`
      UPDATE footprints SET book_id=(SELECT id FROM web_books WHERE user_id=footprints.user_id AND selected=1)
        WHERE book_id IS NULL;
      CREATE INDEX IF NOT EXISTS idx_book_stops ON footprints(user_id, book_id, visit_date);
      CREATE TRIGGER IF NOT EXISTS default_stop_book AFTER INSERT ON footprints WHEN NEW.book_id IS NULL BEGIN
        UPDATE footprints SET book_id=(SELECT id FROM web_books WHERE user_id=NEW.user_id AND selected=1) WHERE id=NEW.id;
      END;
    `);
  });

  const list = db.prepare('SELECT id, name, selected FROM web_books WHERE user_id=? ORDER BY id');
  const find = db.prepare('SELECT id, name FROM web_books WHERE user_id=? AND id=?');
  const counts = db.prepare(`SELECT COUNT(DISTINCT f.id) AS footprints, COUNT(p.id) AS photos
    FROM footprints f LEFT JOIN photos p ON p.footprint_id=f.id WHERE f.user_id=? AND f.book_id=?`);
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

  function state(userId, id) {
    const rows = list.all(userId);
    const current = rows.find(b => id == null ? b.selected : b.id === id);
    if (!current) fail(404, '足迹册不存在，请刷新后重试');
    return { books: rows.map(({ id, name }) => ({ id, name })), current: { id: current.id, name: current.name } };
  }

  function select(userId, id) {
    if (!find.get(userId, id)) fail(404, '足迹册不存在');
    db.prepare('UPDATE web_books SET selected=0 WHERE user_id=? AND selected=1').run(userId);
    db.prepare('UPDATE web_books SET selected=1 WHERE user_id=? AND id=?').run(userId, id);
  }

  function requireBook(req, res, next) {
    const raw = req.get('X-Manji-Book');
    const id = raw == null ? null : Number(raw);
    if (id !== null && (!Number.isSafeInteger(id) || id <= 0)) fail(400, '足迹册编号无效');
    // 显式册号属于当前页面。另一设备修改默认册后，本页仍读写原册。
    if (id !== null && req.method !== 'GET') {
      if (!find.get(req.user.id, id)) fail(404, '足迹册不存在，请刷新后重试');
      req.bookId = id;
    } else {
      req.books = state(req.user.id, id);
      if (id == null && req.method !== 'GET' && req.books.books.length > 1) {
        fail(409, '请刷新页面后选择足迹册');
      }
      req.bookId = req.books.current.id;
    }
    next();
  }

  function nameOf(req) {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || Array.from(name).length > 32 || /[\x00-\x1f]/.test(name)) fail(400, '请输入 1–32 个字符的足迹册名称');
    if (db.prepare('SELECT 1 FROM web_books WHERE user_id=? AND name=?').get(req.user.id, name)) {
      fail(409, '已有同名足迹册，请换个名称');
    }
    return name;
  }

  function edit(req, action) {
    const uid = req.user.id;
    return transaction(() => {
      let id = req.bookId;
      if (action === 'switch') {
        id = req.body?.id;
        if (!Number.isSafeInteger(id)) fail(400, '请选择足迹册');
      } else if (action === 'create') {
        const result = db.prepare('INSERT INTO web_books(user_id,name) VALUES (?,?)').run(uid, nameOf(req));
        id = Number(result.lastInsertRowid);
      } else {
        if (Number(req.params.id) !== id) fail(409, '足迹册已切换，请刷新后重试');
        if (action === 'rename') {
          db.prepare('UPDATE web_books SET name=? WHERE user_id=? AND id=?').run(nameOf(req), uid, id);
          return state(uid, id);
        }
        const { books, current } = state(uid, id);
        if (books.length < 2) fail(409, '至少保留一本足迹册');
        const { footprints, photos } = counts.get(uid, id);
        if (req.body?.name !== current.name || req.body.footprints !== footprints || req.body.photos !== photos) {
          fail(409, '名称或记录数量已变化，请刷新后确认');
        }
        // 自增 ID 可检测等量替换，版本总和可检测数量不变的原地编辑。
        const version = db.prepare("SELECT COALESCE(MAX(id),0)||':'||COALESCE(SUM(revision),0) AS token FROM footprints WHERE user_id=? AND book_id=?").get(uid,id);
        if (req.body.version !== version.token) fail(409, '册内足迹已变化，请刷新后确认');
        const index = books.findIndex(b => b.id === id);
        retirePhotos(db.prepare(`SELECT p.filename, p.thumb_filename FROM photos p
          JOIN footprints f ON f.id=p.footprint_id WHERE f.user_id=? AND f.book_id=?`).all(uid, id));
        db.prepare('DELETE FROM web_books WHERE user_id=? AND id=?').run(uid, id);
        id = (books[index + 1] || books[index - 1]).id;
      }
      select(uid, id);
      return state(uid, id);
    });
  }

  return {
    requireBook,
    ensureExists(uid, id) {
      if (!find.get(uid, id)) fail(409, '上传期间足迹册已删除，请刷新后重试');
    },
    change(action) {
      return (req, res, next) => {
        if (!req.is('application/json')) fail(400, '请求格式不正确');
        req.books = edit(req, action);
        req.bookId = req.books.current.id;
        if (action === 'rename') return res.json({ bookState: req.books });
        if (action === 'create') res.status(201);
        if (action === 'remove') scheduleCleanup();
        next();
      };
    },
  };
}

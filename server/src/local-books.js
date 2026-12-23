// 沿用旧库的外键。每本足迹册保留原 user_id，切换时只改偏好，不移动照片或足迹。
export function openLocalBooks(db) {
  db.exec('CREATE TABLE IF NOT EXISTS local_book (slot INTEGER PRIMARY KEY CHECK(slot = 1), book_id INTEGER NOT NULL)');
  const books = db.prepare('SELECT id, username AS name FROM users ORDER BY id').all();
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

  return {
    state: () => ({ books, current }),
    switchBook(req, res) {
      const book = find(req.body?.id);
      if (!book) return res.status(400).json({ error: '找不到本地足迹册' });
      select(book);
      res.json({ ok: true });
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

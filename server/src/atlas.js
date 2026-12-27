// 通过 requireBook 完成登录、用户归属和本地当前册校验。删除册子时级联清理。
const provinces = new Set('11 12 13 14 15 21 22 23 31 32 33 34 35 36 37 41 42 43 44 45 46 50 51 52 53 54 61 62 63 64 65 71 81 82'
  .split(' ').map(code => code + '0000'));

export function registerAtlas(app, db, local, requireBook) {
  const parent = local ? 'users' : 'web_books';
  db.exec(`CREATE TABLE IF NOT EXISTS book_atlases (
    book_id INTEGER PRIMARY KEY REFERENCES ${parent}(id) ON DELETE CASCADE,
    marks TEXT NOT NULL, revision INTEGER NOT NULL
  )`);
  const read = db.prepare('SELECT marks, revision FROM book_atlases WHERE book_id=?');
  const create = db.prepare('INSERT OR IGNORE INTO book_atlases(book_id,marks,revision) VALUES (?,?,1)');
  const update = db.prepare('UPDATE book_atlases SET marks=?, revision=revision+1 WHERE book_id=? AND revision=?');

  function scoped(req, res, next) {
    res.set('Cache-Control', 'private, no-store');
    const id = local ? req.user.id : req.bookId;
    if (!id || req.get('X-Manji-Book') !== String(id)) {
      return res.status(409).json({ error: '请重新打开当前足迹册' });
    }
    res.locals.atlasBook = id;
    next();
  }
  app.get('/api/atlas', requireBook, scoped, (req, res) => {
    const row = read.get(res.locals.atlasBook);
    // null 表示尚未手动编辑，空对象表示用户明确清空了图志。
    res.json(row ? { marks: JSON.parse(row.marks), revision: row.revision } : { marks: null, revision: 0 });
  });
  app.put('/api/atlas', requireBook, scoped, (req, res) => {
    const { marks, revision } = req.body || {};
    if (!Number.isSafeInteger(revision) || revision < 0 || !marks || typeof marks !== 'object' ||
        Array.isArray(marks) || Object.entries(marks).some(([id, level]) =>
          !provinces.has(id) || !Number.isInteger(level) || level < 1 || level > 5)) {
      return res.status(400).json({ error: '图志标记或版本号无效' });
    }
    const id = res.locals.atlasBook;
    const json = JSON.stringify(marks);
    const result = revision ? update.run(json, id, revision) : create.run(id, json);
    if (!result.changes) return res.status(409).json({ error: '此册图志已在其他页面更新，请重新载入' });
    res.json({ revision: revision + 1 });
  });
}

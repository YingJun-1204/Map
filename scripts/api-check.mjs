// 后端接口回归测试：覆盖邮箱注册/验证码、登录、上传/缩略图、编辑/删除、校验与清理、缓存、限流、静态缓存头
// 运行前：服务需运行在 APP_URL（默认 http://127.0.0.1:3001），且该服务设置 EMAIL_TEST_SINK=<文件>，本脚本也设置同一个 EMAIL_TEST_SINK
// 测试会使用随机邮箱的新账号，测试结束删除测试足迹；建议用临时 DATA_DIR / UPLOADS_DIR 启动测试服务
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.APP_URL || 'http://127.0.0.1:3001';
const uploadsDir = process.env.UPLOADS_DIR || path.join(root, 'server', 'uploads');
const sinkFile = process.env.EMAIL_TEST_SINK || '';
fs.mkdirSync(uploadsDir, { recursive: true });

if (!sinkFile) {
  console.error('缺少环境变量 EMAIL_TEST_SINK：请用 EMAIL_TEST_SINK=<临时文件> 同时启动测试服务并运行本脚本');
  process.exit(1);
}

const photo = fs.readFileSync(path.join(root, 'server', 'seed', 'photos', 'xihu.jpg'));
const thumb = fs.readFileSync(path.join(root, 'server', 'seed', 'photos', 'thumbs', 'xihu.jpg'));

let failed = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`✓ ${name}`);
  else { failed += 1; console.log(`✗ ${name} ${extra}`); }
}
const cosMode = process.env.PHOTO_STORAGE === 'cos';
if (cosMode && !process.env.COS_PREFIX?.startsWith('manji-test/')) throw new Error('仅允许独立的 COS 测试前缀');
const store = cosMode ? (await import('../server/src/storage.js')).createStorage('cos') : null;
async function removed(urls) {
  for (const url of urls) {
    const name = path.basename(url);
    if (!store) {
      if (fs.existsSync(path.join(uploadsDir, name))) return false;
    } else {
      try { (await store.read(name)).stream.destroy(); return false; }
      catch (e) { if (e.status !== 404) throw e; }
    }
  }
  return true;
}
const uploadCount = () => fs.readdirSync(uploadsDir).length;

/** 从测试发信落盘文件中读取某个邮箱最近一条指定用途验证码 */
function readCode(email, purpose) {
  let text = '';
  try { text = fs.readFileSync(sinkFile, 'utf8'); } catch { return ''; }
  const lines = text.split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const row = JSON.parse(lines[i]);
      if (row.email === email && row.purpose === purpose) return row.code || '';
    } catch { /* ignore malformed line */ }
  }
  return '';
}
const wrong6 = (good) => (good === '000000' ? '111111' : '000000');

let cookie = '';
async function call(p, { method = 'GET', json, body, book, summary = false, raw = false } = {}) {
  const headers = {};
  if (summary) headers['X-Manji-View'] = 'summary';
  if (book) headers['X-Manji-Book'] = String(book);
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(json); }
  if (body) payload = body;
  const started = Date.now();
  const res = await fetch(BASE + p, { method, headers, body: payload });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const ms = Date.now() - started;
  if (raw) return { res, ms };
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, res, ms };
}

function fpForm(fields, { photos = [], thumbs = [], removeIds } = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  photos.forEach((p, i) => fd.append('photos', new File([p], `photo-${i}.jpg`, { type: 'image/jpeg' })));
  thumbs.forEach((t, i) => fd.append('thumbs', new File([t], `thumb-${i}.jpg`, { type: 'image/jpeg' })));
  if (removeIds) fd.append('removePhotoIds', JSON.stringify(removeIds));
  return fd;
}
const baseFields = { title: '接口测试足迹', visitDate: '2026-05-01', lat: 30.2589, lng: 120.1497, category: '自然', address: '测试地址', city: '杭州市', province: '浙江省', notes: '自动化测试数据' };

const atlas = book => call('/api/atlas', { book });
const mark = (book, marks, revision = 0) => call('/api/atlas', { book, method: 'PUT', json: { marks, revision } });
check('图志需要登录', (await atlas(1)).status === 401 && (await mark(1, {})).status === 401);

// 1. 基础与静态缓存头
const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
check('健康检查', health.ok === true);
{
  const html = await fetch(`${BASE}/`);
  const csp = html.headers.get('content-security-policy') || '';
  check('index.html 带 CSP 且 no-cache', csp.includes("default-src 'self'") && (html.headers.get('cache-control') || '').includes('no-cache'));
  check('安全响应头 nosniff', html.headers.get('x-content-type-options') === 'nosniff');
  const text = await html.text();
  const asset = /\/assets\/(index-[^"']+\.js)/.exec(text)?.[1];
  const js = await fetch(`${BASE}/assets/${asset}`, { headers: { 'Accept-Encoding': 'gzip' } });
  check('静态 JS 长缓存 immutable', (js.headers.get('cache-control') || '').includes('immutable'));
  check('静态 JS 走 gzip 压缩', (js.headers.get('content-encoding') === 'gzip'));
  const br = await fetch(BASE+'/assets/'+asset, {headers:{'Accept-Encoding':'br'}});
  check('Brotli 预压缩脚本与 gzip 解压后完全相同', br.headers.get('content-encoding')==='br' &&
    br.headers.get('vary')?.includes('Accept-Encoding') && (await br.text())===(await js.text()));
  const ctype = js.headers.get('content-type') || '';
  check('JS 内容类型正确', ctype.includes('javascript'));
}
check('旧图片地址也要求登录', (await call('/uploads/not-exist.jpg')).status === 401);
{
  const cfg = await call('/api/config');
  check('config 暴露邮箱功能开关', cfg.status === 200 && cfg.data.emailEnabled === true);
  check('网页版开启免注册体验', cfg.data.demoEnabled === true);
}

// 体验登录不应取得任何持久化权限，也不依赖开发种子账号。
{
  const demoLogin = (password) => call('/api/auth/login', { method: 'POST', json: { username: 'demo', password } });
  check('体验密码错误被拒绝', (await demoLogin('wrong')).status === 401);
  const demo = await demoLogin('demo');
  check('体验登录只返回示例，不写入 Cookie', demo.status === 200 && demo.data.user?.demo && !demo.res.headers.has('set-cookie'));
  const items = demo.data.footprints || [];
  const photos = items.flatMap((fp) => fp.photos);
  check('体验地图包含 11 条足迹和 6 张照片', items.length === 11 && photos.length === 6);
  const images = await Promise.all(photos.flatMap((p) => [p.url, p.thumbUrl]).map((url) => fetch(BASE + url, { method: 'HEAD' })));
  check('体验照片及缩略图可访问', images.length === 12 && images.every((r) => r.ok && r.headers.get('content-type') === 'image/jpeg'));
  check('体验登录未创建正式会话', (await call('/api/auth/me')).data.user === null);
  check('体验账号不能访问账号安全设置', (await call('/api/account/security')).status === 401);
  check('体验账号不能写入真实足迹', (await call('/api/footprints', { method: 'POST', json: baseFields })).status === 401);
}

// 2. 邮箱验证码注册
const stamp = Date.now().toString(36).slice(-7);
const emailA = `chk${stamp}a@example.com`;
const emailB = `chk${stamp}b@example.com`;
const emailC = `chk${stamp}c@example.com`;
const PWD1 = 'secret123';

const longest = 'x'.repeat(64) + '@example.com';
const tooLong = 'x' + longest;
const sendRegister = (email) => call('/api/auth/register-code', { method: 'POST', json: { email } });
check('网页版没有切换本地足迹册接口', (await call('/api/local/book', { method: 'POST', json: { id: 1 } })).status === 404);
check('邮箱前缀允许 64 位，后缀单独计算', (await sendRegister(longest)).status === 200);
check('新邮箱前缀 65 位被拒绝', (await sendRegister(tooLong)).status === 400);
check('旧邮箱找回入口不限制前缀', (await call('/api/auth/reset-code', { method: 'POST', json: { email: tooLong } })).status === 200);

const regCode1 = await call('/api/auth/register-code', { method: 'POST', json: { email: emailA.toUpperCase() } });
const codeA = readCode(emailA, 'register');
check('发送注册验证码（邮箱归一化为小写）', regCode1.status === 200 && regCode1.data.ok === true && /^\d{6}$/.test(codeA), JSON.stringify(regCode1.data));
check('返回冷却与有效期提示', regCode1.data.cooldown === 60 && regCode1.data.expiresIn === 600);

const regCodeFast = await call('/api/auth/register-code', { method: 'POST', json: { email: emailA } });
check('同一邮箱 60 秒内重复发码返回 429 且带 Retry-After', regCodeFast.status === 429 && Number(regCodeFast.res.headers.get('retry-after')) > 0, JSON.stringify(regCodeFast.data));

const regNoEmail = await call('/api/auth/register', { method: 'POST', json: { username: `legacy${stamp}`, password: PWD1 } });
check('网页版注册必须使用邮箱（旧用户名参数被拒绝）', regNoEmail.status === 400, JSON.stringify(regNoEmail.data));

const legacyLogin = await call('/api/auth/login', { method: 'POST', json: { username: `legacy${stamp}`, password: PWD1 } });
check('网页版登录只接受邮箱（用户名登录被拒绝）', legacyLogin.status === 401 && /邮箱/.test(legacyLogin.data.error || ''), JSON.stringify(legacyLogin.data));

check('非法 JSON 返回友好 400', await (async () => {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  const d = await r.json().catch(() => ({}));
  return r.status === 400 && d.error === '请求数据格式不正确';
})());

const regBadCode = await call('/api/auth/register', { method: 'POST', json: { email: emailA, code: wrong6(codeA), password: PWD1 } });
check('注册：错误验证码被拒绝', regBadCode.status === 400, JSON.stringify(regBadCode.data));

const regA = await call('/api/auth/register', { method: 'POST', json: { email: emailA, code: codeA, password: PWD1 } });
check('注册新用户成功（邮箱即账号）', regA.status === 201 && regA.data.user?.username === emailA && regA.data.user?.email === emailA, JSON.stringify(regA.data));
check('注册响应不再返回恢复码', !('recoveryCode' in regA.data));
const userAId = regA.data.user?.id;
const userACookie1 = cookie;

const regDupCode = await call('/api/auth/register-code', { method: 'POST', json: { email: emailA } });
check('已注册邮箱再次获取注册验证码返回 409', regDupCode.status === 409, JSON.stringify(regDupCode.data));
const regDup = await call('/api/auth/register', { method: 'POST', json: { email: emailA, code: codeA, password: PWD1 } });
check('重复邮箱注册返回 409', regDup.status === 409, JSON.stringify(regDup.data));

// 第二个用户（用于越权测试 + 绑定邮箱冲突）
const regCodeB = await call('/api/auth/register-code', { method: 'POST', json: { email: emailB } });
const codeB = readCode(emailB, 'register');
const regB = await call('/api/auth/register', { method: 'POST', json: { email: emailB, code: codeB, password: PWD1 } });
check('注册第二个用户', regCodeB.status === 200 && regB.status === 201 && regB.data.user?.email === emailB, JSON.stringify(regB.data));
const userBCookie = cookie;
cookie = userACookie1;

check('未登录访问返回 401', await (async () => { const c = cookie; cookie = ''; const r = await call('/api/footprints'); cookie = c; return r.status === 401; })());
check('网页版不提供本机重置接口', (await call('/api/auth/local-reset-password', { method: 'POST', json: { username: emailA, newPassword: 'x123456' } })).status === 404);
check('恢复码接口已移除', (await call('/api/account/recovery-code', { method: 'POST', json: {} })).status === 404);

// 增加合法 JPEG 注释段，让测试样本跨过 SDK 的 1 MiB 分块阈值，不改变图像像素。
function largeJpeg(source) {
  const comment = Buffer.alloc(65536, 0x20);
  comment.set([0xff, 0xfe, 0xff, 0xfe]); // COM，长度字段含自身的两个字节
  const count = Math.ceil((9.5 * 1024 * 1024 - source.length) / comment.length);
  return Buffer.concat([source.subarray(0, 2), ...Array(count).fill(comment), source.subarray(2)]);
}

// 3. 创建带原图 + 缩略图的足迹
const firstPhoto = cosMode ? largeJpeg(photo) : photo;
const before = uploadCount();
const created = await call('/api/footprints', { method: 'POST', body: fpForm({ ...baseFields }, { photos: [firstPhoto], thumbs: [thumb] }) });
const fp = created.data.footprint;
check('创建足迹（1 原图 + 1 缩略图）', created.status === 201 && fp?.photos?.length === 1);
if (cosMode) check(`COS 大图上传（${firstPhoto.length} 字节）及配额计数`, created.status === 201 &&
  created.data.storage?.usedBytes === firstPhoto.length + thumb.length);
check('返回独立 thumbUrl', fp?.photos?.[0]?.thumbUrl && fp.photos[0].thumbUrl !== fp.photos[0].url);
const originals = [fp.photos[0].url, fp.photos[0].thumbUrl];
for (const [i, url] of originals.entries()) {
  const expected = i ? thumb : firstPhoto;
  const res = await fetch(BASE + url, { headers: { Cookie: userACookie1 } });
  check('本人可读取原始字节且禁止共享缓存', res.status === 200 && res.headers.get('content-type') === 'image/jpeg' &&
    res.headers.get('cache-control').includes('no-store') && Buffer.from(await res.arrayBuffer()).equals(expected));
  if (store) await store.assertPrivate(path.basename(url));
  for (const route of [url, '/uploads/' + path.basename(url)]) {
    check('匿名读图被拒绝', (await fetch(BASE + route)).status === 401);
    check('其他账号无法读取', (await fetch(BASE + route, { headers: { Cookie: userBCookie } })).status === 404);
  }
}
check('上传目录与存储模式一致', uploadCount() === before + (cosMode ? 0 : 2));
check('新建足迹默认加入旅行连线', fp?.inRoute === true);

// 4. 非法日期被拒绝且已上传文件被清理
const c1 = uploadCount();
const badDate = await call('/api/footprints', { method: 'POST', body: fpForm({ ...baseFields, visitDate: '2026-02-31' }, { photos: [photo], thumbs: [thumb] }) });
check('不存在的日期 2026-02-31 返回 400', badDate.status === 400);
await new Promise((r) => setTimeout(r, 200));
check('校验失败后上传文件已清理', uploadCount() === c1);

// 5. 编辑：超过 10 张应被拒绝并清理新上传文件
const c2 = uploadCount();
const tenPhotos = Array.from({ length: 10 }, () => photo);
const tenThumbs = Array.from({ length: 10 }, () => thumb);
const over = await call(`/api/footprints/${fp.id}`, { method: 'PUT', body: fpForm({ ...baseFields, revision: fp.revision, title: '改名' }, { photos: tenPhotos, thumbs: tenThumbs }) });
check('编辑后总数超 10 张返回 400', over.status === 400, JSON.stringify(over.data));
await new Promise((r) => setTimeout(r, 200));
check('超限后新上传文件已清理', uploadCount() === c2);
check('超限失败未改动原足迹', (await call('/api/footprints')).data.footprints?.[0]?.title === '接口测试足迹');

// 6. 编辑：移除旧照片、新增 2 张（带缩略图）
const upd = await call(`/api/footprints/${fp.id}`, { method: 'PUT', body: fpForm({ ...baseFields, revision: fp.revision, title: '改名后的足迹', category: '人文' }, { photos: [photo, photo], thumbs: [thumb, thumb], removeIds: [fp.photos[0].id] }) });
check('编辑：删旧图加新图', upd.status === 200 && upd.data.footprint?.photos?.length === 2 && upd.data.footprint.title === '改名后的足迹');
await new Promise((r) => setTimeout(r, 200));
check('旧照片与旧缩略图文件已删除', await removed(originals));
check('新照片都有缩略图', upd.data.footprint.photos.every((p) => p.thumbUrl !== p.url));

// 6.5 连线选择：单条移出/加入、编辑保留选择、批量保存、参数校验
const stale = await call('/api/footprints/' + fp.id, { method: 'PUT', body: fpForm({ ...baseFields, revision: fp.revision }) });
check('拒绝旧编辑页覆盖更新', stale.status === 409 && upd.data.footprint.revision === fp.revision + 1);
const fp2Res = await call('/api/footprints', { method: 'POST', body: fpForm({ ...baseFields, title: '连线测试第二站', visitDate: '2026-05-03' }) });
const fp2 = fp2Res.data.footprint;
check('创建第二站默认加入连线', fp2Res.status === 201 && fp2?.inRoute === true);
const routeOff = await call(`/api/footprints/${fp2.id}/route`, { method: 'PATCH', json: { inRoute: false, revision: fp2.revision } });
check('单条足迹移出连线', routeOff.status === 200 && routeOff.data.footprint?.inRoute === false, JSON.stringify(routeOff.data));
const badRoute = await call(`/api/footprints/${fp2.id}/route`, { method: 'PATCH', json: { inRoute: 'maybe' } });
check('连线开关非法参数返回 400', badRoute.status === 400);
const keepRoute = await call(`/api/footprints/${fp2.id}`, { method: 'PUT', body: fpForm({ ...baseFields, revision: routeOff.data.footprint.revision, title: '连线测试第二站', visitDate: '2026-05-03' }) });
check('编辑未传连线字段时保留原选择', keepRoute.status === 200 && keepRoute.data.footprint?.inRoute === false);
const legChange = (item, inRoute, routeMode = 'auto') => ({ id: item.id, revision: item.revision, inRoute, routeMode });
const save = (changes, book) => call('/api/route', { method: 'PUT', book, json: { changes } });
const first = upd.data.footprint, second = keepRoute.data.footprint;
check('旧连线页面须刷新', (await call('/api/route', { method:'PUT', json:{footprintIds:[first.id]} })).status === 409);
check('版本冲突时整批回滚', (await save([legChange(first, false), legChange(fp2,true)])).status === 409);
const saveOne = await save([legChange(first,false), legChange(second,true)]);
const listAfterRoute = (await call('/api/footprints')).data.footprints;
check('列表按日期倒序，照片顺序与编辑响应一致', listAfterRoute[0]?.id === fp2.id
  && JSON.stringify(listAfterRoute[1]?.photos) === JSON.stringify(first.photos));
check('批量保存连线：只保留指定足迹', saveOne.status === 200 && saveOne.data.changed === 2 &&
  listAfterRoute[0].inRoute && !listAfterRoute[1].inRoute);
const restore = legChange(listAfterRoute[1], true);
check('重复 ID 拒绝写入', (await save([restore,restore])).status === 400);
check('批量保存连线：恢复两站', (await save([restore])).status === 200);
const saveModes = await save([legChange(listAfterRoute[0],true,'ferry')]);
const afterModes = (await call('/api/footprints')).data.footprints;
check('仅修改指定站点交通方式，未提交的站点仍参与', saveModes.status === 200
  && afterModes[0].routeMode === 'ferry' && afterModes[1].routeMode === 'auto' && afterModes.every(f=>f.inRoute));
check('连线交通方式非法值返回 400', (await save([legChange(afterModes[1],true,'rocket')])).status === 400);
check('不存在的足迹无法更改交通方式', (await save([legChange({id:9999999,revision:1},true,'train')])).status === 409);
check('禁止旧单站请求覆盖新交通方式', (await call('/api/footprints/'+fp2.id+'/route',
  {method:'PATCH',json:{inRoute:false,revision:fp2.revision}})).status === 409);

// 同一账号的册子按请求头隔离，配额仍按整个账号计量。
const bookA = (await call('/api/footprints')).data.bookState.current;
check('图志首次打开没有预置标记', (await atlas(bookA.id)).data.marks === null);
check('图志不接受缺失册号、错误省份或等级', (await mark(undefined, {})).status === 409 &&
  (await mark(bookA.id, { 999999: 3 })).status === 400 && (await mark(bookA.id, { 110000: 6 })).status === 400);
check('图志保存并拒绝过期写入', (await mark(bookA.id, { 110000: 4 })).data.revision === 1 &&
  (await mark(bookA.id, {})).status === 409);
const createBook = name => call('/api/books', { method: 'POST', json: { name }, book: bookA.id });
check('默认足迹册与最后一本删除保护', bookA.name === '我的足迹' &&
  (await call('/api/books/' + bookA.id, { method: 'DELETE', json: { name: bookA.name, footprints: 2, photos: 2 }, book: bookA.id })).status === 409);
check('拒绝空白或超长册名', (await createBook('  ')).status === 400 && (await createBook('旅'.repeat(33))).status === 400);
const previousUser = (await call('/api/auth/me')).data.user;
check('旧会话重试退出不能清除新登录', (await call('/api/auth/logout',{method:'POST',json:{sessionId:'previous'}})).data.replaced &&
  previousUser.sessionId && (await call('/api/auth/me')).data.user?.sessionId === previousUser.sessionId);
const previousStops = (await call('/api/footprints', { book: bookA.id })).data.footprints;
const renameExisting = await call('/api/books/' + bookA.id, { method: 'PATCH', book: bookA.id, json: { name: '我走过的路' } });
const renamedList = (await call('/api/footprints', { book: bookA.id })).data;
check('重命名有内容的册后，足迹、照片和连线完整保留', renameExisting.status === 200 &&
  renamedList.bookState.current.name === '我走过的路' && JSON.stringify(previousStops) === JSON.stringify(renamedList.footprints));
const nextBook = await createBook('旅行');
const bookB = nextBook.data.bookState.current;
check('新册空白且成为默认册', nextBook.status === 201 && nextBook.data.footprints.length === 0 &&
  (await call('/api/footprints')).data.bookState.current.id === bookB.id);
check('拒绝同账号重名', (await createBook(' 旅行 ')).status === 409);
check('改名后保留图志，新册独立', (await atlas(bookA.id)).data.marks?.['110000'] === 4 &&
  (await atlas(bookB.id)).data.marks === null && (await mark(bookB.id, { 310000: 1 })).status === 200);
check('图志手动清空后不自动点亮', (await mark(bookB.id, {}, 1)).data.revision === 2 &&
  JSON.stringify((await atlas(bookB.id)).data.marks) === '{}');
const change = await call('/api/books/' + bookB.id, { method: 'PATCH', book: bookB.id, json: { name: '短途' } });
check('重命名仅影响所选册', change.data.bookState.current.name === '短途' && change.data.bookState.books[0].name === '我走过的路');
check('其他标签页仍读取原册', (await call('/api/footprints', { book: bookA.id })).data.footprints.length === 2);
check('多册时旧客户端不能误写', (await call('/api/route', { method: 'PUT', json: { footprintIds: [] } })).status === 409);
check('禁止跨册编辑和删除', (await call('/api/footprints/' + fp.id, { method: 'PUT', book: bookB.id, body: fpForm(baseFields) })).status === 404 &&
  (await call('/api/footprints/' + fp.id, { method: 'DELETE', book: bookB.id })).status === 404);
check('禁止跨册改连线', (await call('/api/footprints/' + fp.id + '/route', { method: 'PATCH', book: bookB.id, json: { inRoute: false } })).status === 404 &&
  (await save([legChange(afterModes[1],false)],bookB.id)).status === 409);
const isolated = await call('/api/footprints', { method: 'POST', book: bookB.id, body: fpForm(baseFields, { photos: [photo], thumbs: [thumb] }) });
const image = isolated.data.footprint.photos[0];
check('新册写入照片，配额合计三张', isolated.status === 201 && isolated.data.storage.photoCount === 3);
check('新册单独清空连线', (await save([legChange(isolated.data.footprint,false)],bookB.id)).status === 200);
check('清空当前册连线未改动原册', (await call('/api/footprints', { book: bookA.id })).data.footprints.every(f => f.inRoute));
const switchTo = (book, id) => call('/api/book', { method: 'POST', book, json: { id } });
check('切回旧册，另一标签仍能访问新册', (await switchTo(bookB.id, bookA.id)).data.footprints.length === 2 &&
  (await call('/api/footprints', { book: bookB.id })).data.footprints[0].id === isolated.data.footprint.id);
const removeBook = (props={}) => call('/api/books/' + bookB.id, { method: 'DELETE', book: bookB.id,
  json: { name: '短途', footprints: 1, photos: 1, version: isolated.data.footprint.id+':2', ...props } });
check('删除时复核册名、足迹和照片数量', (await removeBook({ name: '旅行' })).status === 409 &&
  (await removeBook({ footprints: 0 })).status === 409 && (await removeBook({ photos: 0 })).status === 409);
cookie = userBCookie;
const other = (await call('/api/footprints')).data.bookState.current;
check('不能读写其他账号图志', (await atlas(bookA.id)).status === 404 &&
  (await mark(bookA.id, {}, 1)).status === 404);
check('不同账号各自拥有默认册，不能读取他人的册', other.id !== bookA.id && other.name === bookA.name &&
  (await call('/api/footprints', { book: bookA.id })).status === 404);
check('不同账号不能切换、修改、删除他人的册', (await switchTo(other.id, bookB.id)).status === 404 &&
  (await call('/api/books/' + bookB.id, { method: 'PATCH', book: bookB.id, json: { name: '越权' } })).status === 404 &&
  (await removeBook()).status === 404);
cookie = userACookie1;
const deletedBook = await removeBook();
check('删除后仅保留原册并释放容量', deletedBook.data.bookState.books.length === 1 &&
  deletedBook.data.footprints.length === 2 && (await call('/api/account/storage')).data.photoCount === 2);
check('已删除册不可读写图志', (await atlas(bookB.id)).status === 404 &&
  (await mark(bookB.id, {})).status === 404);
check('过期页面不可写入已删除册', (await call('/api/footprints', { method: 'POST', book: bookB.id, body: fpForm(baseFields) })).status === 404);
check('管理足迹册不改变用户 ID、邮箱或账号信息', JSON.stringify(previousUser) === JSON.stringify((await call('/api/auth/me')).data.user));
const removedBookUrls = [image.url, image.thumbUrl];
for (let i = 0; i < 25 && !(await removed(removedBookUrls)); i++) await new Promise(r => setTimeout(r, 200));
check('整册删除只清理对应原图与缩略图', await removed(removedBookUrls) &&
  (await fetch(BASE + image.url, { headers: { Cookie: cookie } })).status === 404 &&
  (await fetch(BASE + upd.data.footprint.photos[0].url, { headers: { Cookie: cookie } })).status === 200);

// 7. 越权：另一个用户不能改/删/改连线
cookie = userBCookie;
check('他人无法删除该足迹', (await call(`/api/footprints/${fp.id}`, { method: 'DELETE' })).status === 404);
check('他人无法修改该足迹连线状态', (await call(`/api/footprints/${fp.id}/route`, { method: 'PATCH', json: { inRoute: false } })).status === 404);
check('他人无法把该足迹加入自己的连线', (await save([legChange(afterModes[1],true)])).status === 409);
cookie = userACookie1;
const beforeDelete = (await call('/api/footprints')).data.footprints;
const deleteArgs = id => ({method:'DELETE',json:{revision:beforeDelete.find(f=>f.id===id).revision}});
check('拒绝旧页面删除', (await call('/api/footprints/'+fp.id,{method:'DELETE',json:{revision:fp.revision}})).status===409);
check('删除连线测试第二站', (await call(`/api/footprints/${fp2.id}`, deleteArgs(fp2.id))).status === 200);

// 8. 删除：记录与文件一起清掉
const filesBeforeDelete = uploadCount();
const del = await call(`/api/footprints/${fp.id}`, deleteArgs(fp.id));
await new Promise((r) => setTimeout(r, 200));
check('删除足迹', del.status === 200);
check('删除后照片与缩略图文件全部清理', uploadCount() === filesBeforeDelete - (cosMode ? 0 : 4) && await removed(upd.data.footprint.photos.flatMap(p => [p.url, p.thumbUrl])));

// 数字坐标与相册面板一致。记录顺序、图片边界与长文必须在摘要切换到详情时保持不变。
{
  const fields = {...baseFields,notes:'旅行故事'.repeat(50)};
  const rows = [{fields,count:2},{fields:{...fields,title:'第二站'},count:1}];
  const batch = entries => call('/api/footprints', {method:'POST',body:fpForm(
    {batch:JSON.stringify(entries)}, {photos:[photo,photo,photo],thumbs:[thumb,thumb,thumb]})});
  const invalid = await batch([rows[0],{fields:{...fields,lat:123},count:1}]);
  check('批次第二站无效时不会写入第一站', invalid.status===400 && !(await call('/api/footprints')).data.footprints.length);
  const saved = (await batch(rows)).data.footprints;
  check('相册批量写入，照片分配正确', saved?.length===2 && saved[0].photos.length===2 && saved[1].photos.length===1);
  const brief = (await call('/api/footprints',{summary:true})).data.footprints.find(f=>f.id===saved[0].id);
  check('列表只读取首张照片与笔记摘要', brief.partial && brief.photoCount===2 && brief.photos.length===1 && brief.notes.length===48);
  const full = (await call('/api/footprints/'+brief.id)).data.footprint;
  check('详情返回完整笔记和全部照片', full.notes===fields.notes && full.photos.length===2);
  for (const f of saved) await call('/api/footprints/'+f.id,{method:'DELETE',json:{revision:f.revision}});
}

// 8.5 账号安全：登录邮箱 / 修改密码 / 邮箱找回密码 / 旧会话失效
const security0 = await call('/api/account/security');
check('账号安全：显示当前登录邮箱', security0.status === 200 && security0.data.email === emailA && security0.data.hasEmail === true && security0.data.emailEnabled === true, JSON.stringify(security0.data));

const thisDeviceCookie = cookie; // 用户 A 的当前会话
const loginOther = await call('/api/auth/login', { method: 'POST', json: { username: emailA, password: PWD1 } });
const otherDeviceCookie = cookie; // 模拟另一台设备上的旧会话
check('另一设备用邮箱登录成功', loginOther.status === 200 && loginOther.data.user?.email === emailA);
cookie = thisDeviceCookie;

const chgBad = await call('/api/account/password', { method: 'POST', json: { currentPassword: 'wrongpass', newPassword: 'newpass456' } });
check('修改密码：当前密码错误被拒绝', chgBad.status === 400 && /当前密码/.test(chgBad.data.error || ''), JSON.stringify(chgBad.data));
const chgSame = await call('/api/account/password', { method: 'POST', json: { currentPassword: PWD1, newPassword: PWD1 } });
check('修改密码：新密码不能与当前密码相同', chgSame.status === 400, JSON.stringify(chgSame.data));
const chgWeak = await call('/api/account/password', { method: 'POST', json: { currentPassword: PWD1, newPassword: '123' } });
check('修改密码：新密码过短被拒绝', chgWeak.status === 400, JSON.stringify(chgWeak.data));
const chgOk = await call('/api/account/password', { method: 'POST', json: { currentPassword: PWD1, newPassword: 'newpass456' } });
check('修改密码成功', chgOk.status === 200 && chgOk.data.user?.username === emailA && chgOk.data.user?.email === emailA, JSON.stringify(chgOk.data));
const thisDeviceCookieNew = cookie; // 改密后当前设备拿到新 Cookie
cookie = otherDeviceCookie;
check('修改密码后其他设备旧登录失效', (await call('/api/auth/me')).data.user === null && (await call('/api/footprints')).status === 401);
cookie = thisDeviceCookieNew;
check('修改密码后当前设备保持登录', (await call('/api/footprints')).status === 200);
check('修改密码后原密码不能登录', (await call('/api/auth/login', { method: 'POST', json: { username: emailA, password: PWD1 } })).status === 401);

// 邮箱找回密码（测试服务设置了较短的 EMAIL_TEST_COOLDOWN_MS，稍等后即可再次给同一邮箱发码）
await new Promise((r) => setTimeout(r, 1500));
const resetCodeReq = await call('/api/auth/reset-code', { method: 'POST', json: { email: emailA } });
const resetCode1 = readCode(emailA, 'reset');
check('发送找回密码验证码', resetCodeReq.status === 200 && /^\d{6}$/.test(resetCode1), JSON.stringify(resetCodeReq.data));
const resetCodeUnknown = await call('/api/auth/reset-code', { method: 'POST', json: { email: `nobody${stamp}@example.com` } });
check('未注册邮箱请求验证码也返回统一成功（不暴露账号是否存在）', resetCodeUnknown.status === 200 && readCode(`nobody${stamp}@example.com`, 'reset') === '');

const badReset = await call('/api/auth/reset-password', { method: 'POST', json: { email: emailA, code: wrong6(resetCode1), newPassword: 'reset789' } });
check('找回密码：错误验证码被拒绝', badReset.status === 400, JSON.stringify(badReset.data));
const shortReset = await call('/api/auth/reset-password', { method: 'POST', json: { email: emailA, code: resetCode1, newPassword: '123' } });
check('找回密码：新密码过短被拒绝（不消耗验证码）', shortReset.status === 400, JSON.stringify(shortReset.data));
const reset1 = await call('/api/auth/reset-password', { method: 'POST', json: { email: emailA, code: resetCode1, newPassword: 'reset789' } });
check('邮箱验证码重置密码成功（自动登录）', reset1.status === 200 && reset1.data.user?.username === emailA && reset1.data.user?.email === emailA, JSON.stringify(reset1.data));
const resetCookie = cookie;
cookie = thisDeviceCookieNew;
check('重置密码后旧会话失效', (await call('/api/footprints')).status === 401);
cookie = resetCookie;
check('重置密码后自动登录', (await call('/api/footprints')).status === 200);
check('重置密码后上一版密码不能登录', (await call('/api/auth/login', { method: 'POST', json: { username: emailA, password: 'newpass456' } })).status === 401);
const reuse = await call('/api/auth/reset-password', { method: 'POST', json: { email: emailA, code: resetCode1, newPassword: 'another789' } });
check('旧验证码使用后立即失效', reuse.status === 400, JSON.stringify(reuse.data));
const resetLogin = await call('/api/auth/login', { method: 'POST', json: { username: emailA, password: 'reset789' } });
check('新密码可正常登录', resetLogin.status === 200 && resetLogin.data.user?.email === emailA);
const afterResetCookie = cookie;

// 8.6 更换登录邮箱（以已登录 A 身份，更换为新邮箱）
cookie = afterResetCookie;
const bindCodeReq = await call('/api/account/email-code', { method: 'POST', json: { email: emailC } });
const bindCode1 = readCode(emailC, 'bind');
check('发送更换邮箱验证码', bindCodeReq.status === 200 && /^\d{6}$/.test(bindCode1), JSON.stringify(bindCodeReq.data));
const bindSame = await call('/api/account/email-code', { method: 'POST', json: { email: emailA } });
check('更换为当前相同邮箱被拒绝', bindSame.status === 400, JSON.stringify(bindSame.data));
const bindWrong = await call('/api/account/email', { method: 'POST', json: { email: emailC, code: wrong6(bindCode1) } });
check('更换邮箱：错误验证码被拒绝', bindWrong.status === 400, JSON.stringify(bindWrong.data));
const bindOk = await call('/api/account/email', { method: 'POST', json: { email: emailC, code: bindCode1 } });
check('更换邮箱成功并同步更新用户名', bindOk.status === 200 && bindOk.data.user?.email === emailC && bindOk.data.user?.username === emailC, JSON.stringify(bindOk.data));
const afterBindCookie = cookie;
check('旧邮箱不再能登录', (await call('/api/auth/login', { method: 'POST', json: { username: emailA, password: 'reset789' } })).status === 401);
const loginNewEmail = await call('/api/auth/login', { method: 'POST', json: { username: emailC, password: 'reset789' } });
check('新邮箱可以登录', loginNewEmail.status === 200 && loginNewEmail.data.user?.email === emailC && loginNewEmail.data.user?.username === emailC);
cookie = afterBindCookie;
const secAfter = await call('/api/account/security');
check('账号与安全状态更新为新邮箱', secAfter.status === 200 && secAfter.data.email === emailC && secAfter.data.hasEmail === true);

// B 尝试更换为 A 已使用的邮箱应被拒绝
cookie = userBCookie;
const bindOther = await call('/api/account/email-code', { method: 'POST', json: { email: emailC } });
check('更换为他人已使用的邮箱返回 409', bindOther.status === 409, JSON.stringify(bindOther.data));

// 登录邮箱不应泄露旧会话状态：确保 id 稳定
check('账号 id 保持一致', loginNewEmail.data.user?.id === userAId);

// 9. 搜索：限流响应头 + 结果缓存
const s1 = await call('/api/search?q=' + encodeURIComponent('西湖'));
const s2 = await call('/api/search?q=' + encodeURIComponent('西湖'));
check('搜索返回结果并带限流头', s1.status === 200 && s1.data.results?.length > 0 && s1.res.headers.get('x-ratelimit-limit') === '60');
check('第二次搜索命中缓存（明显更快）', s2.ms <= Math.max(s1.ms, 30), `first=${s1.ms}ms second=${s2.ms}ms`);

// 10. 登录限流（放在最后，避免影响其它登录请求）
let lastStatus = 0;
for (let i = 0; i < 22; i += 1) {
  lastStatus = (await call('/api/auth/login', { method: 'POST', json: { username: 'no_such_user_x', password: 'wrongpass' } })).status;
}
check('连续错误登录触发 429 限流', lastStatus === 429, `last=${lastStatus}`);

console.log(failed ? `\n${failed} 项未通过` : '\n全部接口检查通过');
process.exitCode = failed ? 1 : 0;

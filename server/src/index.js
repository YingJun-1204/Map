import { registerAtlas } from './atlas.js';
import { openWebBooks } from './web-books.js';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import compression from 'compression';
import { precompressed } from './precompressed.js';
import { randomUUID } from 'node:crypto';
import { openLocalBooks } from './local-books.js';
import { emailError } from './account.js';
import { config } from './config.js';
import { demoFootprints } from './demo.js';
import { db, nowIso, localDateString } from './db.js';
import {
  authRequired as webAuthRequired, clearAuthCookie, currentUser, hashPassword,
  setAuthCookie, signToken, verifyPassword,
} from './auth.js';
import {
  checkEmailSendLimit, createEmailCode, deleteEmailCode, normalizeEmail,
  sendVerificationEmail, verifyEmailCode,
} from './email.js';
import { servePhoto, stagePhotos, commitPhotos, finishPhotos, retirePhotos, scheduleCleanup } from './photos.js';
import { uploadPhotos, UPLOAD_FIELDS } from './upload.js';
import { reverseGeocode, searchPlaces, searchProvider, verifyAmapKey } from './search.js';
import { createRateLimiter, createTtlCache } from './guard.js';
import {
  amapKeyInfo, getAmapKey, keySettingsEnabled, setStoredAmapKey,
} from './settings.js';

const app = express();
// 只有 Electron 主进程的回环服务可以使用本地足迹册。网页版始终校验登录凭证。
const desktop = process.type === 'browser' && process.versions.electron && keySettingsEnabled;
if (desktop && config.host !== '127.0.0.1') throw new Error('本地足迹册仅允许回环地址');
export const desktopToken = desktop ? randomUUID() : null;
const local = desktop ? openLocalBooks(db) : null;
const requireOwner = local ? local.requireBook : webAuthRequired;
const webBooks = desktop ? null : openWebBooks(db);
const web = express.Router();
const requireBook = local ? requireOwner : [requireOwner, webBooks.requireBook];
const scope = req => local ? [req.user.id] : [req.user.id, req.bookId];
const inBook = local ? 'user_id = ?' : 'user_id = ? AND book_id = ?';
app.disable('x-powered-by');
// 部署在 Nginx 之后时，信任本机代理转发的 X-Forwarded-For，限流才能按真实 IP 计数
app.set('trust proxy', 'loopback');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob: https://*.autonavi.com; style-src 'self' 'unsafe-inline'; "
    + "script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
  );
  next();
});
if (local) {
  app.use((req, res, next) => {
    if (req.path === '/api/health' || req.get('X-Manji-Desktop') === desktopToken) return next();
    res.status(403).json({ error: '请在漫迹客户端内访问' });
  });
}
app.use(compression());
app.use('/api/route', express.json({ limit: '1mb' }));
app.use(express.json({ limit: '256kb' }));
if (local) {
  app.use('/api/local', local.requireBook);
  const { session, net } = await import('electron');
  const { registerTileCache } = await import('./tile-cache.js');
  // 单独的内存会话，不传递本地窗口凭据或持久化第二份 Chromium 缓存。
  const tileSession = session.fromPartition('manji-tiles', { cache: false });
  registerTileCache(app, {
    file: path.join(path.dirname(config.dataDir), 'tile-cache.sqlite'),
    online: () => net.isOnline(),
    fetchTile: (url, options) => tileSession.fetch(url, options),
  });
  app.post('/api/local/book', local.switchBook, sendFootprints);
  app.post('/api/local/books', local.create, sendFootprints);
  app.patch('/api/local/books/:id', local.rename);
  app.delete('/api/local/books/:id', local.remove, sendFootprints);
} else app.use(web);
registerAtlas(app, db, local, requireBook);

const CATEGORIES = ['城市', '自然', '人文', '美食', '住宿', '其他'];
const ROUTE_MODES = ['auto', 'plane', 'train', 'drive', 'ferry'];
const MAX_NOTES = 5000;
const MAX_PHOTO_TOTAL = 10;

// 防刷：登录 / 注册 / 搜索 / 逆地理编码各自独立限流
const loginLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 20, message: '登录尝试过于频繁，请 10 分钟后再试' });
const registerLimiter = createRateLimiter({ windowMs: 60 * 60_000, max: 10, message: '注册过于频繁，请稍后再试' });
const searchLimiter = createRateLimiter({ windowMs: 60_000, max: 60, message: '搜索太频繁了，请稍等几秒再试' });
const reverseLimiter = createRateLimiter({ windowMs: 60_000, max: 60, message: '请求太频繁了，请稍等几秒再试' });
const settingsLimiter = createRateLimiter({ windowMs: 60_000, max: 12, message: '操作太频繁了，请稍后再试' });
const passwordLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 20, message: '操作过于频繁，请 10 分钟后再试' });
const bindLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 15, message: '操作过于频繁，请稍后再试' });
const resetLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 10, message: '重置密码尝试过于频繁，请 15 分钟后再试' });
const emailCodeLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 20, message: '获取验证码太频繁，请稍后再试' });
// 不存在用户时也做一次等价耗时的哈希校验，降低通过响应时间枚举用户名的风险
const TIMING_GUARD_HASH = local ? null : await hashPassword('timing-guard-not-a-real-password');
const publicUser = (row) => ({ id: row.id, username: row.username, email: row.email || '', sessionId: row.sessionId });

function issueSession(res, row) {
  const user = { ...row, sessionId: randomUUID() };
  setAuthCookie(res, signToken(user));
  return publicUser(user);
}

function ensureCurrent(row) {
  const fresh = findUserSecurityById.get(row.id);
  if (!fresh || fresh.token_version !== row.token_version || fresh.email !== row.email) {
    throw httpError(409, '账号已变化，请重新登录');
  }
}

// 条件和排序规则匹配 idx_users_email_unique，跳过桌面版的空邮箱。
const findUserByEmail = db.prepare("SELECT * FROM users WHERE email != '' AND email COLLATE NOCASE = ?");
const findUserSecurityById = db.prepare('SELECT id, username, email, token_version FROM users WHERE id = ?');

// 上游搜索结果的短时缓存，省流量也省高德配额
const searchCache = createTtlCache({ ttlMs: 10 * 60_000, max: 300 });
const reverseCache = createTtlCache({ ttlMs: 30 * 60_000, max: 300 });

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function removeUploadedFiles(files) {
  for (const file of files || []) {
    if (file?.path) fs.promises.unlink(file.path).catch(() => {});
  }
}

/** 从 multer 的 fields 结果里取出原图与缩略图，并清理多余的缩略图 */
function pickFiles(req) {
  const f = req.files || {};
  const photos = Array.isArray(f.photos) ? f.photos : [];
  const thumbs = Array.isArray(f.thumbs) ? f.thumbs : [];
  const paired = thumbs.slice(0, photos.length);
  const extra = thumbs.slice(photos.length);
  if (extra.length) removeUploadedFiles(extra);
  return { photos, thumbs: paired };
}

const originalName = (file) => Buffer.from(file.originalname || '', 'latin1').toString('utf8').slice(0, 120);

/* --------------------------- 存储配额（每用户 500MB） --------------------------- */

const fmtMB = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

const sumUsage = db.prepare(
  `SELECT COALESCE(SUM(p.size_bytes + p.thumb_size_bytes), 0) AS used, COUNT(*) AS cnt
     FROM photos p JOIN footprints f ON f.id = p.footprint_id
     WHERE f.user_id = ?`,
);
function storageUsage(userId) {
  const row = sumUsage.get(userId);
  return { usedBytes: Number(row?.used || 0), photoCount: Number(row?.cnt || 0) };
}

function storagePayload(userId, { usedBytes, photoCount } = storageUsage(userId)) {
  const quotaBytes = config.userQuotaBytes;
  const limited = quotaBytes > 0;
  const rawPercent = limited ? (usedBytes / quotaBytes) * 100 : null;
  return {
    usedBytes,
    quotaBytes,
    unlimited: !limited,
    remainingBytes: limited ? Math.max(0, quotaBytes - usedBytes) : null,
    // 已用但不足 0.1% 时也显示 0.1%，让进度条有可见反馈
    percent: limited ? (usedBytes > 0 ? Math.min(100, Math.max(0.1, Math.round(rawPercent * 10) / 10)) : 0) : null,
    photoCount,
  };
}

const uploadedBytes = ({ photos, thumbs }) => photos.reduce((sum, f) => sum + (f.size || 0), 0)
  + thumbs.reduce((sum, f) => sum + (f.size || 0), 0);

function assertQuota(usedBytes, addBytes) {
  const quota = config.userQuotaBytes;
  if (quota > 0 && usedBytes + addBytes > quota) {
    throw httpError(413, `存储空间不足：已用 ${fmtMB(usedBytes)} / ${fmtMB(quota)}，本次需要 ${fmtMB(addBytes)}。请删除部分旧照片后再上传。`);
  }
}

const text = (v, max) => String(v ?? '').trim().slice(0, max);

function isValidDateString(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1970 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function serializeFootprint(row, photoRows = []) {
  return {
    id: row.id,
    revision: row.revision,
    title: row.title,
    address: row.address,
    city: row.city,
    province: row.province,
    lat: row.lat,
    lng: row.lng,
    category: row.category,
    visitDate: row.visit_date,
    notes: row.notes,
    inRoute: row.in_route !== 0,
    routeMode: ROUTE_MODES.includes(row.route_mode) ? row.route_mode : 'auto',
    photos: photoRows.map((p) => ({
      id: p.id,
      url: `/api/photos/${p.filename}`,
      thumbUrl: `/api/photos/${p.thumb_filename || p.filename}`,
      name: p.original_name || '',
    })),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const photosOfFootprint = (footprintId) => db.prepare(
  'SELECT * FROM photos WHERE footprint_id = ? ORDER BY sort_order ASC, id ASC',
).all(footprintId);

function getFootprintForUser(id, req) {
  const row = db.prepare(`SELECT * FROM footprints WHERE id = ? AND ${inBook}`).get(id, ...scope(req));
  if (!row) return null;
  return serializeFootprint(row, photosOfFootprint(row.id));
}

/** 写入照片记录：thumbs[i] 与 photos[i] 按下标一一对应，缺省时缩略图为空（前端回退原图） */
function insertPhotos(footprintId, startOrder, { photos, thumbs }, ts) {
  const insert = db.prepare(
    `INSERT INTO photos (footprint_id, filename, thumb_filename, original_name, sort_order, size_bytes, thumb_size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let order = startOrder;
  photos.forEach((file, i) => {
    const thumb = thumbs[i];
    insert.run(footprintId, file.filename, thumb ? thumb.filename : '', originalName(file), order++, file.size || 0, thumb ? (thumb.size || 0) : 0, ts);
  });
}

function parseCoord(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN; // 拒绝空字符串、null、布尔值等（Number('') === 0 会把无效坐标误当成 0）
}

function parseBooleanField(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  const s = String(value).trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(s)) return true;
  if (['0', 'false', 'off', 'no', ''].includes(s)) return false;
  return fallback;
}

function validateFootprintBody(body, { defaultInRoute = true } = {}) {
  const title = text(body.title, 60);
  if (!title) throw httpError(400, '请填写地点名称');

  const lat = parseCoord(body.lat);
  const lng = parseCoord(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw httpError(400, '地图坐标无效，请重新选点');
  }

  let visitDate = text(body.visitDate, 10);
  if (!visitDate) visitDate = localDateString();
  if (!isValidDateString(visitDate)) throw httpError(400, '访问日期无效，请重新选择');

  const category = CATEGORIES.includes(body.category) ? body.category : '城市';

  return {
    title,
    address: text(body.address, 200),
    city: text(body.city, 40),
    province: text(body.province, 40),
    lat,
    lng,
    category,
    visitDate,
    notes: text(body.notes, MAX_NOTES),
    inRoute: parseBooleanField(body.inRoute, defaultInRoute),
  };
}

/* ------------------------------------------------------------------ */
/* meta                                                                */
/* ------------------------------------------------------------------ */

app.get('/api/health', (req, res) => res.json({ ok: true, time: nowIso() }));

app.get('/api/config', (req, res) => {
  res.json({
    appName: '漫迹',
    searchProvider: searchProvider(),
    emailEnabled: config.emailEnabled,
    demoEnabled: !local,
    localBooks: local?.state(),
    ...amapKeyInfo(),
  });
});

/* ------------------------------------------------------------------ */
/* 本地版设置：自己的高德 Key（仅桌面版开启，网页版返回 404）              */
/* ------------------------------------------------------------------ */

const settingsPayload = () => ({ ...amapKeyInfo(), searchProvider: searchProvider() });

app.get('/api/settings/amap', (req, res) => {
  if (!keySettingsEnabled) return res.status(404).json({ error: '当前版本不支持修改高德 Key' });
  return res.json(settingsPayload());
});

app.post('/api/settings/amap', settingsLimiter, asyncRoute(async (req, res) => {
  if (!keySettingsEnabled) return res.status(404).json({ error: '当前版本不支持修改高德 Key' });
  // 必须是 JSON 请求且显式携带 string 类型的 key：清除 Key 需要传空字符串，
  // 不能把缺省/表单提交误判成「清除」，避免被跨站表单意外重置设置
  if (!req.is('application/json') || typeof req.body?.key !== 'string') {
    return res.status(400).json({ error: '请求格式不正确' });
  }
  const key = req.body.key.trim();
  if (key) {
    if (!/^[A-Za-z0-9]{16,64}$/.test(key)) {
      return res.status(400).json({ error: '高德 Key 格式不正确，请确认完整复制（通常为 32 位字母数字）' });
    }
    // 保存前先实际调用一次高德接口，避免把无效 Key 存进去导致搜索不可用
    try {
      await verifyAmapKey(key);
    } catch (err) {
      return res.status(400).json({ error: err.message || 'Key 验证失败，请检查后重试' });
    }
  }
  setStoredAmapKey(key);
  // 换 Key 后清掉旧缓存，保证后续结果来自新 Key
  searchCache.clear();
  reverseCache.clear();
  return res.json({ ok: true, ...settingsPayload() });
}));

/* ------------------------------------------------------------------ */
/* auth                                                                */
/* ------------------------------------------------------------------ */

/** 生成并发送验证码：先做邮箱级限频，写入数据库后发信；发信失败删除该验证码，方便用户重试 */
async function sendCodeToEmail(email, purpose, userId = null) {
  const limit = checkEmailSendLimit(email);
  if (!limit.ok) {
    const err = httpError(429, limit.message);
    err.retryAfter = limit.retryAfter;
    throw err;
  }
  const { id, code } = createEmailCode({ email, purpose, userId });
  try {
    await sendVerificationEmail({ to: email, code, purpose });
  } catch (err) {
    deleteEmailCode(id);
    console.error('[email] 验证码邮件发送失败:', err?.message || err);
    throw httpError(502, '验证码邮件发送失败，请稍后再试');
  }
}

web.post('/api/auth/register-code', emailCodeLimiter, asyncRoute(async (req, res) => {
  if (!req.is('application/json')) throw httpError(400, '请求格式不正确');
  if (!config.emailEnabled) throw httpError(503, '当前版本未开启邮箱注册');
  const email = normalizeEmail(req.body?.email);
  const issue = emailError(email, { newAddress: true });
  if (issue) throw httpError(400, issue);
  if (findUserByEmail.get(email)) throw httpError(409, '该邮箱已注册，请直接登录或找回密码');
  await sendCodeToEmail(email, 'register');
  res.json({ ok: true, cooldown: 60, expiresIn: 600 });
}));

web.post('/api/auth/register', registerLimiter, asyncRoute(async (req, res) => {
  if (!req.is('application/json')) throw httpError(400, '请求格式不正确');
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 6 || password.length > 72) throw httpError(400, '密码长度需为 6–72 位');

  // 网页版：邮箱 + 6 位验证码 + 密码；邮箱直接作为登录名
  if (!config.emailEnabled) throw httpError(503, '当前版本未开启邮箱注册');
  const email = normalizeEmail(req.body?.email);
  const code = String(req.body?.code ?? '').trim();
  const issue = emailError(email, { newAddress: true });
  if (issue) throw httpError(400, issue);
  if (!/^\d{6}$/.test(code)) throw httpError(400, '请输入 6 位邮箱验证码');
  if (findUserByEmail.get(email)) throw httpError(409, '该邮箱已注册，请直接登录或找回密码');

  const hash = await hashPassword(password);
  verifyEmailCode({ email, purpose: 'register', code });
  const ts = nowIso();
  let info;
  try {
    info = db.prepare('INSERT INTO users (username, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(email, email, hash, ts);
  } catch (e) {
    // 并发注册同一邮箱时由唯一索引兜底
    if (String(e?.message || '').includes('UNIQUE')) throw httpError(409, '该邮箱已注册，请直接登录或找回密码');
    throw e;
  }
  const user = { id: Number(info.lastInsertRowid), username: email, email, token_version: 0 };
  res.status(201).json({ user: issueSession(res, user) });
}));

web.post('/api/auth/login', loginLimiter, async (req, res, next) => {
  try {
    const identifier = String(req.body?.username ?? '').trim();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    // 公开体验只返回静态样例，不签发令牌、不改写已有 Cookie，也不访问任何用户记录。
    if (identifier === 'demo') {
      if (password !== 'demo') throw httpError(401, '体验账号或密码错误');
      return res.json({ user: { id: 0, username: 'demo', email: '', demo: true }, footprints: demoFootprints });
    }
    if (!identifier || !password) throw httpError(400, '请输入邮箱和密码');
    const badCredential = '邮箱或密码错误';
    // 超长输入直接按错误凭据处理，避免对超大字符串做 scrypt 白白消耗 CPU
    if (identifier.length > 254 || password.length > 72) throw httpError(401, badCredential);
    const row = findUserByEmail.get(normalizeEmail(identifier));
    if (!row) {
      await verifyPassword(password, TIMING_GUARD_HASH);
      throw httpError(401, badCredential);
    }
    if (!await verifyPassword(password, row.password_hash)) throw httpError(401, badCredential);
    ensureCurrent(row);
    res.json({ user: issueSession(res, row) });
  } catch (err) {
    next(err);
  }
});

// 发送找回密码验证码：无论邮箱是否已注册都返回成功，避免被用来枚举账号
web.post('/api/auth/reset-code', emailCodeLimiter, asyncRoute(async (req, res) => {
  if (!req.is('application/json')) throw httpError(400, '请求格式不正确');
  if (!config.emailEnabled) throw httpError(503, '当前版本未开启邮箱找回密码');
  const email = normalizeEmail(req.body?.email);
  const issue = emailError(email);
  if (issue) throw httpError(400, issue);
  const row = findUserByEmail.get(email);
  if (row) await sendCodeToEmail(email, 'reset', row.id);
  res.json({ ok: true, cooldown: 60, expiresIn: 600 });
}));

// 邮箱找回密码：邮箱 + 验证码 + 新密码。校验通过后旧登录全部失效并为当前设备签发新 Cookie
web.post('/api/auth/reset-password', resetLimiter, asyncRoute(async (req, res) => {
  if (!req.is('application/json')) throw httpError(400, '请求格式不正确');
  if (!config.emailEnabled) throw httpError(503, '当前版本未开启邮箱找回密码');
  const email = normalizeEmail(req.body?.email);
  const code = String(req.body?.code ?? '').trim();
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  const issue = emailError(email);
  if (issue) throw httpError(400, issue);
  if (!/^\d{6}$/.test(code)) throw httpError(400, '请输入 6 位邮箱验证码');
  if (newPassword.length < 6 || newPassword.length > 72) throw httpError(400, '新密码长度需为 6–72 位');

  const row = findUserByEmail.get(email);
  if (!row) {
    await verifyPassword('timing-guard', TIMING_GUARD_HASH);
    throw httpError(400, '验证码不正确或已过期，请重新获取');
  }
  const hash = await hashPassword(newPassword);
  ensureCurrent(row);
  verifyEmailCode({ email, purpose: 'reset', code, userId: row.id });
  db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?')
    .run(hash, row.id);
  const fresh = findUserSecurityById.get(row.id);
  res.json({ ok: true, user: issueSession(res, fresh) });
}));

web.post('/api/auth/logout', (req, res) => {
  // 掉线期间可能已经在另一标签页重新登录。延迟重试仅针对原会话。
  const current = currentUser(req);
  if (req.body?.sessionId && current && current.sessionId !== req.body.sessionId) {
    return res.json({ ok: true, replaced: true });
  }
  clearAuthCookie(res);
  res.json({ ok: true });
});

web.get('/api/auth/me', (req, res) => {
  const row = currentUser(req);
  res.json({ user: row ? publicUser(row) : null });
});

// 当前用户的存储容量（已用 / 配额 / 剩余 / 照片数）
app.get('/api/account/storage', requireOwner, (req, res) => {
  res.json(storagePayload(req.user.id));
});

// 账号安全状态：登录邮箱与是否支持邮箱功能
web.get('/api/account/security', webAuthRequired, (req, res) => {
  res.json({ email: req.user.email || '', hasEmail: Boolean(req.user.email), emailEnabled: config.emailEnabled });
});

// 更换登录邮箱：先向新邮箱发验证码
web.post('/api/account/email-code', webAuthRequired, emailCodeLimiter, asyncRoute(async (req, res) => {
  if (!req.is('application/json')) throw httpError(400, '请求格式不正确');
  if (!config.emailEnabled) throw httpError(503, '当前版本未开启邮箱更换');
  const email = normalizeEmail(req.body?.email);
  const issue = emailError(email, { newAddress: true });
  if (issue) throw httpError(400, issue);
  if (email === normalizeEmail(req.user.email)) throw httpError(400, '新邮箱与当前登录邮箱相同');
  if (findUserByEmail.get(email)) throw httpError(409, '该邮箱已被其他账号使用');
  await sendCodeToEmail(email, 'bind', req.user.id);
  res.json({ ok: true, cooldown: 60, expiresIn: 600 });
}));

// 更换登录邮箱：校验验证码后写入
web.post('/api/account/email', bindLimiter, webAuthRequired, (req, res, next) => {
  try {
    if (!req.is('application/json')) throw httpError(400, '请求格式不正确');
    if (!config.emailEnabled) throw httpError(503, '当前版本未开启邮箱更换');
    const email = normalizeEmail(req.body?.email);
    const code = String(req.body?.code ?? '').trim();
    const issue = emailError(email, { newAddress: true });
    if (issue) throw httpError(400, issue);
    if (!/^\d{6}$/.test(code)) throw httpError(400, '请输入 6 位邮箱验证码');
    if (email === normalizeEmail(req.user.email)) throw httpError(400, '新邮箱与当前登录邮箱相同');
    if (findUserByEmail.get(email)) throw httpError(409, '该邮箱已被其他账号使用');

    verifyEmailCode({ email, purpose: 'bind', code, userId: req.user.id });
    // 网页版账号的登录名就是邮箱，换邮箱时同步更新 username，旧邮箱无法再登录
    try {
      db.prepare('UPDATE users SET username = ?, email = ? WHERE id = ?').run(email, email, req.user.id);
    } catch (e) {
      if (String(e?.message || '').includes('UNIQUE')) throw httpError(409, '该邮箱已被其他账号使用');
      throw e;
    }
    const fresh = findUserSecurityById.get(req.user.id);
    res.json({ ok: true, user: publicUser(fresh) });
  } catch (err) {
    next(err);
  }
});

// 修改密码：校验当前密码；成功后递增 token_version 使其他设备上的旧登录失效，并为当前会话签发新 Cookie
web.post('/api/account/password', passwordLimiter, webAuthRequired, async (req, res, next) => {
  try {
    if (!req.is('application/json')) throw httpError(400, '请求格式不正确');
    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (!currentPassword) throw httpError(400, '请输入当前密码');
    if (newPassword.length < 6 || newPassword.length > 72) throw httpError(400, '新密码长度需为 6–72 位');
    const row = db.prepare('SELECT password_hash, token_version FROM users WHERE id = ?').get(req.user.id);
    if (!row || !await verifyPassword(currentPassword, row.password_hash)) throw httpError(400, '当前密码不正确');
    if (await verifyPassword(newPassword, row.password_hash)) throw httpError(400, '新密码不能与当前密码相同');
    const hash = await hashPassword(newPassword);
    ensureCurrent(req.user);
    db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?')
      .run(hash, req.user.id);
    const fresh = findUserSecurityById.get(req.user.id);
    res.json({ ok: true, user: issueSession(res, fresh) });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* footprints                                                          */
/* ------------------------------------------------------------------ */

const listFootprints = db.prepare(`SELECT * FROM footprints WHERE ${inBook} ORDER BY visit_date DESC, id DESC`);
// 先按足迹索引遍历，再按每站的照片索引取图，避免对所有照片做独立排序。
const listPhotos = db.prepare(`
  SELECT p.footprint_id, p.id, p.filename, p.thumb_filename, p.original_name
  FROM footprints f JOIN photos p ON p.footprint_id = f.id
  WHERE f.${inBook}
  ORDER BY f.visit_date DESC, f.id DESC, p.sort_order ASC, p.id ASC
`);

// 地图/时间线共用一份摘要，只查封面文件。旧客户端仍能请求完整格式。
const summaries = db.prepare(`SELECT f.id,f.title,f.revision,f.address,f.city,f.province,f.lat,f.lng,
  f.category,f.visit_date,f.in_route,f.route_mode,substr(f.notes,1,48) notes,length(f.notes)>48 truncated,
  (SELECT COUNT(*) FROM photos WHERE footprint_id=f.id) photoCount,
  p.id coverId,p.filename,p.thumb_filename,p.original_name
  FROM footprints f LEFT JOIN photos p ON p.id=(
    SELECT id FROM photos WHERE footprint_id=f.id ORDER BY sort_order,id LIMIT 1)
  WHERE f.${inBook} ORDER BY f.visit_date DESC,f.id DESC`);
app.get('/api/footprints/:id', requireBook, (req,res) => {
  const footprint = getFootprintForUser(Number(req.params.id),req);
  if (!footprint) throw httpError(404,'足迹不存在或已删除');
  res.set('Cache-Control','private, no-store').json({footprint});
});
function sendFootprints(req, res) {
  res.set('Cache-Control','private, no-store');
  if (req.get('X-Manji-View') === 'summary') {
    const footprints = summaries.all(...scope(req)).map(row => ({
      ...serializeFootprint(row, row.coverId ? [{...row,id:row.coverId}] : []),
      photoCount: row.photoCount, partial: Boolean(row.truncated || row.photoCount>1),
    }));
    return res.json({bookState:local ? local.state() : req.books,footprints});
  }
  const rows = listFootprints.all(...scope(req));
  const photoRows = listPhotos.all(...scope(req));
  const byFootprint = new Map();
  for (const p of photoRows) {
    if (!byFootprint.has(p.footprint_id)) byFootprint.set(p.footprint_id, []);
    byFootprint.get(p.footprint_id).push(p);
  }
  res.json({ bookState: local ? local.state() : req.books, footprints: rows.map((row) => serializeFootprint(row, byFootprint.get(row.id) || [])) });
}

app.get('/api/footprints', requireBook, sendFootprints);
if (webBooks) {
  web.post('/api/book', requireBook, webBooks.change('switch'), sendFootprints);
  web.post('/api/books', requireBook, webBooks.change('create'), sendFootprints);
  web.patch('/api/books/:id', requireBook, webBooks.change('rename'));
  web.delete('/api/books/:id', requireBook, webBooks.change('remove'), sendFootprints);
}

app.post('/api/footprints', requireBook, uploadPhotos.fields(UPLOAD_FIELDS), asyncRoute(async (req, res) => {
  const files = pickFiles(req);
  const incoming = [...files.photos, ...files.thumbs];
  let committed = false;
  try {
    const batch = req.body.batch != null;
    let rows;
    try { rows = batch ? JSON.parse(req.body.batch) : [{fields:req.body,count:files.photos.length}]; }
    catch { throw httpError(400,'导入信息无效'); }
    if (!Array.isArray(rows) || !rows.length || rows.length>10 ||
        rows.some(r=>!r?.fields || !Number.isInteger(r.count) || r.count < (batch?1:0)) ||
        rows.reduce((n,r)=>n+r.count,0)!==files.photos.length ||
        (batch && files.thumbs.length && files.thumbs.length!==files.photos.length))
      throw httpError(400,'导入照片数量不匹配');
    const records = rows.map(row=>({data:validateFootprintBody(row.fields), count:row.count}));
    const addBytes = uploadedBytes(files);
    assertQuota(storageUsage(req.user.id).usedBytes, addBytes);
    await stagePhotos(incoming);
    const ts = nowIso();
    const ids=[];
    let usage;
    db.exec('BEGIN IMMEDIATE');
    try {
      // 配额检查放在事务内，避免并发上传同时通过检查导致超额
      usage = storageUsage(req.user.id);
      assertQuota(usage.usedBytes, addBytes);
      webBooks?.ensureExists(req.user.id, req.bookId);
      let offset=0;
      for (const {data,count} of records) {
        const info = db.prepare(
          `INSERT INTO footprints (user_id, ${local ? '' : 'book_id, '}title, address, city, province, lat, lng, category, visit_date, notes, in_route, created_at, updated_at)
           VALUES (${local ? '' : '?, '}?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(...scope(req), data.title, data.address, data.city, data.province, data.lat, data.lng, data.category, data.visitDate, data.notes, data.inRoute ? 1 : 0, ts, ts);
        const id = Number(info.lastInsertRowid);
        insertPhotos(id,0,{photos:files.photos.slice(offset,offset+count),thumbs:files.thumbs.slice(offset,offset+count)},ts);
        offset+=count;
        ids.push(id);
      }
      commitPhotos(incoming);
      db.exec('COMMIT');
      committed = true;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    // 从事务内快照到响应之间没有 await，直接使用刚提交的精确增量。
    const storage = storagePayload(req.user.id, {
      usedBytes: usage.usedBytes + addBytes, photoCount: usage.photoCount + files.photos.length,
    });
    const saved=ids.map(id=>getFootprintForUser(id,req));
    res.status(201).json(batch ? {footprints:saved,storage} : {footprint:saved[0],storage});
  } finally {
    await finishPhotos(incoming, committed);
  }
}));

app.put('/api/footprints/:id', requireBook, uploadPhotos.fields(UPLOAD_FIELDS), asyncRoute(async (req, res) => {
  const files = pickFiles(req);
  const incoming = [...files.photos, ...files.thumbs];
  let committed = false;
  try {
    const id = Number(req.params.id);
    const existing = Number.isFinite(id) ? db.prepare(`SELECT * FROM footprints WHERE id = ? AND ${inBook}`).get(id, ...scope(req)) : null;
    if (!existing) throw httpError(404, '这条足迹不存在或已被删除');

    if (Number(req.body.revision) !== existing.revision) {
      return res.status(409).json({
        error: '这条足迹已更新，请核对后再保存', latest: getFootprintForUser(id, req),
      });
    }
    const data = validateFootprintBody(req.body, { defaultInRoute: existing.in_route !== 0 });

    // 要删除的旧照片
    let removeIds = [];
    try {
      const parsed = JSON.parse(req.body.removePhotoIds || '[]');
      if (Array.isArray(parsed)) removeIds = parsed.map(Number).filter(Number.isFinite).slice(0, 200);
    } catch {
      removeIds = [];
    }
    const toDelete = removeIds.length
      ? db.prepare(`SELECT * FROM photos WHERE footprint_id = ? AND id IN (${removeIds.map(() => '?').join(',')})`).all(id, ...removeIds)
      : [];
    const deleteIds = new Set(toDelete.map((p) => p.id));

    // 校验照片总数：保留的旧照片 + 新上传 ≤ 10
    const currentPhotos = photosOfFootprint(id);
    const keptCount = currentPhotos.filter((p) => !deleteIds.has(p.id)).length;
    if (keptCount + files.photos.length > MAX_PHOTO_TOTAL) {
      throw httpError(400, `一条足迹最多保留 ${MAX_PHOTO_TOTAL} 张照片，请先移除部分已有照片`);
    }

    const addBytes = uploadedBytes(files);
    // 本次编辑会删掉的旧照片所占空间，可以从配额中扣回
    const freedBytes = toDelete.reduce((sum, p) => sum + (p.size_bytes || 0) + (p.thumb_size_bytes || 0), 0);
    assertQuota(Math.max(0, storageUsage(req.user.id).usedBytes - freedBytes), addBytes);
    await stagePhotos(incoming);
    const ts = nowIso();
    db.exec('BEGIN IMMEDIATE');
    try {
      // 上传期间另一请求可能已编辑或删除该足迹，不能按旧快照重复扣减配额。
      const fresh = db.prepare(`SELECT revision FROM footprints WHERE id=? AND ${inBook}`).get(id, ...scope(req));
      if (!fresh || fresh.revision !== existing.revision ||
          photosOfFootprint(id).map(p => p.id).join() !== currentPhotos.map(p => p.id).join()) {
        throw Object.assign(httpError(409, '足迹已变更，请核对后再保存'), { staleFootprint: true });
      }
      const currentUsed = storageUsage(req.user.id).usedBytes;
      assertQuota(Math.max(0, currentUsed - freedBytes), addBytes);
      db.prepare(
        `UPDATE footprints SET title = ?, address = ?, city = ?, province = ?, lat = ?, lng = ?, category = ?, visit_date = ?, notes = ?, in_route = ?, updated_at = ?, revision = revision + 1
         WHERE id = ? AND ${inBook}`,
      ).run(data.title, data.address, data.city, data.province, data.lat, data.lng, data.category, data.visitDate, data.notes, data.inRoute ? 1 : 0, ts, id, ...scope(req));

      if (toDelete.length) {
        retirePhotos(toDelete);
        db.prepare(`DELETE FROM photos WHERE id IN (${toDelete.map(() => '?').join(',')})`).run(...toDelete.map((p) => p.id));
      }
      const remaining = photosOfFootprint(id);
      const nextOrder = remaining.reduce((max, p) => Math.max(max, p.sort_order), -1) + 1;
      insertPhotos(id, nextOrder, files, ts);
      commitPhotos(incoming);
      db.exec('COMMIT');
      committed = true;
    } catch (err) {
      db.exec('ROLLBACK');
      if (err.staleFootprint) {
        return res.status(409).json({ error: err.message, latest: getFootprintForUser(id, req) });
      }
      throw err;
    }

    if (toDelete.length) scheduleCleanup();
    res.json({ footprint: getFootprintForUser(id, req), storage: storagePayload(req.user.id) });
  } finally {
    await finishPhotos(incoming, committed);
  }
}));

// 单条足迹：加入 / 移出旅行连线
app.patch('/api/footprints/:id/route', requireBook, (req, res, next) => {
  try {
    if (!req.is('application/json')) throw httpError(400, '请求格式不正确');
    const id = Number(req.params.id);
    const inRoute = req.body?.inRoute;
    if (!Number.isFinite(id) || typeof inRoute !== 'boolean') throw httpError(400, '参数不正确');
    const existing = db.prepare(`SELECT id, revision FROM footprints WHERE id = ? AND ${inBook}`).get(id, ...scope(req));
    if (!existing) throw httpError(404, '这条足迹不存在或已被删除');
    if (req.body.revision !== existing.revision) throw httpError(409, '足迹已更新，请刷新后重试');
    db.prepare(`UPDATE footprints SET in_route = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND ${inBook}`)
      .run(inRoute ? 1 : 0, nowIso(), id, ...scope(req));
    res.json({ footprint: getFootprintForUser(id, req) });
  } catch (err) {
    next(err);
  }
});

// 只写用户改过的站点。整批在同一事务中校验版本，避免另一页面新增的站点被移出。
const updateLeg = db.prepare(`UPDATE footprints SET in_route=?, route_mode=?, updated_at=?, revision=revision+1
  WHERE id=? AND revision=? AND ${inBook}`);
app.put('/api/route', requireBook, (req, res, next) => {
  try {
    if (!req.is('application/json')) throw httpError(400, '请求格式不正确');
    if (req.body?.footprintIds) throw httpError(409, '连线保存方式已更新，请刷新页面后重试');
    const changes = req.body?.changes;
    if (!Array.isArray(changes)) throw httpError(400, '缺少连线修改内容');
    const seen = new Set();
    for (const item of changes) {
      if (!item || !Number.isSafeInteger(item.id) || item.id < 1 || seen.has(item.id) ||
          !Number.isSafeInteger(item.revision) || item.revision < 1 ||
          typeof item.inRoute !== 'boolean' || !ROUTE_MODES.includes(item.routeMode)) {
        throw httpError(400, '站点、版本或交通方式不正确');
      }
      seen.add(item.id);
    }
    const ts = nowIso();
    const owner = scope(req);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const {id, revision, inRoute, routeMode} of changes) {
        const result = updateLeg.run(Number(inRoute), routeMode, ts, id, revision, ...owner);
        if (!result.changes) throw httpError(409, '有站点已修改或删除，本次连线未保存。请刷新后重试');
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    res.json({ ok: true, changed: changes.length, updatedAt: ts });
  } catch (err) { next(err); }
});

app.delete('/api/footprints/:id', requireBook, asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare(`SELECT revision FROM footprints WHERE id = ? AND ${inBook}`).get(id, ...scope(req));
    if (!row) throw httpError(404, '这条足迹不存在或已被删除');
    if (req.body?.revision !== row.revision) throw httpError(409, '这条足迹已更新，请核对后再删除');
    const photos = photosOfFootprint(id);
    const result = db.prepare(`DELETE FROM footprints WHERE id = ? AND ${inBook}`).run(id, ...scope(req));
    if (!result.changes) throw httpError(404, '这条足迹不存在或已被删除');
    retirePhotos(photos);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  scheduleCleanup();
  res.json({ ok: true, storage: storagePayload(req.user.id) });
}));

/* ------------------------------------------------------------------ */
/* place search proxy                                                  */
/* ------------------------------------------------------------------ */

app.get('/api/search', searchLimiter, asyncRoute(async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 60);
  if (!q) return res.json({ results: [], provider: searchProvider() });
  const cacheKey = q.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached) return res.json(cached);
  try {
    const results = await searchPlaces(q);
    const payload = { results, provider: searchProvider() };
    searchCache.set(cacheKey, payload);
    res.json(payload);
  } catch (err) {
    const aborted = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    res.status(502).json({ error: aborted ? '搜索超时，请稍后再试' : (err.message || '搜索服务暂时不可用') });
  }
}));

app.get('/api/reverse', requireOwner, reverseLimiter, asyncRoute(async (req, res) => {
  const lng = Number(req.query.lng);
  const lat = Number(req.query.lat);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) throw httpError(400, '坐标无效');
  if (!getAmapKey()) return res.json({ result: null });
  const cacheKey = `${lng.toFixed(5)},${lat.toFixed(5)}`;
  const cached = reverseCache.get(cacheKey);
  if (cached !== undefined) return res.json(cached);
  try {
    const payload = { result: await reverseGeocode(lng, lat) };
    if (payload.result) reverseCache.set(cacheKey, payload);
    res.json(payload);
  } catch {
    res.json({ result: null });
  }
}));

/* ------------------------------------------------------------------ */
/* static files                                                        */
/* ------------------------------------------------------------------ */

if (!local) {
  app.use('/api/demo/photos', express.static(path.join(config.serverRoot, 'seed', 'photos'), {
    index: false, redirect: false, maxAge: '1d',
  }));
}

// 老客户端的 /uploads 路径同样检查归属，不再静态暴露上传目录。
for (const prefix of ['/api/photos', '/uploads']) {
  app.use(prefix, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  }, requireOwner);
  app.get(prefix + '/:name', asyncRoute(servePhoto));
  app.use(prefix, (req, res) => res.status(404).json({ error: '文件不存在' }));
}

const distIndex = path.join(config.clientDist, 'index.html');
if (fs.existsSync(distIndex)) {
  app.use('/assets', precompressed(config.clientDist));
  app.use(express.static(config.clientDist, {
    index: false,
    setHeaders(res, filePath) {
      // 带内容哈希的构建产物长期缓存，index.html / favicon 等每次协商
      if (/[\\/]assets[\\/]/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      else res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(distIndex);
  });
}

app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));

/* ------------------------------------------------------------------ */
/* error handler                                                       */
/* ------------------------------------------------------------------ */

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  let status = err.status || 500;
  let message = err.message || '服务器开小差了';

  if (req.path === '/api/route' && err.type === 'entity.too.large') {
    message = '本次修改过多，请分批保存连线';
  } else if (err.code === 'LIMIT_FILE_SIZE') {
    status = 413;
    message = '单张照片不能超过 10MB，请压缩后重试';
  } else if (err.code === 'LIMIT_FILE_COUNT') {
    status = 400;
    message = '一次最多上传 10 张照片';
  } else if (err.code === 'LIMIT_UNEXPECTED_FILE') {
    status = 400;
    message = '上传的照片数量或字段不正确';
  } else if (err.type === 'entity.too.large') {
    status = 413;
    message = '提交的内容过大';
  } else if (err.type === 'entity.parse.failed') {
    status = 400;
    message = '请求数据格式不正确';
  } else if (!err.status) {
    console.error('[error]', err);
    if (status >= 500) message = '服务器开小差了，请稍后再试';
  }

  if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
  res.status(status).json({ error: message });
});

app.listen(config.port, config.host, () => {
  console.log(`漫迹服务已启动: http://localhost:${config.port}`);
  console.log('照片存储:', config.storageMode);
  console.log(`地点搜索数据源: ${searchProvider() === 'amap' ? '高德 Web 服务' : 'Photon（未配置 AMAP_KEY，使用免 Key 回退）'}`);
  console.log(`邮箱验证码: ${config.emailEnabled ? '已开启（SMTP）' : (config.emailTestSink ? '测试写入模式' : '未开启（本地足迹册 / 网页版未配置 SMTP）')}`);
});

import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { db } from './db.js';

export const AUTH_COOKIE = 'shj_token';
const TOKEN_TTL = '30d';
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60 * 1000;

// 每个已登录请求都会查一次用户，预编译语句避免重复解析 SQL
const findUserById = db.prepare('SELECT id, username, email, token_version, created_at FROM users WHERE id = ?');

// 每项 scrypt 占用线程池和内存。限制在途任务并为文件操作留出线程。
const queue = [];
let running = 0;
function derive(password, salt) {
  if (queue.length >= 24) throw Object.assign(new Error('登录请求较多，请稍后重试'), { status: 503 });
  return new Promise((resolve, reject) => {
    const start = () => {
      running++;
      const done = (error, key) => {
        running--;
        queue.shift()?.();
        if (error) reject(error);
        else resolve(key);
      };
      try { crypto.scrypt(password, salt, 64, done); }
      catch (err) { done(err); }
    };
    if (running < 2) start();
    else queue.push(start);
  });
}

/** scrypt 哈希，格式：scrypt$salt$hash */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await derive(password, salt)).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, salt, hash] = String(stored).split('$');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const expected = Buffer.from(hash, 'hex');
    const actual = await derive(password, salt);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (err) {
    if (err.status === 503) throw err;
    return false;
  }
}

export function signToken(user) {
  // tv（token version）写入 JWT：修改或重置密码后递增版本号，旧设备上的令牌立即失效
  return jwt.sign({ sid: user.sessionId, uid: user.id, username: user.username, tv: user.token_version ?? 0 }, config.jwtSecret, { expiresIn: TOKEN_TTL });
}

export function setAuthCookie(res, token) {
  res.cookie(AUTH_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: COOKIE_MAX_AGE,
    path: '/',
  });
}

export function clearAuthCookie(res) {
  res.clearCookie(AUTH_COOKIE, { path: '/' });
}

export function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function tokenFromRequest(req) {
  const cookies = parseCookies(req);
  if (cookies[AUTH_COOKIE]) return cookies[AUTH_COOKIE];
  const header = req.headers?.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return null;
}

/** 解析当前登录用户；无效则返回 null */
export function currentUser(req) {
  const token = tokenFromRequest(req);
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const row = findUserById.get(payload.uid);
    if (!row) return null;
    // 令牌版本号不一致（密码已被修改/重置）时视为未登录
    if ((payload.tv ?? 0) !== (row.token_version ?? 0)) return null;
    return { ...row, sessionId: payload.sid || "legacy-" + row.id };
  } catch {
    return null;
  }
}

/** 必须登录 */
export function authRequired(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: '请先登录' });
  req.user = user;
  next();
}
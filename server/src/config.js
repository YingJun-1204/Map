import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const serverRoot = path.resolve(__dirname, '..');
export const projectRoot = path.resolve(serverRoot, '..');

// 支持根目录 .env 与 server/.env，后者优先
dotenv.config({ path: path.join(projectRoot, '.env') });
dotenv.config({ path: path.join(serverRoot, '.env'), override: true });

export const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(serverRoot, 'data');
export const uploadsDir = process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.join(serverRoot, 'uploads');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(uploadsDir, { recursive: true });

function loadJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16) return process.env.JWT_SECRET;
  const file = path.join(dataDir, '.jwt-secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

// 每个用户的照片存储配额（MB），默认 500；设置为 0 表示不限制
function loadQuotaMb() {
  const raw = process.env.USER_QUOTA_MB;
  if (raw === undefined || raw === '') return 500;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 500;
}

const allowKeySettings = process.env.ALLOW_KEY_SETTINGS === '1';
const smtpHost = (process.env.SMTP_HOST || '').trim();
const smtpPort = Number(process.env.SMTP_PORT) || 465;
const smtpUser = (process.env.SMTP_USER || '').trim();
const smtpPass = process.env.SMTP_PASS || '';
const smtpFrom = (process.env.SMTP_FROM || smtpUser).trim();

export const config = {
  port: Number(process.env.PORT) || 3001,
  host: process.env.HOST || '0.0.0.0',
  jwtSecret: loadJwtSecret(),
  amapKey: (process.env.AMAP_KEY || '').trim(),
  dataDir,
  uploadsDir,
  storageMode: process.versions.electron || allowKeySettings ? 'local' : (process.env.PHOTO_STORAGE || 'local'),
  userQuotaBytes: Math.round(loadQuotaMb() * 1024 * 1024),
  serverRoot,
  projectRoot,
  clientDist: path.join(projectRoot, 'client', 'dist'),
  isProd: process.env.NODE_ENV === 'production',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  // 邮件验证码（网页版）：桌面本地版（ALLOW_KEY_SETTINGS=1）强制关闭，不把发件授权码打进安装包
  emailEnabled: !allowKeySettings && Boolean(smtpHost && smtpUser && smtpPass && smtpFrom),
  smtpHost,
  smtpPort,
  smtpSecure: process.env.SMTP_SECURE !== 'false',
  smtpUser,
  smtpPass,
  smtpFrom,
  smtpFromName: (process.env.SMTP_FROM_NAME || '漫迹').trim() || '漫迹',
  // 仅自动化测试使用：验证码写入本地文件而不真正发信
  emailTestSink: (process.env.EMAIL_TEST_SINK || '').trim(),
};
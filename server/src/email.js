// 邮箱验证码：生成 / 校验 / 限频 + 通过 SMTP 发送（仅网页版启用；桌面本地版强制关闭）
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { config } from './config.js';
import { db } from './db.js';

export const EMAIL_CODE_TTL_MS = 10 * 60 * 1000; // 验证码 10 分钟有效
// 自动化测试可通过 EMAIL_TEST_COOLDOWN_MS 缩短邮箱冷却时间；生产环境不设置，固定 60 秒
const TEST_COOLDOWN_MS = Number(process.env.EMAIL_TEST_COOLDOWN_MS);
export const EMAIL_CODE_COOLDOWN_MS = Number.isFinite(TEST_COOLDOWN_MS) && TEST_COOLDOWN_MS > 0 ? TEST_COOLDOWN_MS : 60 * 1000;
export const EMAIL_CODE_HOURLY_LIMIT = 5; // 同一邮箱每小时最多 5 次
export const EMAIL_CODE_MAX_ATTEMPTS = 5; // 同一个验证码最多输错 5 次

const HOUR_MS = 60 * 60 * 1000;

/** 归一化邮箱：去空格并转小写 */
export function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

/** 基础格式校验（不追求 RFC 全集，够用且不误伤常见邮箱） */
export function isValidEmail(email) {
  if (!email || email.length > 254) return false;
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(email);
}

function codeError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

/** 验证码只保存带服务端密钥的 HMAC，数据库泄露也无法直接还原 6 位数字 */
function hashCode(email, purpose, code) {
  return crypto.createHmac('sha256', config.jwtSecret).update(`${purpose}|${email}|${code}`).digest('hex');
}

function safeEqualHex(a, b) {
  try {
    const ba = Buffer.from(String(a), 'hex');
    const bb = Buffer.from(String(b), 'hex');
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

/** 发送前检查：同一邮箱 60 秒冷却 + 每小时最多 5 封。返回 { ok, message, retryAfter } */
export function checkEmailSendLimit(email) {
  const now = Date.now();
  const latest = db.prepare('SELECT created_at FROM email_codes WHERE email = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(email);
  if (latest && now - latest.created_at < EMAIL_CODE_COOLDOWN_MS) {
    const retryAfter = Math.max(1, Math.ceil((EMAIL_CODE_COOLDOWN_MS - (now - latest.created_at)) / 1000));
    return { ok: false, message: `验证码发送过于频繁，请 ${retryAfter} 秒后再试`, retryAfter };
  }
  const hourly = db.prepare('SELECT COUNT(*) AS cnt FROM email_codes WHERE email = ? AND created_at > ?').get(email, now - HOUR_MS);
  if (Number(hourly?.cnt || 0) >= EMAIL_CODE_HOURLY_LIMIT) {
    return { ok: false, message: '该邮箱获取验证码次数过多，请 1 小时后再试', retryAfter: 3600 };
  }
  return { ok: true };
}

/** 写入一条新的验证码，并让同邮箱同用途的旧验证码立即失效 */
export function createEmailCode({ email, purpose, userId = null }) {
  const now = Date.now();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE email_codes SET consumed_at = ? WHERE email = ? AND purpose = ? AND consumed_at IS NULL')
      .run(now, email, purpose);
    // 顺手清理 7 天前的历史记录，避免表无限增长
    db.prepare('DELETE FROM email_codes WHERE created_at < ?').run(now - 7 * 24 * HOUR_MS);
    const info = db.prepare(
      `INSERT INTO email_codes (email, purpose, code_hash, user_id, expires_at, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ).run(email, purpose, hashCode(email, purpose, code), userId, now + EMAIL_CODE_TTL_MS, now);
    db.exec('COMMIT');
    return { id: Number(info.lastInsertRowid), code };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteEmailCode(id) {
  try { db.prepare('DELETE FROM email_codes WHERE id = ?').run(id); } catch { /* ignore */ }
}

/**
 * 校验并消费验证码：成功返回 true；失败抛出带 status=400 的错误。
 * userId 为 null 用于注册；重置密码传对应 user.id；更换邮箱传当前登录用户 id。
 */
export function verifyEmailCode({ email, purpose, code, userId = null }) {
  const now = Date.now();
  const row = userId == null
    ? db.prepare(
      'SELECT * FROM email_codes WHERE email = ? AND purpose = ? AND user_id IS NULL AND consumed_at IS NULL ORDER BY id DESC LIMIT 1',
    ).get(email, purpose)
    : db.prepare(
      'SELECT * FROM email_codes WHERE email = ? AND purpose = ? AND user_id = ? AND consumed_at IS NULL ORDER BY id DESC LIMIT 1',
    ).get(email, purpose, userId);

  if (!row) throw codeError('验证码不正确或已过期，请重新获取');
  if (row.expires_at <= now) {
    db.prepare('UPDATE email_codes SET consumed_at = ? WHERE id = ?').run(now, row.id);
    throw codeError('验证码已过期，请重新获取');
  }
  if (row.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
    db.prepare('UPDATE email_codes SET consumed_at = ? WHERE id = ?').run(now, row.id);
    throw codeError('验证码错误次数过多，请重新获取');
  }
  const input = String(code ?? '').trim();
  if (!/^\d{6}$/.test(input) || !safeEqualHex(hashCode(email, purpose, input), row.code_hash)) {
    db.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    throw codeError('验证码不正确，请检查后重试');
  }
  const used = db.prepare('UPDATE email_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL').run(now, row.id);
  if (Number(used.changes) !== 1) throw codeError('验证码已使用，请重新获取');
  return true;
}

/* ----------------------------- SMTP 发送 ----------------------------- */

const PURPOSE_META = {
  register: { title: '注册账号', action: '注册漫迹账号' },
  reset: { title: '重置密码', action: '重置漫迹账号密码' },
  bind: { title: '更换邮箱', action: '更换漫迹登录邮箱' },
};

let transporter = null;

function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpSecure,
      auth: { user: config.smtpUser, pass: config.smtpPass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
  }
  return transporter;
}

/** 验证 SMTP 配置是否可连接、可登录（供部署自检脚本调用） */
export async function verifyEmailTransport() {
  if (!config.emailEnabled) throw new Error('邮件服务未配置（SMTP_HOST / SMTP_USER / SMTP_PASS / SMTP_FROM）');
  await getTransporter().verify();
  return true;
}

function buildMail({ to, code, purpose }) {
  const meta = PURPOSE_META[purpose] || { title: '邮箱验证', action: '完成邮箱验证' };
  const subject = `【漫迹】${meta.title}验证码 ${code}`;
  const text = [
    `你好，`,
    ``,
    `你正在${meta.action}，验证码是：${code}`,
    `验证码 10 分钟内有效，且只能使用一次。`,
    `如果这不是你本人的操作，请忽略这封邮件，你的账号不会受到影响。`,
    ``,
    `— 漫迹 · 把走过的路，留在地图上`,
  ].join('\n');
  const html = `
  <div style="max-width:520px;margin:0 auto;padding:24px;background:#fbf5ea;border-radius:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#2b2118;">
    <div style="font-size:13px;letter-spacing:3px;color:#b2483a;font-weight:700;">MANJI · 漫迹</div>
    <h2 style="margin:8px 0 16px;font-size:22px;color:#2b2118;">${meta.title}验证码</h2>
    <p style="margin:0 0 14px;font-size:14px;line-height:1.8;color:#5b4c3d;">你正在${meta.action}，请在页面中输入下面的 6 位验证码：</p>
    <div style="margin:18px 0;padding:16px 0;text-align:center;background:#ffffff;border:1px dashed #d8c7b2;border-radius:12px;font-size:32px;font-weight:700;letter-spacing:10px;color:#2b2118;">${code}</div>
    <p style="margin:0 0 10px;font-size:13px;line-height:1.7;color:#8a7b6b;">验证码 <b style="color:#2b2118;">10 分钟</b>内有效，且只能使用一次；请勿转发给他人。</p>
    <p style="margin:0;font-size:13px;line-height:1.7;color:#8a7b6b;">如果这不是你本人的操作，请忽略这封邮件，你的账号不会受到影响。</p>
    <p style="margin:20px 0 0;padding-top:14px;border-top:1px solid #eadfce;font-size:12px;color:#a29484;">漫迹 · 把走过的路，留在地图上</p>
  </div>`;
  return { subject, text, html };
}

export async function sendVerificationEmail({ to, code, purpose }) {
  if (config.emailTestSink) {
    // 自动化测试专用：只写入本地文件，不真正发信
    fs.mkdirSync(path.dirname(config.emailTestSink), { recursive: true });
    fs.appendFileSync(config.emailTestSink, `${JSON.stringify({ email: to, purpose, code, at: Date.now() })}\n`);
    return { messageId: 'test-sink' };
  }
  if (!config.emailEnabled) throw new Error('邮件服务未配置');
  const mail = buildMail({ to, code, purpose });
  return getTransporter().sendMail({
    from: { name: config.smtpFromName, address: config.smtpFrom },
    to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
  });
}
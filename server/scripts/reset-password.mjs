// 管理员兜底：在服务器 / 本地命令行直接重置某个网页账号的密码
// 用法（在 server 目录下执行）：
//   node --disable-warning=ExperimentalWarning scripts/reset-password.mjs <注册邮箱> <新密码>
// 可选参数：
//   --data-dir=<路径>    指定数据目录（默认使用 .env 的 DATA_DIR 或 server/data）
// 重置后 token_version 递增，该账号在其他设备上的旧登录会立即失效。
import path from 'node:path';

const args = process.argv.slice(2);
const dataArg = args.find((a) => a.startsWith('--data-dir='));
if (dataArg) process.env.DATA_DIR = path.resolve(dataArg.slice('--data-dir='.length));
const positional = args.filter((a) => !a.startsWith('--'));
const [identifier, newPassword] = positional;

if (!identifier || !newPassword || newPassword.length < 6 || newPassword.length > 72) {
  console.error('用法：node --disable-warning=ExperimentalWarning scripts/reset-password.mjs <注册邮箱> <新密码(6-72位)> [--data-dir=路径]');
  process.exit(1);
}

const { db, nowIso } = await import('../src/db.js');
const { hashPassword } = await import('../src/auth.js');

const email = identifier.trim().toLowerCase();
const row = db.prepare("SELECT id, username, email FROM users WHERE email != '' AND email = ?").get(email);
if (!row) {
  console.error(`邮箱为「${identifier}」的账号不存在`);
  process.exit(1);
}

db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?')
  .run(await hashPassword(newPassword), row.id);
console.log(`已重置用户「${row.email || row.username}」的密码（${nowIso()}），该账号在所有设备上的旧登录均已失效。`);
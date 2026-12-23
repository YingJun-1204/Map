// SMTP 邮件配置自检脚本
// 用法（在 server 目录下执行）：
//   node --disable-warning=ExperimentalWarning scripts/email-check.mjs
//   node --disable-warning=ExperimentalWarning scripts/email-check.mjs --to=你的邮箱@163.com
// 只验证连接与登录；带 --to 时额外发送一封测试邮件（验证码 123456，仅测试文本，不会写入数据库）。
const args = process.argv.slice(2);
const toArg = args.find((a) => a.startsWith('--to='));
const to = toArg ? toArg.slice('--to='.length).trim() : '';

const { config } = await import('../src/config.js');
if (!config.emailEnabled) {
  console.error('邮件服务未配置：请检查 SMTP_HOST / SMTP_USER / SMTP_PASS / SMTP_FROM（桌面本地版强制关闭）。');
  process.exit(1);
}
const { verifyEmailTransport, sendVerificationEmail } = await import('../src/email.js');

console.log(`SMTP: ${config.smtpHost}:${config.smtpPort} secure=${config.smtpSecure} from=${config.smtpFromName} <${config.smtpFrom}>`);
try {
  await verifyEmailTransport();
  console.log('SMTP 连接与登录验证成功');
} catch (err) {
  console.error('SMTP 验证失败：', err?.message || err);
  process.exit(1);
}

if (to) {
  try {
    const info = await sendVerificationEmail({ to, code: '123456', purpose: 'test' });
    console.log(`测试邮件已发送到 ${to}（messageId: ${info?.messageId || '-'}）`);
  } catch (err) {
    console.error('测试邮件发送失败：', err?.message || err);
    process.exit(1);
  }
}
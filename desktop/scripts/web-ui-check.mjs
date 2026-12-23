// 网页版邮箱流程 UI 冒烟测试：启动隔离的临时 Web 服务（EMAIL_TEST_SINK 不发真信）+ Electron 浏览器，通过 CDP 操作界面
// 覆盖：邮箱注册（验证码/冷却）→ 登录 → 账号与安全（更换邮箱）→ 退出 → 邮箱找回密码并自动登录
// 使用临时 DATA_DIR / UPLOADS_DIR，不影响本地开发数据与线上数据。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootDir = path.resolve(desktopDir, '..');
const serverDir = path.join(rootDir, 'server');
const shotsDir = path.join(desktopDir, 'screenshots');
fs.mkdirSync(shotsDir, { recursive: true });

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manji-web-ui-'));
const dataDir = path.join(tmpDir, 'data');
const uploadsDir = path.join(tmpDir, 'uploads');
const sinkFile = path.join(tmpDir, 'codes.log');
const profileDir = path.join(tmpDir, 'profile');
const webMain = path.join(tmpDir, 'web-main.cjs');
const PORT = 3101;
const DEBUG_PORT = 9412;
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(uploadsDir, { recursive: true });
fs.writeFileSync(webMain, `
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
app.commandLine.appendSwitch('remote-debugging-port', '${DEBUG_PORT}');
app.setPath('userData', ${JSON.stringify(profileDir)});
app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 1280, height: 900, show: true, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
  win.loadURL(${JSON.stringify(BASE)});
});
app.on('window-all-closed', () => app.quit());
`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (name) => console.log(`✓ ${name}`);

const serverEnv = {
  ...process.env,
  PORT: String(PORT),
  HOST: '127.0.0.1',
  DATA_DIR: dataDir,
  UPLOADS_DIR: uploadsDir,
  SMTP_HOST: 'localhost', SMTP_USER: 'test@example.com', SMTP_PASS: 'test-only',
  EMAIL_TEST_SINK: sinkFile,
  EMAIL_TEST_COOLDOWN_MS: '1200',
};
delete serverEnv.ALLOW_KEY_SETTINGS;
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.js'], {
  cwd: serverDir, env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

let browser = null;
let ws = null;
let errors = [];

async function readCode(email, purpose) {
  for (let i = 0; i < 20; i += 1) {
    try {
      const lines = fs.readFileSync(sinkFile, 'utf8').split('\n').filter(Boolean);
      for (let j = lines.length - 1; j >= 0; j -= 1) {
        try {
          const row = JSON.parse(lines[j]);
          if (row.email === email && row.purpose === purpose) return row.code || '';
        } catch { /* ignore */ }
      }
    } catch { /* 文件可能还没写入 */ }
    await sleep(150);
  }
  return '';
}

try {
  // 等待临时 Web 服务就绪
  let healthy = false;
  for (let i = 0; i < 60 && !healthy; i += 1) {
    await sleep(250);
    try {
      const r = await fetch(`${BASE}/api/health`).then((r) => r.json());
      healthy = r.ok === true;
    } catch { /* 启动中 */ }
  }
  if (!healthy) throw new Error(`临时 Web 服务未就绪。日志：\n${serverLog.slice(-1200)}`);

  browser = spawn(electronPath, [webMain], { cwd: tmpDir, stdio: ['ignore', 'pipe', 'pipe'] });
  let browserLog = '';
  browser.stdout.on('data', (d) => { browserLog += d.toString(); });
  browser.stderr.on('data', (d) => { browserLog += d.toString(); });

  let target = null;
  for (let i = 0; i < 120 && !target; i += 1) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.url.startsWith(BASE));
    } catch { /* 还没起来 */ }
  }
  if (!target) throw new Error(`Electron 页面未就绪。日志：\n${browserLog.slice(-1500)}`);

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.exception?.description || 'exception');
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error');
    return r.result.value;
  };
  const waitFor = async (expression, timeout = 15000, label = expression) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try { if (await evaluate(expression)) return true; } catch { /* 页面可能还在跳转 */ }
      await sleep(200);
    }
    const info = await evaluate("({visibility:document.visibilityState, toast:document.querySelector('.toast')?.outerHTML})");
    throw new Error(`等待超时: ${label} (${JSON.stringify(info)})`);
  };
  const screenshot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(r.data, 'base64'));
  };
  const setInput = (selector, value, index = 0) => evaluate(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) throw new Error('input not found: ' + ${JSON.stringify(selector)} + '[' + ${index} + ']');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const clickText = (selector, text) => evaluate(`(() => {
    const btn = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)});
    if (!btn) throw new Error('button not found: ' + ${JSON.stringify(text)});
    btn.click();
    return true;
  })()`);

  await send('Runtime.enable');
  await send('Page.enable');
  await waitFor("document.readyState === 'complete' && !!document.querySelector('.brand-seal')", 20000, '页面加载');
  await waitFor("!!document.querySelector('.nav-login')", 10000, '未登录状态');

  const stamp = Date.now().toString(36).slice(-7);
  const emailA = `uitest${stamp}@gmail.com`;
  const emailB = `uitest${stamp}b@example.com`;
  const PWD1 = 'uiPass123';
  const PWD2 = 'uiPass456';

  // 1. 登录弹窗：网页版显示邮箱输入
  await evaluate("document.querySelector('.nav-login').click()");
  await waitFor("!!document.querySelector('.auth-card')", 5000, '登录弹窗');
  const loginInfo = await evaluate(`(() => {
    const card = document.querySelector('.auth-card');
    return {
      labels: [...card.querySelectorAll('.field-label')].map((el) => el.textContent.trim()),
      placeholder: card.querySelector('input[autocomplete="username"]')?.placeholder || '',
      tabs: [...card.querySelectorAll('.auth-tabs button')].map((b) => b.textContent.trim()),
      hasForgot: !!card.querySelector('.auth-forgot'),
    };
  })()`);
  if (!loginInfo.labels.includes('邮箱') || loginInfo.placeholder.includes('老账号') || !loginInfo.placeholder.includes('邮箱') || !loginInfo.hasForgot) {
    throw new Error(`网页版登录表单异常: ${JSON.stringify(loginInfo)}`);
  }
  const suffix = () => evaluate("document.querySelector('.email-row select').value");
  if (await suffix() !== 'qq.com') throw new Error('默认邮箱应为 QQ 邮箱');
  await setInput('.auth-card .email-input', 'yingzhengyu1204@gmail.com');
  if (await suffix() !== 'gmail.com' || await evaluate("document.querySelector('.email-input').value") !== 'yingzhengyu1204') throw new Error('完整邮箱拆分失败');
  step('默认 QQ 邮箱，粘贴完整 Gmail 自动拆分');
  await sleep(400);
  await screenshot('web-email-login.png');

  // 2. 注册：邮箱 + 验证码 + 密码
  await clickText('.auth-tabs button', '注册');
  await waitFor("!!document.querySelector('.auth-card .email-input') && !!document.querySelector('.auth-card .code-btn')", 5000, '注册表单');
  const registerText = await evaluate("document.querySelector('.auth-card').innerText || ''");
  if (!registerText.includes('邮箱验证码') || !registerText.includes('获取验证码') || registerText.includes('恢复码')) {
    throw new Error(`注册表单内容异常: ${registerText.slice(0, 220)}`);
  }
  await setInput('.auth-card .email-input', 'a'.repeat(65));
  await evaluate("document.querySelector('.auth-card .code-btn').click()");
  await waitFor("!!document.querySelector('.auth-card .form-error')?.textContent.includes('64')", 3000, '邮箱前缀长度');
  await setInput('.auth-card .email-input', emailA.split('@')[0]);
  await evaluate("(() => { const el = document.querySelector('.email-row select'); el.value='gmail.com'; el.dispatchEvent(new Event('change')); })()");
  await evaluate("document.querySelector('.auth-card .code-btn').click()");
  await waitFor("!!document.querySelector('.auth-card .auth-code-hint')", 8000, '注册验证码已发送提示');
  const codeHint = await evaluate("document.querySelector('.auth-card .auth-code-hint')?.textContent || ''");
  const codeBtn = await evaluate("(() => { const b = document.querySelector('.auth-card .code-btn'); return { text: b?.textContent?.trim() || '', disabled: !!b?.disabled }; })()");
  if (!codeHint.includes(emailA) || !codeBtn.disabled || !codeBtn.text.includes('s 后重发')) {
    throw new Error(`验证码发送状态异常: ${JSON.stringify({ codeHint, codeBtn })}`);
  }
  const codeA = await readCode(emailA, 'register');
  if (!/^\d{6}$/.test(codeA)) throw new Error(`未从测试发信文件读到注册验证码: ${codeA}`);
  await sleep(350);
  await screenshot('web-email-register.png');
  step('注册表单：发送验证码后提示送达邮箱，按钮进入 60 秒倒计时');

  await setInput('.auth-card input[autocomplete="one-time-code"]', codeA);
  await setInput('.auth-card input[autocomplete="new-password"]', PWD1, 0);
  await setInput('.auth-card input[autocomplete="new-password"]', PWD1, 1);
  await evaluate("document.querySelector('.auth-submit').click()");
  await waitFor("!document.querySelector('.auth-card') && !!document.querySelector('.avatar-btn')", 12000, '邮箱注册后登录');
  const avatarTitle = await evaluate("document.querySelector('.avatar-btn')?.title || ''");
  if (avatarTitle !== emailA) throw new Error(`注册后头像 title 异常: ${avatarTitle}`);
  step(`邮箱注册成功并自动登录：${emailA}`);
  await waitFor("!document.querySelector('.toast')", 12000, '注册提示消失');

  // 3. 账号与安全：显示当前登录邮箱，可更换邮箱
  await evaluate("document.querySelector('.avatar-btn').click()");
  await waitFor("!!document.querySelector('.um-security')", 5000, '用户菜单');
  const menuText = await evaluate("document.querySelector('.user-menu')?.innerText || ''");
  if (!menuText.includes(emailA) || !menuText.includes('账号与安全')) throw new Error(`用户菜单异常: ${menuText.slice(0, 200)}`);
  await evaluate("document.querySelector('.um-security').click()");
  await waitFor("!!document.querySelector('.account-security-card .as-status.ok')", 8000, '账号与安全弹窗');
  const secText = await evaluate("document.querySelector('.account-security-card')?.innerText || ''");
  if (!secText.includes('登录邮箱') || !secText.includes(emailA) || !secText.includes('更换邮箱') || secText.includes('恢复码')) {
    throw new Error(`账号与安全弹窗内容异常: ${secText.slice(0, 260)}`);
  }
  await sleep(350);
  await screenshot('web-account-security.png');
  await evaluate("document.querySelector('.as-email-toggle').click()");
  await waitFor("!!document.querySelector('.as-email-form')", 5000, '更换邮箱表单');
  await setInput('.as-email-form .email-input', emailB);
  if (await suffix() !== '') throw new Error('自定义邮箱应保留完整地址');
  await evaluate("document.querySelector('.as-email-form .code-btn').click()");
  await waitFor("!!document.querySelector('.as-email-form .auth-code-hint')", 8000, '更换邮箱验证码提示');
  const codeB = await readCode(emailB, 'bind');
  if (!/^\d{6}$/.test(codeB)) throw new Error(`未读到更换邮箱验证码: ${codeB}`);
  await setInput('.as-email-form input[autocomplete="one-time-code"]', codeB);
  await evaluate("document.querySelector('.as-save-email').click()");
  await waitFor(`!document.querySelector('.as-email-form') && (document.querySelector('.account-security-card .as-status.ok')?.innerText || '').includes(${JSON.stringify(emailB)})`, 10000, '更换邮箱成功');
  await evaluate("document.querySelector('.as-done-btn').click()");
  await waitFor("!document.querySelector('.account-security-card')", 4000, '关闭账号与安全');
  await evaluate("document.querySelector('.avatar-btn').click()");
  await waitFor("!!document.querySelector('.user-menu')", 4000, '再次打开用户菜单');
  const newMenuName = await evaluate("document.querySelector('.user-menu .um-name')?.textContent?.trim() || ''");
  if (newMenuName !== emailB) throw new Error(`更换邮箱后用户名未同步更新: ${newMenuName}`);
  step(`账号与安全：更换登录邮箱为 ${emailB}，退出前用户名同步更新`);

  // 4. 退出登录 → 邮箱验证码找回密码
  await evaluate("document.querySelector('.um-logout').click()");
  await waitFor("!document.querySelector('.avatar-btn') && !!document.querySelector('.nav-login')", 6000, '退出登录');
  await evaluate("document.querySelector('.nav-login').click()");
  await waitFor("!!document.querySelector('.auth-card .auth-forgot')", 5000, '登录弹窗');
  await evaluate("document.querySelector('.auth-card .auth-forgot').click()");
  await waitFor("!!document.querySelector('.auth-card .email-input') && !!document.querySelector('.auth-card .code-btn')", 5000, '找回密码表单');
  const resetText = await evaluate("document.querySelector('.auth-card')?.innerText || ''");
  if (!resetText.includes('通过邮箱验证码找回密码') || !resetText.includes('注册邮箱') || resetText.includes('恢复码') || resetText.includes('本机')) {
    throw new Error(`找回密码表单内容异常: ${resetText.slice(0, 240)}`);
  }
  await waitFor("!document.querySelector('.toast')", 12000, '退出/更换邮箱提示消失');
  await sleep(350);
  await screenshot('web-email-reset.png');
  await sleep(1400); // 等测试环境的邮箱冷却（1200ms）结束
  await setInput('.auth-card .email-input', emailB);
  await evaluate("document.querySelector('.auth-card .code-btn').click()");
  await waitFor("!!document.querySelector('.auth-card .auth-code-hint')", 8000, '重置验证码已发送提示');
  const codeReset = await readCode(emailB, 'reset');
  if (!/^\d{6}$/.test(codeReset)) throw new Error(`未读到找回密码验证码: ${codeReset}`);
  await setInput('.auth-card input[autocomplete="one-time-code"]', codeReset);
  await setInput('.auth-card input[autocomplete="new-password"]', PWD2, 0);
  await setInput('.auth-card input[autocomplete="new-password"]', PWD2, 1);
  await evaluate("document.querySelector('.auth-submit').click()");
  await waitFor("!document.querySelector('.auth-card') && !!document.querySelector('.avatar-btn')", 12000, '邮箱重置后自动登录');
  const me = await evaluate("fetch('/api/auth/me').then(r => r.json())");
  if (me?.user?.email !== emailB || me?.user?.username !== emailB) throw new Error(`重置后登录态异常: ${JSON.stringify(me)}`);
  await sleep(600);
  await screenshot('web-home-after-reset.png');
  step('邮箱找回密码：验证码重置成功并自动登录（无恢复码弹窗）');

  for (const [login, password] of [[emailB, PWD2], ['demo', 'demo']]) {
    await evaluate("document.querySelector('.avatar-btn').click()");
    await waitFor("!!document.querySelector('.um-logout')");
    await evaluate("document.querySelector('.um-logout').click()");
    await waitFor("!!document.querySelector('.nav-login')");
    await evaluate("document.querySelector('.nav-login').click()");
    await waitFor("!!document.querySelector('.auth-card .email-input')");
    await setInput('.auth-card .email-input', login);
    await setInput('.auth-card input[type=password]', password);
    await evaluate("document.querySelector('.auth-submit').click()");
    await waitFor("!!document.querySelector('.avatar-btn')", 8000, '重新登录');
    const title = await evaluate("document.querySelector('.avatar-btn').title");
    if (title !== (login === 'demo' ? '体验账号 demo' : login)) throw new Error('登录身份不匹配');
  }
  step('自定义邮箱密码登录和 demo 体验登录');

  if (errors.length) throw new Error(`页面出现异常: ${errors.join(' | ')}`);
  console.log('\n网页版邮箱流程 UI 冒烟测试全部通过 ✅');
} catch (err) {
  console.error('\n❌ 网页版 UI 冒烟测试失败:', err?.message || err);
  if (serverLog) console.error('--- server 日志 ---\n' + serverLog.slice(-1500));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  try {
    if (browser?.pid) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
      else browser.kill();
    }
  } catch { /* ignore */ }
  try { server.kill(); } catch { /* ignore */ }
  await sleep(600);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
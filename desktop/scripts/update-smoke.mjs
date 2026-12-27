// 自动更新链路测试（只验证「发现新版本 → 下载 → 校验完成 → 页面提示」，不执行安装）：
// 用一个旧的打包版本（已解包目录的 exe）启动，等待它从线上 latest.yml 检测并下载新版本。
// 用法：
//   $env:MANJI_UPDATE_TEST_EXE = "C:\path\to\1.0.1\漫迹.exe"
//   $env:MANJI_UPDATE_EXPECT_VERSION = "1.0.2"
//   node scripts/update-smoke.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.env.MANJI_UPDATE_TEST_EXE || '';
const expectVersion = process.env.MANJI_UPDATE_EXPECT_VERSION || '';
const debugPort = Number(process.env.MANJI_UPDATE_TEST_PORT || 9413);
if (!exe || !expectVersion) throw new Error('需要设置 MANJI_UPDATE_TEST_EXE 与 MANJI_UPDATE_EXPECT_VERSION');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manji-update-smoke-'));
const shotsDir = path.join(desktopDir, 'screenshots');
fs.mkdirSync(shotsDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const childEnv = { ...process.env, MANJI_TEST_NO_TRAY: '1', MANJI_DEBUG_PORT: String(debugPort), MANJI_DATA_DIR: dataDir, MANJI_DEVTOOLS: '' };
delete childEnv.MANJI_DISABLE_UPDATE;
const child = spawn(exe, [], { cwd: path.dirname(exe), env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
child.stdout.on('data', (d) => { logs += d.toString(); });
child.stderr.on('data', (d) => { logs += d.toString(); });

let ws;
let seq = 0;
const pending = new Map();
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

try {
  let target = null;
  for (let i = 0; i < 120 && !target; i += 1) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:'));
    } catch { /* not ready */ }
  }
  if (!target) throw new Error(`更新测试用的旧版本窗口未就绪:\n${logs.slice(-1200)}`);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  };

  // 等待旧版本完成自检并进入下载/下载完成状态
  let lastKey = '';
  let state = null;
  // 首次自动更新没有旧安装包缓存时会整包下载（约 108MB），服务器出网带宽有限时要留足时间
  const deadline = Date.now() + 420_000;
  while (Date.now() < deadline) {
    state = await evaluate("window.manjiDesktop?.updates ? window.manjiDesktop.updates.getState() : null").catch(() => null);
    if (state) {
      const key = `${state.status}:${state.percent}:${state.version}:${state.error}`;
      if (key !== lastKey) {
        lastKey = key;
        console.log(`  [update] status=${state.status} version=${state.version || '-'} percent=${state.percent || 0} enabled=${state.enabled}${state.error ? ` error=${state.error}` : ''}`);
      }
      if (state.status === 'downloaded' && state.version === expectVersion) break;
      if (state.status === 'error') throw new Error(`更新检查/下载报错: ${state.error}`);
    }
    await sleep(1500);
  }
  if (!state || state.status !== 'downloaded' || state.version !== expectVersion) {
    throw new Error(`等待新版本 ${expectVersion} 下载完成超时，最后状态: ${JSON.stringify(state)}`);
  }
  console.log(`✓ 旧版本 ${state.currentVersion} 检测到新版本 ${state.version} 并完成下载（校验通过）`);

  // 页面应出现「新版本已就绪 / 重启并更新」提示条
  let banner = '';
  for (let i = 0; i < 20; i += 1) {
    banner = await evaluate("document.querySelector('.update-ready')?.innerText || ''");
    if (banner) break;
    await sleep(300);
  }
  if (!banner.includes(expectVersion) && !banner.includes('新版本')) throw new Error(`页面未出现更新提示: ${banner}`);
  if (!/重启并更新/.test(banner)) throw new Error(`更新提示缺少重启按钮: ${banner}`);
  await sleep(400);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const shotPath = path.join(shotsDir, 'desktop-update-ready.png');
  fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
  console.log(`✓ 页面提示条正常: ${banner.replace(/\s+/g, ' ')}`);
  console.log(`✓ 截图已保存: ${shotPath}`);

  // 新版界面：设置弹窗内也应展示当前版本、目标版本与「重启并更新」按钮（旧版本没有设置入口时跳过）
  if (await evaluate("!!document.querySelector('.settings-btn')")) {
    await evaluate("document.querySelector('.settings-btn').click()");
    let settingsText = '';
    for (let i = 0; i < 20; i += 1) {
      settingsText = await evaluate("document.querySelector('.settings-card')?.innerText || ''");
      if (settingsText) break;
      await sleep(250);
    }
    if (!settingsText.includes(`v${state.currentVersion}`) || !settingsText.includes(`v${expectVersion}`)) {
      throw new Error(`设置弹窗版本信息异常: ${settingsText.slice(0, 250)}`);
    }
    const installBtn = await evaluate("document.querySelector('.settings-card .su-install')?.textContent?.trim() || ''");
    if (!installBtn.includes('重启并更新')) throw new Error(`设置弹窗缺少「重启并更新」按钮: ${installBtn}`);
    await sleep(300);
    const settingsShot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shotsDir, 'desktop-settings-update.png'), Buffer.from(settingsShot.data, 'base64'));
    console.log('✓ 设置弹窗显示当前版本、新版本与「重启并更新」按钮');
  } else {
    console.log('· 旧版本界面没有设置入口，跳过设置弹窗校验');
  }

  // 测试「手动检查更新」：此时已下载完成，按钮应禁用且不重复触发
  const menuState = await evaluate("window.manjiDesktop.updates.check()");
  if (menuState?.status !== 'downloaded') throw new Error(`重复检查不应改变已下载状态: ${JSON.stringify(menuState)}`);
  console.log('✓ 已下载状态下重复检查不会重置状态');

  if (logs.includes('Error occurred in handler')) throw new Error(`主进程 IPC 出现异常日志:\n${logs.slice(-800)}`);
  console.log('\n自动更新链路测试通过 ✅');
} catch (err) {
  console.error('\n自动更新链路测试失败 ❌', err?.message || err);
  if (logs) console.error('--- 应用日志 ---\n' + logs.slice(-1500));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill();
  } catch { /* ignore */ }
  await sleep(600);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
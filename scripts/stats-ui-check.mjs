// 统计口径界面检查：隔离临时服务 + 无头 Edge
// 场景：演示账号 11 站 + 新增合肥 2 站（城市）、池州 1 站（城市）、南京 2 站（1 城市 + 1 美食）
// 验证：到访城市按城市去重 = 14；按类型「城市打卡」按足迹条数 = 6（不再把分类名显示成易混淆的“城市”）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.MANJI_SHOTS_DIR || path.join(root, 'docs', 'screenshots');
fs.mkdirSync(shots, { recursive: true });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manji-stats-ui-'));
const dataDir = path.join(tmp, 'data');
const uploadsDir = path.join(tmp, 'uploads');
const PORT = 3104;
const DEBUG_PORT = 9336;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (label, obj) => console.log(`  ${label}: ${JSON.stringify(obj)}`);

const env = {
  ...process.env,
  PORT: String(PORT),
  HOST: '127.0.0.1',
  DATA_DIR: dataDir,
  UPLOADS_DIR: uploadsDir,
  EMAIL_TEST_SINK: path.join(tmp, 'sink.log'),
};
delete env.ALLOW_KEY_SETTINGS;

const seeded = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/seed.js'], {
  cwd: path.join(root, 'server'), env, encoding: 'utf8',
});
if (seeded.status !== 0) {
  console.error(seeded.stdout, seeded.stderr);
  process.exit(1);
}

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.js'], {
  cwd: path.join(root, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

let browser;
try {
  let healthy = false;
  for (let i = 0; i < 60 && !healthy; i += 1) {
    await sleep(250);
    try {
      const r = await fetch(`${BASE}/api/health`).then((x) => x.json());
      healthy = r.ok === true;
    } catch { /* 启动中 */ }
  }
  if (!healthy) throw new Error(`临时服务未就绪：${serverLog.slice(-1000)}`);

  browser = await launchBrowser({ width: 1440, height: 900, port: DEBUG_PORT });
  await browser.navigate(`${BASE}/`);
  await browser.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  const login = await browser.eval("fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'demo@example.com',password:'demo1234'})}).then(r=>r.json())");
  if (!login?.user) throw new Error('演示账号登录失败');

  // 复现测试账号数据：合肥 2 条（城市）、池州 1 条（城市）、南京 2 条（1 条城市 + 1 条美食）
  const added = await browser.eval(`(async () => {
    const rows = [
      { title: '合肥', address: '安徽省合肥市瑶海区磨店街道', city: '合肥市', province: '安徽省', lat: 31.917, lng: 117.356, category: '城市', visitDate: '2026-12-23' },
      { title: '合肥', address: '安徽省合肥市', city: '合肥市', province: '安徽省', lat: 31.6054, lng: 117.3163, category: '城市', visitDate: '2026-12-23' },
      { title: '池州', address: '安徽省池州市', city: '池州市', province: '安徽省', lat: 30.6626, lng: 117.5043, category: '城市', visitDate: '2026-12-23' },
      { title: '南京', address: '江苏省南京市', city: '南京市', province: '江苏省', lat: 32.0192, lng: 118.769, category: '城市', visitDate: '2026-12-23' },
      { title: '南京', address: '江苏省南京市面店', city: '南京市', province: '江苏省', lat: 31.9924, lng: 118.7447, category: '美食', visitDate: '2026-12-23' },
    ];
    let ok = 0;
    for (const row of rows) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(row)) fd.append(k, String(v));
      const res = await fetch('/api/footprints', { method: 'POST', body: fd });
      if (res.ok) ok += 1;
    }
    return ok;
  })()`);
  log('新增足迹', added);
  if (added !== 5) throw new Error(`新增测试足迹失败: ${added}`);

  await browser.reload();
  await browser.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 15000);
  await sleep(800);
  await browser.eval("(() => { [...document.querySelectorAll('.top-actions .nav-btn')].find((b) => b.textContent.includes('统计')).click(); return true; })()");
  await browser.waitFor("!!document.querySelector('.stats-card')", 5000);
  await sleep(500);

  const view = await browser.eval(`(() => {
    const card = document.querySelector('.stats-card');
    const tiles = Object.fromEntries([...card.querySelectorAll('.stat-tile')].map((t) => [t.querySelector('.stat-label')?.textContent.trim(), t.querySelector('.stat-num')?.textContent.trim()]));
    const title = card.querySelectorAll('.chart-title')[1]?.textContent?.replace(/\\s+/g, ' ').trim();
    const cats = Object.fromEntries([...card.querySelectorAll('.cat-row')].map((r) => [r.querySelector('.cat-row-name')?.textContent?.replace(/\\s+/g, ' ').trim(), r.querySelector('.cat-row-val')?.textContent?.trim()]));
    return { tiles, title, cats };
  })()`);
  log('统计结果', view);
  if (view.tiles['足迹总数'] !== '16' || view.tiles['到访城市'] !== '14' || view.tiles['到访省份'] !== '11' || view.tiles['照片'] !== '6') {
    throw new Error(`统计卡片数值异常: ${JSON.stringify(view.tiles)}`);
  }
  if (!view.title?.startsWith('按类型 按足迹条数统计')) throw new Error(`按类型说明缺失: ${view.title}`);
  if (view.cats['🏙️ 城市打卡'] !== '6' || view.cats['🍜 美食'] !== '2' || view.cats['⛰️ 自然'] !== '6' || view.cats['🏛️ 人文'] !== '2') {
    throw new Error(`按类型统计异常: ${JSON.stringify(view.cats)}`);
  }
  await browser.screenshot(path.join(shots, '21-stats-fixed.png'));

  if (await browser.eval("performance.getEntriesByType('resource').some(e => /GlobeBadge-/.test(e.name))")) {
    throw new Error('统计首页不应加载地球渲染器');
  }
  await browser.click('.medal-entry');
  await browser.waitFor("document.querySelector('.gb-canvas')?.dataset.globeRenderer");
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(500);
  const badge = await browser.eval(`(() => {
    const c = document.querySelector('.gb-canvas');
    return { renderer: c.dataset.globeRenderer, width: c.width, height: c.height };
  })()`);
  if (!badge.width || !badge.height) throw new Error('徽章未绘制');
  await browser.screenshot(path.join(shots, 'p1-badge.png'));
  await browser.click('.stats-card [title="关闭"]');
  await browser.waitFor("!document.querySelector('.gb-canvas')");
  console.log('✓ 按需加载足迹徽章并关闭 ' + badge.renderer);
  if (browser.errors.length) throw new Error(`页面控制台错误: ${browser.errors.join('; ')}`);
  console.log('✓ 统计口径通过：到访城市按城市去重；按类型按足迹条数，分类「城市打卡」与城市数不再混淆');
} finally {
  if (browser) await browser.close();
  server.kill();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true });
}

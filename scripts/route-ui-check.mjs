// 连线选择界面自动化检查：隔离临时服务 + 无头 Edge
// 覆盖：打开连线设置 → 清空后勾选两站并保存 → 地图连线更新 → 详情面板快捷移出连线 → 编辑表单重新加入连线
// 运行：node scripts/route-ui-check.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.MANJI_SHOTS_DIR || path.join(root, 'docs', 'screenshots');
fs.mkdirSync(shots, { recursive: true });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manji-route-ui-'));
const dataDir = path.join(tmp, 'data');
const uploadsDir = path.join(tmp, 'uploads');
const PORT = 3103;
const DEBUG_PORT = 9335;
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
  await browser.reload();
  await browser.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 15000);
  await browser.waitFor("document.querySelector('.fab')", 8000);
  await sleep(900);

  if (await browser.eval("!!document.querySelector('canvas.map-route,.route-main.active,.route-play')")) {
    throw new Error('首次登录不应显示连线');
  }
  await browser.click('.route-main');
  await browser.waitFor("document.querySelector('canvas.map-route')?.style.visibility === 'visible'");
  await browser.click('.route-main');
  await browser.waitFor("!document.querySelector('canvas.map-route')");
  await browser.click('.route-main');
  await browser.waitFor("document.querySelector('canvas.map-route')?.isConnected");
  console.log('✓ 连线首次关闭，重复开关后仍可正常显示');

  // 1. 初始：全部 11 站参与连线（地图连线已改为独立 Canvas 图层）
  const routeVisible = `(() => {
    const c = document.querySelector('canvas.map-route');
    return !!c && getComputedStyle(c).visibility !== 'hidden' && c.width > 0 && c.height > 0;
  })()`;
  const initial = await browser.eval(`({ badge: document.querySelector('.route-tool .tool-count')?.textContent?.trim(), line: ${routeVisible} })`);
  log('初始连线', initial);
  if (initial.badge !== '11' || !initial.line) throw new Error(`初始连线状态异常: ${JSON.stringify(initial)}`);
  // 聚类中的站点也要计数，避免筛选后残留或重复添加标记。
  await browser.click('.top-actions .nav-btn');
  await browser.waitFor("document.querySelectorAll('.tl-card').length === 11", 5000);
  const visibleCount = `document.querySelectorAll('.fp-pin').length +
    [...document.querySelectorAll('.cluster-badge')].reduce((n, el) => n + Number(el.textContent), 0)`;
  for (const [label, count] of [['美食', 1], ['住宿', 0], ['全部类型', 11]]) {
    await browser.eval(`[...document.querySelectorAll('.f-chip')].find(b => b.textContent.includes('${label}')).click()`);
    await browser.waitFor(`document.querySelectorAll('.tl-card').length === ${count}
      && (${visibleCount}) === ${count} && (${routeVisible}) === ${count >= 2} && !!document.querySelector('.route-play') === ${count >= 2}`, 5000);
  }
  await browser.click('.top-actions .nav-btn');
  await browser.waitFor("!document.querySelector('.timeline-panel')", 5000);
  console.log('✓ 筛选后列表、聚类及连线同步（11 → 1 → 0 → 11）');
  await browser.eval("window.initialLine = document.querySelector('canvas.map-route'); true");

  // 2. 打开连线设置
  await browser.click('.route-tool .tool-cfg:not(.route-play)');
  await browser.waitFor("!!document.querySelector('.route-card')", 5000);
  await sleep(400);
  const modal = await browser.eval("(() => { const c = document.querySelector('.route-card'); return { title: c?.querySelector('h2')?.textContent?.trim(), items: c?.querySelectorAll('.route-item').length, count: c?.querySelector('.route-count')?.textContent?.replace(/\\s+/g,' ').trim(), modeButtons: c?.querySelectorAll('.route-mode').length, legs: c?.querySelectorAll('.route-leg').length }; })()");
  log('连线弹窗', modal);
  if (modal.title !== '选择连线足迹' || modal.items !== 11 || modal.count !== '已选 11 / 11 站' || modal.legs !== 10 || modal.modeButtons !== 40) {
    throw new Error(`连线弹窗异常: ${JSON.stringify(modal)}`);
  }
  await browser.screenshot(path.join(shots, '17-route-modal.png'));

  // 3. 清空 → 只勾选“黄山光明顶”与“西湖断桥残雪”，按日期顺序编号应为 黄山=1、西湖=2
  await browser.eval(`(() => {
    [...document.querySelectorAll('.route-card .route-link')].find((b) => b.textContent.trim() === '清空').click();
    return true;
  })()`);
  await sleep(200);
  await browser.eval(`(() => {
    for (const title of ['黄山光明顶', '西湖断桥残雪']) {
      const item = [...document.querySelectorAll('.route-card .route-item')].find((el) => el.querySelector('.route-info strong')?.textContent.trim() === title);
      if (!item) throw new Error('找不到足迹 ' + title);
      item.querySelector('input').click();
    }
    return true;
  })()`);
  await sleep(300);
  const picked = await browser.eval(`(() => {
    const items = [...document.querySelectorAll('.route-card .route-item.active')].map((el) => ({ title: el.querySelector('.route-info strong')?.textContent.trim(), order: el.querySelector('.route-order')?.textContent.trim() }));
    return { count: document.querySelector('.route-count')?.textContent?.replace(/\\s+/g, ' ').trim(), items };
  })()`);
  log('勾选两站', picked);
  if (picked.count !== '已选 2 / 11 站' || picked.items.length !== 2) throw new Error(`勾选状态异常: ${JSON.stringify(picked)}`);
  const hs = picked.items.find((x) => x.title === '黄山光明顶');
  const xh = picked.items.find((x) => x.title === '西湖断桥残雪');
  if (hs?.order !== '1' || xh?.order !== '2') throw new Error(`连线顺序编号异常: ${JSON.stringify(picked.items)}`);
  const legInfo = await browser.eval(`(() => {
    const leg = document.querySelector('.route-leg');
    const btns = leg ? [...leg.querySelectorAll('.route-mode')] : [];
    return { count: document.querySelectorAll('.route-leg').length, modes: btns.map((b) => b.getAttribute('aria-label')), active: btns.find((b) => b.getAttribute('aria-pressed') === 'true')?.getAttribute('aria-label') };
  })()`);
  log('路段与交通方式', legInfo);
  if (legInfo.count !== 1 || legInfo.modes.length !== 4 || !['飞机', '火车', '自驾', '轮渡'].includes(legInfo.active)) {
    throw new Error(`路段交通方式异常: ${JSON.stringify(legInfo)}`);
  }
  // 手动把这一小段改为轮渡，验证选择会随保存生效
  await browser.eval(`[...document.querySelectorAll('.route-leg .route-mode')].find((b) => b.getAttribute('aria-label') === '轮渡').click()`);
  await sleep(150);
  const manual = await browser.eval("(() => { const b = [...document.querySelectorAll('.route-leg .route-mode')].find((x) => x.getAttribute('aria-pressed') === 'true'); return { mode: b?.getAttribute('aria-label'), manual: b?.classList.contains('auto') === false, tag: document.querySelector('.route-leg-tag')?.textContent?.replace(/\\s+/g,' ').trim() }; })()");
  log('手动指定轮渡', manual);
  if (manual.mode !== '轮渡' || !manual.manual) throw new Error(`手动切换交通方式异常: ${JSON.stringify(manual)}`);
  await browser.screenshot(path.join(shots, '18-route-selected.png'));

  // 4. 保存 → 弹窗关闭、徽标变为 2、Canvas 连线可见、接口仅两站 inRoute 且保留交通方式
  await browser.click('.route-card .modal-foot .primary');
  await browser.waitFor("!document.querySelector('.route-card')", 6000);
  await sleep(900);
  const saved = await browser.eval(`(async () => {
    const list = (await fetch('/api/footprints').then((r) => r.json())).footprints || [];
    const xh = list.find((f) => f.title === '西湖断桥残雪');
    return { badge: document.querySelector('.route-tool .tool-count')?.textContent?.trim(), line: ${routeVisible}, sameCanvas: document.querySelector('canvas.map-route') === window.initialLine, selected: list.filter((f) => f.inRoute).map((f) => f.title).sort(), mode: xh?.routeMode, playBtn: !!document.querySelector('.route-tool .route-play') };
  })()`);
  log('保存后', saved);
  if (!saved.sameCanvas) throw new Error('更改连线时不应重建 Canvas 图层');
  if (saved.badge !== '2' || !saved.line || saved.mode !== 'ferry' || !saved.playBtn || JSON.stringify(saved.selected) !== JSON.stringify(['西湖断桥残雪', '黄山光明顶'])) {
    throw new Error(`批量保存连线异常: ${JSON.stringify(saved)}`);
  }
  // 4b. 播放旅程：启动后按钮进入 active，稍后停止恢复
  await browser.click('.route-tool .route-play');
  await browser.waitFor("document.querySelector('.route-tool .route-play')?.classList.contains('active')", 4000);
  await sleep(650);
  await browser.screenshot(path.join(shots, '18b-route-play.png'));
  await browser.click('.route-tool .route-play');
  await browser.waitFor("!document.querySelector('.route-tool .route-play')?.classList.contains('active')", 4000);
  console.log('✓ 旅程播放按钮与 Canvas 航线正常');

  // 5. 详情面板移出连线：打开足迹册 → 西湖断桥残雪 → 点击「已加入旅行连线」 → 只剩 1 站，连线隐藏
  await browser.click('.top-actions .nav-btn');
  await browser.waitFor("document.querySelector('.timeline-panel')", 5000);
  await browser.eval(`(() => {
    const card = [...document.querySelectorAll('.tl-card')].find((c) => c.textContent.includes('西湖断桥残雪'));
    if (!card) throw new Error('足迹册里找不到西湖断桥残雪');
    card.click();
    return true;
  })()`);
  await browser.waitFor("!!document.querySelector('.detail-panel')", 6000);
  await sleep(700);
  const detailBefore = await browser.eval("({ active: document.querySelector('.detail-route')?.classList.contains('active'), text: document.querySelector('.detail-route')?.textContent?.replace(/\\s+/g,' ').trim() })");
  log('详情连线状态（移出前）', detailBefore);
  if (!detailBefore.active) throw new Error('详情面板应显示已加入连线');
  await browser.click('.detail-route');
  await browser.waitFor("!document.querySelector('.detail-route.active')", 6000);
  await sleep(600);
  const detailAfter = await browser.eval("({ active: document.querySelector('.detail-route')?.classList.contains('active'), text: document.querySelector('.detail-route')?.textContent?.replace(/\\s+/g,' ').trim(), badge: document.querySelector('.route-tool .tool-count')?.textContent?.trim(), line: " + routeVisible + " })");
  log('详情连线状态（移出后）', detailAfter);
  if (detailAfter.active || detailAfter.badge !== '1' || detailAfter.line) throw new Error(`详情移出连线异常: ${JSON.stringify(detailAfter)}`);
  await browser.screenshot(path.join(shots, '19-detail-route.png'));

  // 6. 编辑表单：重新勾选「加入旅行连线」→ 保存 → 徽标恢复 2、折线恢复
  await browser.click('.detail-actions .btn.ghost');
  await browser.waitFor("!!document.querySelector('.form-card')", 5000);
  await sleep(400);
  const formBefore = await browser.eval("({ checked: document.querySelector('.route-toggle input')?.checked, label: document.querySelector('.route-toggle')?.textContent?.replace(/\\s+/g,' ').trim() })");
  log('编辑表单连线开关（修改前）', formBefore);
  if (formBefore.checked !== false) throw new Error('编辑表单应反映未加入连线');
  await browser.eval("(() => { document.querySelector('.route-toggle input').click(); return true; })()");
  await sleep(200);
  await browser.screenshot(path.join(shots, '20-edit-route-check.png'));
  // 模拟另一编辑页先保存。保留当前页的新备注并合入另一页的新地址。
  await browser.setInput('.form-card textarea','本页草稿');
  const remote = await browser.eval(`(async () => {
    const fp = (await fetch('/api/footprints').then(r=>r.json())).footprints.find(f=>f.title==='西湖断桥残雪');
    const fd = new FormData();
    for (const k of ['title','lat','lng','city','province','category','visitDate','revision']) fd.set(k,fp[k]);
    fd.set('notes','另一页的故事');
    fd.set('address','另一页的新地址');
    return (await fetch('/api/footprints/'+fp.id,{method:'PUT',body:fd})).status;
  })()`);
  if (remote !== 200) throw new Error('另一页保存失败');
  await browser.click('.form-card .modal-foot .primary');
  await browser.waitFor("document.querySelector('.merge-choice')");
  if (!await browser.eval("document.querySelector('.form-card .primary').disabled && document.querySelector('.form-card textarea').value==='本页草稿'")) throw new Error('冲突草稿未保留');
  await browser.click('.merge-choice button:last-child');
  await browser.click('.form-card .modal-foot .primary');
  await browser.waitFor("!document.querySelector('.form-card')", 8000);
  await browser.waitFor(routeVisible, 5000);
  await sleep(500);
  const final = await browser.eval(`(async () => {
    const list = (await fetch('/api/footprints').then((r) => r.json())).footprints || [];
    return { badge: document.querySelector('.route-tool .tool-count')?.textContent?.trim(), line: ${routeVisible}, selected: list.filter((f) => f.inRoute).map((f) => f.title).sort(), detailActive: !!document.querySelector('.detail-route.active') };
  })()`);
  log('表单重新加入后', final);
  if (final.badge !== '2' || !final.line || !final.detailActive || JSON.stringify(final.selected) !== JSON.stringify(['西湖断桥残雪', '黄山光明顶'])) {
    throw new Error(`编辑表单加入连线异常: ${JSON.stringify(final)}`);
  }

  const merged = await browser.eval("fetch('/api/footprints').then(r=>r.json()).then(d=>d.footprints.find(f=>f.title==='西湖断桥残雪'))");
  if (merged.address !== '另一页的新地址' || merged.notes !== '本页草稿') throw new Error('冲突合并异常');
  console.log('✓ 按字段保留草稿并合并远端更新');

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dataDir,'travel.db'));
  try {
    db.exec('BEGIN');
    const insert = db.prepare("INSERT INTO footprints(user_id,title,lat,lng,visit_date,created_at,updated_at) VALUES (?,'远行',?,?,'2026-01-01','now','now')");
    for (let i=11; i<1001; i++) insert.run(login.user.id,31+i/5000,117+i/5000);
    db.exec('COMMIT');
    await browser.reload();
    await browser.waitFor("document.querySelector('.nav-badge')?.textContent.trim()==='1001'");
    for (const [action, expected] of [['全选',1001],['清空',0]]) {
      await browser.click('.route-tool .tool-cfg:not(.route-play)');
      await browser.waitFor("document.querySelector('.route-item')");
      await browser.eval(`[...document.querySelectorAll('.route-bulk button')].find(b=>b.textContent.trim()==='${action}').click()`);
      if (expected) {
        await browser.eval("document.querySelector('.route-list').scrollTop=1000000");
        await browser.waitFor("[...document.querySelectorAll('.route-order')].at(-1).textContent.trim()==='1001'");
        if (await browser.eval("document.querySelectorAll('.route-leg,.route-item').length>34")) throw new Error('未限制渲染行数');
      }
      await browser.click('.route-card .modal-foot .primary');
      await browser.waitFor("!document.querySelector('.route-card')");
      if (db.prepare('SELECT SUM(in_route) AS n FROM footprints WHERE user_id=?').get(login.user.id).n !== expected) throw new Error('千站保存结果异常');
    }
    console.log('✓ 1001 站按需渲染、末行访问、全选与清空落库');
  } finally { db.close(); }
  if (browser.errors.length) throw new Error(`页面控制台错误: ${browser.errors.join('; ')}`);
  console.log('✓ 连线选择全流程通过（弹窗勾选 → 保存 → 详情移出 → 表单加入）');
} finally {
  if (browser) await browser.close();
  server.kill();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true });
}

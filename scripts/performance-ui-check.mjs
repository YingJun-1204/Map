// 先 npm run build，再 node scripts/performance-ui-check.mjs。仅操作临时 SQLite 和本地照片。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manji-perf-ui-'));
const dataDir = path.join(tmp, 'data');
const uploadsDir = path.join(tmp, 'uploads');
const PORT = 3118;
const DEBUG_PORT = 9418;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const env = {
  ...process.env,
  PHOTO_STORAGE: 'local',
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
  await browser.send('Network.enable');
  await browser.send('Network.setCacheDisabled', { cacheDisabled: true });
  const requests = [];
  browser.on('Network.requestWillBeSent', ({ request }) => {
    if (request.url.startsWith(BASE)) requests.push(new URL(request.url).pathname);
  });
  const attempts = new Map();
  let held, failing, heldConfig;
  let blocked = false, down = false, delayConfig = false, failOriginal = false, failedTiles = 0;
  browser.on('Fetch.requestPaused', ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.pathname.includes('leaflet-')) {
      if (held) return browser.send('Fetch.continueRequest', { requestId });
      held = requestId;
      return;
    }
    if (url.origin === BASE) {
      if (delayConfig && url.pathname === '/api/config') {
        heldConfig = requestId;
        return;
      }
      if ((down && url.pathname === '/api/footprints') ||
          (failOriginal && url.pathname.startsWith('/api/photos/') && !url.pathname.includes('-thumb-'))) {
        return browser.send('Fetch.fulfillRequest', { requestId, responseCode: 503, body: '' });
      }
      return browser.send('Fetch.continueRequest', { requestId });
    }
    if (blocked) {
      failedTiles++;
      return browser.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
    }
    failing ??= url.search;
    if (!attempts.has(url.search)) attempts.set(url.search, []);
    attempts.get(url.search).push(url.host);
    if (url.search === failing) return browser.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
    return browser.send('Fetch.fulfillRequest', {
      requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }],
      body: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    });
  });
  await browser.send('Fetch.enable', { patterns: [
    { urlPattern: BASE + '/api/*' }, { urlPattern: '*assets/leaflet-*.js' }, { urlPattern: 'https://*.is.autonavi.com/*' },
  ] });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.live = new Set();
    const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
    URL.createObjectURL = b => { const url = create(b); live.add(url); return url; };
    URL.revokeObjectURL = url => { live.delete(url); revoke(url); };
  ` });
  await browser.send('Page.navigate', { url: BASE + '/' });
  await browser.waitFor("document.querySelector('.nav-login')");
  assert.ok(held);
  assert.ok(!requests.some(p => /AuthModal|FootprintForm|StatsModal|LightboxView/.test(p)));
  await browser.click('.nav-login');
  await browser.waitFor("document.querySelector('.auth-form')");
  assert.equal(attempts.size, 0);
  await browser.send('Fetch.continueRequest', { requestId: held });
  await browser.waitFor("document.querySelector('.leaflet-tile-loaded')");
  await sleep(2200);
  assert.equal(attempts.get(failing).length, 3);
  assert.equal(new Set(attempts.get(failing)).size, 3);
  const priorities = await browser.eval("[...document.querySelectorAll('.leaflet-tile')].map(t => t.fetchPriority)");
  assert.ok(priorities.includes('low') && priorities.includes('high'));
  console.log('✓ 暂停地图引擎期间可打开登录框，瓦片优先级分层，失败最多换域重试两次');
  const login = await browser.eval("fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'demo@example.com',password:'demo1234'})}).then(r=>r.json())");
  assert.ok(login?.user);
  blocked = down = delayConfig = true;
  await browser.send('Page.navigate', { url: BASE + '/?recovery' });
  await browser.waitFor("document.querySelector('.read-status[role=alert]') && document.querySelector('.map-notice button')");
  assert.ok(heldConfig);
  assert.equal(await browser.eval("!!document.querySelector('.onboarding')"), false);
  assert.ok(failedTiles > 0 && failedTiles <= 20, '连续失败应暂停请求');
  console.log('✓ 配置接口等待时可读取足迹，503 不显示为空册，底图连续失败后暂停，尝试次数', failedTiles);
  blocked = down = delayConfig = false;
  failing = 'none';
  await browser.send('Fetch.continueRequest', { requestId: heldConfig });
  await browser.click('.map-notice button');
  await browser.click('.read-status button');
  await browser.waitFor("document.querySelector('.nav-badge') && !document.querySelector('.map-notice,.read-status,.leaflet-tile:not(.leaflet-tile-loaded)')");
  console.log('✓ 底图与列表均可在原页面重试恢复');
  const countPhotos = () => requests.filter(p => p.startsWith('/api/photos/'));
  await browser.waitFor("document.querySelector('.fp-pin-photo img[src^=blob]')");
  const toggle = () => browser.click('.top-actions .nav-btn');
  await toggle();
  await browser.waitFor("document.querySelector('.tl-thumb img[src^=blob]')");
  await sleep(450);
  const first = countPhotos();
  assert.ok(first.length && first.every(p => p.includes('-thumb-')));
  assert.equal(new Set(first).size, first.length);
  await toggle();
  await browser.waitFor("!document.querySelector('.timeline-panel')");
  await toggle();
  await browser.waitFor("document.querySelector('.tl-thumb img[src^=blob]')");
  await sleep(450);
  assert.deepEqual(countPhotos(), first);
  console.log('✓ 地图和足迹册共享 ' + first.length + ' 张缩略图，重开无重复下载，未请求原图');
  const card = '.tl-card:has(.tl-thumb img[src^=blob])';
  const thumb = await browser.eval(`document.querySelector('${card} img').src`);
  failOriginal = true;
  await browser.click(card);
  await browser.waitFor("document.querySelector('.detail-hero .photo-retry') && document.querySelector('.detail-hero .preview')?.naturalWidth");
  failOriginal = false;
  await browser.click('.detail-hero .photo-retry');
  await browser.waitFor("document.querySelector('.detail-hero .ready img.original')?.naturalWidth");
  console.log('✓ 原图失败保留缩略图，重试并解码后显示高清图');
  const original = await browser.eval("document.querySelector('.detail-hero img').src");
  await browser.click('.detail-hero img');
  await browser.waitFor("document.querySelector('.lightbox img')?.naturalWidth");
  assert.equal(await browser.eval("document.querySelector('.lightbox img').src"), original);
  assert.equal(countPhotos().filter(p => !p.includes('-thumb-')).length, 2); // 一次 503，一次成功，灯箱不再重发
  await browser.click('.lb-close');
  await browser.click('.detail-actions .ghost');
  await browser.waitFor("document.querySelector('.form-card textarea')");
  await browser.setInput('.form-card textarea','尚未提交的独立测试文字');
  await browser.click('.form-card [title=关闭]');
  await browser.waitFor("document.querySelector('.form-card .draft-bar[role=alert]')");
  await browser.click('.form-card .draft-bar .primary');
  assert.equal(await browser.eval("document.querySelector('.form-card textarea').value"),'尚未提交的独立测试文字');
  assert.ok(await browser.eval("Object.keys(sessionStorage).some(k=>k.startsWith('manji:draft:'))"));
  await browser.click('.form-card [title=关闭]');
  await browser.click('.form-card .draft-bar .ghost');
  await browser.waitFor("!document.querySelector('.form-card')");
  assert.ok(await browser.eval("!Object.keys(sessionStorage).some(k=>k.startsWith('manji:draft:'))"));
  console.log('✓ 误关保护、继续编辑、主动放弃清除草稿');
  await browser.click('.detail-foot .danger-ghost');
  await browser.click('.detail-foot .danger');
  await browser.waitFor("!document.querySelector('.detail-panel')");
  await browser.waitFor("document.querySelector('.delete-undo button')");
  await browser.click('.delete-undo button');
  assert.equal(await browser.eval("document.querySelector('.nav-badge').textContent.trim()"),'11');
  await browser.click(card);
  await browser.waitFor("document.querySelector('.detail-foot .danger-ghost')");
  await browser.click('.detail-foot .danger-ghost');
  await browser.click('.detail-foot .danger');
  await browser.waitFor("document.querySelector('.nav-badge').textContent.trim()==='10'");
  assert.equal(await browser.eval(`live.has('${original}') || live.has('${thumb}')`), false);
  assert.ok(await browser.eval('live.size > 0'));
  await browser.eval("new BroadcastChannel('manji-session').postMessage({ type: 'session' })");
  await browser.waitFor("document.querySelector('.nav-login') && !live.size && !document.querySelector('img[src^=blob]')");
  assert.deepEqual(browser.errors, []);
  console.log('✓ 详情和灯箱共享原图，删除和跨标签换号后释放私人照片');
  // 以真实账号和免注册体验分别管理足迹册。浏览器保持原地图实例。
  async function checkBooks(demo, total) {
    const waitMenu = () => browser.waitFor("document.querySelector('.book-switch select')");
    const click = selector => browser.click(selector);
    const name = () => browser.eval("document.querySelector('.book-switch select').selectedOptions[0].textContent");
    const open = async () => {
      if (!await browser.eval("!!document.querySelector('.timeline-panel')")) await click('.top-actions .nav-btn');
      await browser.waitFor("document.querySelector('.manage-books')");
      await click('.manage-books');
      await waitMenu();
    };
    const edit = async (action, value) => {
      await click('.book-' + action);
      await browser.waitFor("document.querySelector('.book-edit input')");
      await browser.setInput('.book-edit input', value);
      await click('.book-edit button[type=submit]');
    };
    await browser.waitFor("document.querySelector('.nav-badge')?.textContent.trim() === '" + total + "'");
    await browser.eval("window.testMap=document.querySelector('.leaflet-container');true");
    await open();
    await sleep(350);
    assert.equal(await name(), '我的足迹');
    assert.ok(await browser.eval("document.querySelector('.book-remove').disabled"));
    assert.ok(await browser.eval("document.querySelector('.web-books').getBoundingClientRect().left>=0"));
    if (process.env.MANJI_SHOTS_DIR) await browser.screenshot(path.join(process.env.MANJI_SHOTS_DIR, demo ? 'demo-books.png' : 'web-books.png'));
    await edit('create', '秋季旅行');
    await browser.waitFor("!document.querySelector('.web-books,.nav-badge,.fp-pin,.cluster-badge,.journey-line')");
    assert.ok(await browser.eval("window.testMap===document.querySelector('.leaflet-container')"));
    if (!demo) await browser.reload();
    await open();
    assert.equal(await name(), '秋季旅行');
    await click('.book-remove');
    assert.ok(await browser.eval("document.querySelector('.book-danger').disabled && document.querySelector('.book-warning').textContent.includes('0 条足迹、0 张照片')"));
    await browser.setInput('.book-edit input', '错误名称');
    assert.ok(await browser.eval("document.querySelector('.book-danger').disabled"));
    await click('.book-edit button[type=button]');
    await edit('rename', '川西自驾');
    await waitMenu();
    assert.equal(await name(), '川西自驾');
    await browser.eval("((selectBook)=>{ selectBook.selectedIndex=0; selectBook.dispatchEvent(new Event('change')); })(document.querySelector('.book-switch select')); true");
    await browser.waitFor("!document.querySelector('.web-books') && document.querySelector('.nav-badge')?.textContent.trim() === '" + total + "'");
    await open();
    await click('.book-remove');
    assert.ok(await browser.eval("document.querySelector('.book-danger').disabled"));
    await browser.setInput('.book-edit input', '我的足迹');
    await click('.book-danger');
    await browser.waitFor("!document.querySelector('.web-books,.nav-badge,.fp-pin,.cluster-badge')");
    await open();
    assert.equal(await name(), '川西自驾');
    assert.ok(await browser.eval("document.querySelector('.book-remove').disabled"));
    await click('.avatar-btn');
    await browser.waitFor("document.querySelector('.um-logout')");
    assert.equal(await browser.eval("document.querySelector('.um-name').textContent.trim()"), demo ? 'demo' : 'demo@example.com');
    if (!demo) await browser.send('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
    await click('.um-logout');
    await browser.waitFor("document.querySelector('.nav-login')");
    if (!demo) {
      await browser.waitFor("document.querySelector('.logout-status button')");
      assert.equal(await browser.eval("document.body.innerText.includes('已退出登录')"), false);
      await browser.send('Network.emulateNetworkConditions', {
        offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
      });
      await browser.reload();
      await browser.waitFor("document.querySelector('.nav-login') && !document.querySelector('.logout-status')");
      assert.equal(await browser.eval("fetch('/api/auth/me').then(r=>r.json()).then(r=>r.user)"), null);
      console.log('✓ 断网退出不报假成功，联网刷新后旧会话已清除');
    }
    console.log('✓ ' + (demo ? '手机体验' : '正式账号') + ' 新建、重命名、切换、删除确认及地图复用');
  }
  const click = selector => browser.click(selector);
  const wait = selector => browser.waitFor('!!document.querySelector(' + JSON.stringify(selector) + ')');
  const count = selector => browser.eval('document.querySelectorAll(' + JSON.stringify(selector) + ').length');
  const lit = () => browser.eval("document.querySelector('.tz-right .tz-sub').textContent");
  const showAtlas = async () => {
    await click('[title="旅行统计"]');
    await wait('.atlas-entry');
    await click('.atlas-entry');
    await wait('.tz-quick-btn');
  };
  const closeStats = async () => {
    await click('.stats-card [title="关闭"]');
    await browser.waitFor("!document.querySelector('.stats-card')");
  };
  await browser.reload();
  await wait('.nav-badge');
  await showAtlas();
  const before = await lit();
  await click('.tz-quick-btn');
  const after = await lit();
  assert.notEqual(before, after);
  await browser.waitFor("!document.querySelector('.tz-note[role=status]')");
  assert.equal(await count('.tz-note[role=alert]'), 0);
  await browser.reload();
  await wait('.nav-badge');
  await showAtlas();
  assert.equal(await lit(), after);
  const atlasCalls = () => requests.filter(p => p === '/api/atlas').length;
  const originalCalls = atlasCalls();
  const action = label => browser.eval(`[...document.querySelectorAll('.tz-btn')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`);
  await action('预览示例');
  await click('.tz-quick-btn');
  await action('返回我的图志');
  assert.equal(await lit(), after);
  await action('清空');
  await action('取消');
  assert.equal(atlasCalls(), originalCalls);
  await action('清空');
  await action('确认清空');
  await browser.waitFor("!document.querySelector('.tz-note[role=status]')");
  assert.notEqual(await lit(), after);
  await action('撤销清空');
  await browser.waitFor("!document.querySelector('.tz-note[role=status]')");
  assert.equal(await lit(), after);
  assert.equal(atlasCalls(), originalCalls + 2);
  await browser.reload();
  await wait('.nav-badge');
  await showAtlas();
  assert.equal(await lit(), after);
  console.log('✓ 示例预览不写库，清空需确认，撤销后刷新与原标记一致');
  await closeStats();
  console.log('✓ 正式账号图志刷新后恢复');
  const atlasRequests = requests.filter(p => p === '/api/atlas').length;
  assert.ok(atlasRequests >= 3);
  await browser.reload();
  await checkBooks(false, 10);
  await browser.setViewport(390, 844, true);
  await browser.click('.onboarding .btn.primary');
  await checkBooks(true, 11);
  await browser.click('.onboarding .btn.primary');
  await browser.waitFor("document.querySelector('.nav-badge')?.textContent.trim() === '11'");
  await browser.setViewport(1440, 900);
  await browser.eval("localStorage.setItem('shj-atlas-v1', JSON.stringify({110000:1}))");
  await showAtlas();
  const initial = await lit();
  assert.match(initial, /点亮 (?:[2-9]|1\d) \/ 34/);
  await click('.tz-quick-btn');
  const changed = await lit();
  assert.notEqual(changed, initial);
  await closeStats();
  await showAtlas();
  assert.equal(await lit(), changed);
  await closeStats();
  await click('.avatar-btn');
  await wait('.um-logout');
  await click('.um-logout');
  await wait('.onboarding .btn.primary');
  await click('.onboarding .btn.primary');
  await wait('.nav-badge');
  await showAtlas();
  assert.equal(await lit(), initial);
  await closeStats();
  if (!await count('.timeline-panel')) await click('.top-actions .nav-btn');
  await wait('.manage-books');
  await click('.manage-books');
  await wait('.book-create');
  await click('.book-create');
  await wait('.book-edit input');
  await browser.setInput('.book-edit input', '空册');
  await click('.book-edit button[type=submit]');
  await browser.waitFor("!document.querySelector('.web-books,.nav-badge')");
  await showAtlas();
  assert.match(await lit(), /点亮 0 \/ 34/);
  await closeStats();
  assert.equal(requests.filter(p => p === '/api/atlas').length, atlasRequests);
  console.log('✓ 体验图志忽略旧缓存，按册独立，退出清空');

  await browser.eval(`window.albumWorkers = 0;
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', e => { if (e.data?.result?.groups) window.albumWorkers++; });
      }
    }; true`);
  await click('.album-entry');
  await wait('.album-drop-actions');
  await click('.album-drop-actions button:last-child');
  await wait('.album-stats');
  assert.equal(await browser.eval('window.albumWorkers'), 1);
  const visits = await count('.album-cluster');
  assert.ok(visits > 1);
  assert.equal(await count('.ac-photo'), 8);
  await click('.album-cluster:has(.ac-split) .ac-photo');
  await click('.ac-split:not(:disabled)');
  assert.equal(await count('.album-cluster'), visits + 1);
  await click('.ac-group-tools button:not(.ac-split)');
  await browser.eval("((el)=>{el.selectedIndex=1; el.dispatchEvent(new Event('change'));})(document.querySelector('.ac-group-tools select'))");
  assert.equal(await count('.album-cluster'), visits);
  assert.equal(await count('.ac-photo'), 8);
  await click('.album-foot .ghost');
  await wait('.album-file');
  await browser.eval(`(async () => {
    const blob = await (await fetch('/album-samples/sh-01-bund.jpg')).blob();
    const dt = new DataTransfer();
    for (let i=0; i<11; i++) dt.items.add(new File([blob], i+'.jpg', {type:'image/jpeg'}));
    const el=document.querySelector('.album-file');
    el.files=dt.files;
    el.dispatchEvent(new Event('change',{ bubbles: true }));
  })()`);
  await wait('.album-stats');
  assert.equal(await count('.ac-photo'), 11);
  assert.equal(await count('.album-foot .primary:disabled'), 1);
  await click('.ac-photo');
  assert.equal(await count('.album-foot .primary:disabled'), 0);
  await click('.ac-split');
  assert.equal(await count('.album-cluster'), 2);
  assert.equal(await count('.ac-photo[aria-pressed=true]'), 11);
  await click('.album-foot .primary');
  await browser.waitFor("document.querySelector('.nav-badge')?.textContent.trim() === '2'");
  console.log('✓ 相册预览、拆分合并、超限选择与 11 张照片分两站导入');
  assert.deepEqual(browser.errors, []);
} finally {
  if (browser) await browser.close();
  server.kill();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true });
}

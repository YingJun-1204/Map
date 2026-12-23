// 桌面端冒烟测试：用 Electron 真实启动本地版（开发目录），通过 CDP 检查界面与核心接口：
// 品牌显示 → 注册 → 带图创建足迹 → 图片可访问 → 数据确实落在本地数据目录 → 高德搜索可用。
// 使用临时数据目录，不会污染 %APPDATA%\Manji。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shotsDir = path.join(desktopDir, 'screenshots');
fs.mkdirSync(shotsDir, { recursive: true });
// 仅显式提供测试用 Key 时执行真实保存和清除流程。
const ownerKey = process.env.MANJI_SMOKE_AMAP_KEY || '';
if (ownerKey && !/^[a-zA-Z0-9]{16,64}$/.test(ownerKey)) throw new Error('测试 Key 格式错误');

// 测试已解包/安装后的可执行文件时，设置 MANJI_SMOKE_EXE=...exe 与 MANJI_SMOKE_DATA_DIR=临时数据目录
const smokeExe = process.env.MANJI_SMOKE_EXE || '';
const overrideData = process.env.MANJI_SMOKE_DATA_DIR || '';
const dataDir = overrideData ? path.resolve(overrideData) : fs.mkdtempSync(path.join(os.tmpdir(), 'manji-smoke-'));
if (overrideData) fs.rmSync(dataDir, { recursive: true, force: true });
const debugPort = 9411;
const step = (name) => console.log(`✓ ${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const childEnv = { ...process.env, MANJI_DEBUG_PORT: String(debugPort), MANJI_DEVTOOLS: '', MANJI_DATA_DIR: dataDir, MANJI_DISABLE_UPDATE: '1' };

const child = smokeExe
  ? spawn(smokeExe, [], { cwd: path.dirname(smokeExe), env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(electronPath, ['.'], { cwd: desktopDir, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
child.stdout.on('data', (d) => { logs += d.toString(); });
child.stderr.on('data', (d) => { logs += d.toString(); });

let ws;
try {
  // 等待 Electron 页面目标就绪
  let target = null;
  for (let i = 0; i < 120 && !target; i += 1) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:'));
    } catch { /* 还没起来 */ }
  }
  if (!target) throw new Error(`Electron 页面未就绪。日志：\n${logs.slice(-1500)}`);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  let seq = 0;
  const pending = new Map();
  const errors = [];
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
      await sleep(250);
    }
    throw new Error(`等待超时: ${label}`);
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
  
  await send('Runtime.enable');
  await send('Page.enable');
  await waitFor("document.readyState === 'complete' && !!document.querySelector('.brand-seal')", 20000, '页面加载');
  await waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000, '地图瓦片加载');
  await sleep(1800);

  const brand = await evaluate(`(() => ({
    title: document.title,
    h1: document.querySelector('.brand-text h1')?.textContent?.trim(),
    seal: document.querySelector('.brand-seal')?.textContent?.replace(/\\s+/g, ''),
    sealChars: document.querySelectorAll('.brand-seal span').length,
    hasMap: !!document.querySelector('.leaflet-container'),
    href: location.href,
  }))()`);
  if (brand.title !== '漫迹 · 旅行足迹地图') throw new Error(`标题不对: ${brand.title}`);
  if (brand.h1 !== '漫迹') throw new Error(`品牌名不对: ${brand.h1}`);
  if (brand.seal !== '漫迹' || brand.sealChars !== 2) throw new Error(`印章不对: ${JSON.stringify(brand)}`);
  if (!brand.hasMap) throw new Error('地图容器未渲染');
  step(`界面加载: ${brand.title}（${brand.href}）`);

  const initialConfig = await evaluate("fetch('/api/config').then(r => r.json())");
  if (!initialConfig.keySettingsEnabled || initialConfig.demoEnabled || initialConfig.emailEnabled) {
    throw new Error('桌面版应支持本机 Key 设置且不提供网页体验账号或邮箱注册');
  }
  const { usingDefaultKey } = initialConfig;
  const settingsFile = path.join(dataDir, 'data', 'settings.json');

  if (usingDefaultKey) {
    // —— 默认 Key 提醒弹窗（未填写自己的 Key 时） ——
    await waitFor("document.querySelector('.key-notice-card')", 10000, '默认 Key 提醒弹窗');
    const noticeText = await evaluate("document.querySelector('.key-notice-card')?.innerText || ''");
    if (!noticeText.includes('默认高德 Key') || !noticeText.includes('额度') || !noticeText.includes('不设置')) {
      throw new Error(`提醒弹窗文案异常: ${noticeText.slice(0, 150)}`);
    }
    await screenshot('desktop-key-notice.png');
    step('首次启动弹出「正在使用默认高德 Key」提醒（含额度不足说明）');
  } else {
    if (await evaluate("!!document.querySelector('.key-notice-card')")) throw new Error('无默认 Key 时不应提示公共额度');
    step('无内置 Key，检查独立桌面版配置通过');
  }

  // 自动更新桥：状态接口可用（开发/测试模式 enabled=false，打包正式运行时为 true）
  const upd = await evaluate("window.manjiDesktop?.updates ? window.manjiDesktop.updates.getState() : null");
  if (!upd || typeof upd.enabled !== 'boolean' || !upd.currentVersion) throw new Error(`自动更新桥异常: ${JSON.stringify(upd)}`);
  step(`自动更新桥可用（当前版本 ${upd.currentVersion}，enabled=${upd.enabled}）`);

  await evaluate(usingDefaultKey
    ? "document.querySelector('.key-notice-card .modal-foot .primary').click()"
    : "document.querySelector('.settings-btn').click()");
  await waitFor("document.querySelector('.settings-card') && !document.querySelector('.key-notice-card')", 5000, '设置弹窗');
  const settingsText = await evaluate("document.querySelector('.settings-card')?.innerText || ''");
  if (!settingsText.includes('设置') || !settingsText.includes('版本与更新') || !settingsText.includes(usingDefaultKey ? '正在使用内置默认 Key' : '未配置高德 Key')) {
    throw new Error(`设置弹窗内容异常: ${settingsText.slice(0, 200)}`);
  }
  if (!settingsText.includes(`v${upd.currentVersion}`)) throw new Error(`设置弹窗未显示当前版本: ${settingsText.slice(0, 200)}`);
  const suCheck = await evaluate("(() => { const b = document.querySelector('.su-check'); return { exists: !!b, text: b?.textContent?.trim() || '', disabled: !!b?.disabled }; })()");
  if (!suCheck.exists || !suCheck.text.includes('检查更新')) throw new Error(`设置弹窗缺少检查更新按钮: ${JSON.stringify(suCheck)}`);
  if (!upd.enabled && !suCheck.disabled) throw new Error(`禁用自动更新时检查按钮应禁用: ${JSON.stringify(suCheck)}`);
  await evaluate("document.querySelector('.settings-body').scrollTop = 0");
  await sleep(300);
  await screenshot('desktop-key-settings.png');
  step(`设置弹窗包含版本号 v${upd.currentVersion}、检查更新与高德 Key 设置`);

  // 智能引导：存在「打开高德控制台」按钮，且预加载桥（读取剪贴板）可用
  const wizard = await evaluate("(async () => { const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('打开高德控制台')); let clipType = 'missing'; try { const p = window.manjiDesktop && window.manjiDesktop.readClipboardText(); clipType = typeof (await p); } catch (e) { clipType = 'error:' + e.message; } return { hasWizardBtn: Boolean(btn), clipType }; })()");
  if (!wizard.hasWizardBtn || wizard.clipType !== 'string') throw new Error(`Key 引导/剪贴板桥异常: ${JSON.stringify(wizard)}`);
  step('Key 设置弹窗含「打开高德控制台」引导，剪贴板读取桥可用');

  // 非法格式 Key 被拒绝
  const bad = await evaluate("fetch('/api/settings/amap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'not-a-valid-key' }) }).then(async r => ({ status: r.status, body: await r.json() }))");
  if (bad.status !== 400 || !bad.body?.error) throw new Error(`非法 Key 未被拒绝: ${JSON.stringify(bad)}`);
  step('非法格式 Key 被校验拒绝');

  if (ownerKey) {
    // 通过界面填写并保存自己的 Key（使用一个已知可用的 Key 验证保存流程）
    await evaluate(`(() => {
      const el = document.querySelector('#amap-key-input');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(el, '${ownerKey}');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await evaluate("document.querySelector('.key-settings-card .key-foot-right .primary').click()");
    await waitFor("!document.querySelector('.key-settings-card')", 15000, '保存自己的 Key');
    const cfgOwn = await evaluate("fetch('/api/config').then(r => r.json())");
    if (!cfgOwn.hasCustomKey || cfgOwn.usingDefaultKey || cfgOwn.keySettingsEnabled !== true) throw new Error(`保存后配置异常: ${JSON.stringify(cfgOwn)}`);
    if (cfgOwn.emailEnabled !== false) throw new Error(`桌面本地版不应开启邮箱功能: ${JSON.stringify({ emailEnabled: cfgOwn.emailEnabled })}`);
    if (!fs.existsSync(settingsFile)) throw new Error(`settings.json 未写入本机数据目录: ${settingsFile}`);
    step(`通过界面保存自己的 Key（掩码 ${cfgOwn.maskedKey}），写入本机 settings.json`);

    // 健壮性：表单编码（无 JSON Content-Type）的跨站表单请求不能把已保存的 Key 误清除
    const formPost = await evaluate("fetch('/api/settings/amap', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'key=' }).then(async r => ({ status: r.status, body: await r.json() }))");
    const afterFormPost = await evaluate("fetch('/api/config').then(r => r.json())");
    if (formPost.status !== 400 || !afterFormPost.hasCustomKey) throw new Error(`表单 POST 未按预期拒绝: ${JSON.stringify({ formPost, afterFormPost })}`);
    step('非 JSON 表单请求被拒绝，不会误清除已保存的 Key');

    // 刷新：不再出现提醒，也不再显示警告小圆点
    await send('Page.reload');
    await waitFor("document.readyState === 'complete' && !!document.querySelector('.settings-btn')", 20000, '刷新（自己的 Key）');
    await sleep(1500);
    const cleanState = await evaluate("({ notice: !!document.querySelector('.key-notice-card'), warn: !!document.querySelector('.settings-btn.key-warn'), hasMap: !!document.querySelector('.leaflet-container') })");
    if (cleanState.notice || cleanState.warn || !cleanState.hasMap) throw new Error(`填写自己的 Key 后仍出现提醒: ${JSON.stringify(cleanState)}`);
    step('填写自己的 Key 后启动不再弹出提醒（设置按钮警告点消失）');
  } else {
    await evaluate("document.querySelector('.settings-card .icon-btn').click()");
    await waitFor("!document.querySelector('.settings-card')", 5000, '关闭设置');
    step('未提供测试用 Key，跳过个人 Key 写入与清除');
  }

  await screenshot('desktop-home.png');

  // —— 搜索选点：保持当前缩放、弹窗含「查看详情」，点击后才放大；缩放滑杆与去水印 ——
  await evaluate(`(() => {
    const input = document.querySelector('.searchbar input');
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '西湖');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor("document.querySelectorAll('.search-item').length > 0", 15000, '搜索下拉结果');
  await evaluate("document.querySelector('.search-item').click()");
  await waitFor("document.querySelector('.tmp-popup-detail')?.dataset.bound === '1'", 10000, '搜索选点预览弹窗');
  await sleep(1400);
  const previewState = await evaluate(`(() => {
    const slider = document.querySelector('.zoom-range');
    const popup = document.querySelector('.tmp-popup');
    return {
      zoom: slider ? Number(slider.value) : null,
      hasDetail: !!popup?.querySelector('.tmp-popup-detail'),
      hasAdd: !!popup?.querySelector('.tmp-popup-add'),
      popupText: popup?.innerText || '',
      hasAttribution: !!document.querySelector('.leaflet-control-attribution'),
      hasOldZoom: !!document.querySelector('.leaflet-control-zoom'),
      hasSlider: !!document.querySelector('.zoom-slider'),
    };
  })()`);
  if (!previewState.hasDetail || !previewState.hasAdd) throw new Error(`搜索预览弹窗缺少操作按钮: ${JSON.stringify(previewState)}`);
  if (!previewState.popupText.includes('查看详情')) throw new Error(`搜索预览弹窗缺少「查看详情」: ${JSON.stringify(previewState)}`);
  if (!(previewState.zoom <= 5.25)) throw new Error(`搜索选点不应立刻放大: ${JSON.stringify(previewState)}`);
  if (previewState.hasAttribution || previewState.hasOldZoom || !previewState.hasSlider) throw new Error(`缩放控件/水印状态异常: ${JSON.stringify(previewState)}`);
  await screenshot('desktop-search-preview.png');
  step(`搜索选点保持当前缩放（z=${previewState.zoom}），弹窗提供「查看详情」；已移除高德水印与旧 +/− 控件`);

  await evaluate("document.querySelector('.tmp-popup-detail').click()");
  await waitFor("Number(document.querySelector('.zoom-range').value) >= 15.5", 8000, '点击「查看详情」放大地图');
  await sleep(800);
  const detailZoom = await evaluate("Number(document.querySelector('.zoom-range').value)");
  if (!(detailZoom >= 15.5)) throw new Error(`点击「查看详情」后未放大地图: z=${detailZoom}`);
  await screenshot('desktop-search-detail.png');
  step(`点击「查看详情」后地图放大到 z=${detailZoom}`);

  const zoomViaSlider = await evaluate(`(() => {
    const slider = document.querySelector('.zoom-range');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(slider, '9');
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(700);
  const afterSliderZoom = await evaluate("Number(document.querySelector('.zoom-range').value)");
  if (!zoomViaSlider || Math.abs(afterSliderZoom - 9) > 0.3) throw new Error(`拖动缩放滑杆未生效: z=${afterSliderZoom}`);
  step(`拖动缩放滑杆生效（z=${afterSliderZoom}）`);

  const provider = ownerKey || initialConfig.hasAmap ? 'amap' : 'photon';
  const cfg = await evaluate("fetch('/api/config').then(r => r.json())");
  if (cfg.appName !== '漫迹' || cfg.searchProvider !== provider || cfg.hasAmap !== (provider === 'amap')) throw new Error(`配置不对: ${JSON.stringify(cfg)}`);
  step('地点搜索使用 ' + provider);

  // 搜索
  const search = await evaluate("fetch('/api/search?q=' + encodeURIComponent('西湖')).then(r => r.json())");
  if (search.provider !== provider || !search.results?.[0]?.name?.includes('西湖')) throw new Error(`搜索异常: ${JSON.stringify(search).slice(0, 200)}`);
  step(`搜索正常: ${search.results[0].name}（${search.results[0].city}）`);

  // 注册本地账号（本地版强制关闭邮箱，使用用户名 + 密码）
  const username = `smoke_${Date.now().toString(36)}`;
  const reg = await evaluate(`fetch('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: '${username}', password: 'smoke1234' }) }).then(async (r) => ({ status: r.status, body: await r.json() }))`);
  const me = await evaluate("fetch('/api/auth/me').then(r => r.json())");
  if (reg.status !== 201 || me.user?.username !== username || me.user?.email !== '') throw new Error(`注册后未登录: ${JSON.stringify({ reg, me })}`);
  if ('recoveryCode' in (reg.body || {})) throw new Error(`本地版注册不应返回恢复码: ${JSON.stringify(reg.body)}`);
  step(`本地账号注册并登录: ${username}（本机账号，无邮箱、无恢复码）`);

  // 健壮性：空字符串坐标（Number('') === 0）不能被当成合法的 0,0 坐标
  const badCoord = await evaluate("(() => { const fd = new FormData(); fd.append('title', '非法坐标'); fd.append('lat', ''); fd.append('lng', ''); return fetch('/api/footprints', { method: 'POST', body: fd }).then(async r => ({ status: r.status, body: await r.json() })); })()");
  if (badCoord.status !== 400) throw new Error(`空坐标未被拒绝: ${JSON.stringify(badCoord)}`);
  step('空字符串坐标被校验拒绝（400）');

  // 带图片创建足迹（浏览器内生成一张 96×96 PNG）
  const created = await evaluate(`(async () => {
    const c = document.createElement('canvas'); c.width = 96; c.height = 96;
    const g = c.getContext('2d'); g.fillStyle = '#d9703f'; g.fillRect(0, 0, 96, 96);
    g.fillStyle = '#fbf5ea'; g.beginPath(); g.moveTo(10, 78); g.lineTo(36, 34); g.lineTo(52, 58); g.lineTo(64, 44); g.lineTo(86, 78); g.closePath(); g.fill();
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    const fd = new FormData();
    fd.append('title', '本地版冒烟测试');
    fd.append('address', '杭州西湖');
    fd.append('city', '杭州市');
    fd.append('province', '浙江省');
    fd.append('lat', '30.25');
    fd.append('lng', '120.15');
    fd.append('category', '自然');
    fd.append('visitDate', '2026-12-20');
    fd.append('notes', '桌面端自动化测试创建，数据应保存在本机。');
    fd.append('photos', blob, 'smoke.png');
    fd.append('thumbs', blob, 'smoke-thumb.png');
    const r = await fetch('/api/footprints', { method: 'POST', body: fd });
    return { status: r.status, body: await r.json() };
  })()`);
  if (created.status !== 201 || !created.body?.footprint?.photos?.length) throw new Error(`创建失败: ${JSON.stringify(created).slice(0, 300)}`);
  const fp = created.body.footprint;
  step(`带图创建足迹: #${fp.id} ${fp.title}（${fp.photos.length} 张图）`);

  // 图片可访问
  const img = await evaluate(`fetch('${fp.photos[0].thumbUrl}').then(async r => ({ status: r.status, type: r.headers.get('content-type') }))`);
  if (img.status !== 200 || !String(img.type).startsWith('image/')) throw new Error(`图片访问异常: ${JSON.stringify(img)}`);
  step(`图片可访问: ${fp.photos[0].thumbUrl}（${img.type}）`);

  // 数据确实写在本机数据目录
  const dbFile = path.join(dataDir, 'data', 'travel.db');
  const uploadFiles = fs.readdirSync(path.join(dataDir, 'uploads'));
  if (!fs.existsSync(dbFile)) throw new Error(`数据库未写入 ${dbFile}`);
  if (uploadFiles.length !== 2) throw new Error(`上传目录文件数异常: ${uploadFiles.length}`);
  step(`数据落盘: ${dbFile}（${fs.statSync(dbFile).size} 字节） + uploads/ 共 ${uploadFiles.length} 个文件`);

  // 刷新页面，足迹出现在地图与列表中
  await send('Page.reload');
  await waitFor("document.readyState === 'complete' && !!document.querySelector('.brand-seal')", 20000, '刷新');
  await waitFor("document.querySelectorAll('.fp-pin').length > 0", 20000, '足迹标记');
  await sleep(2200);
  await screenshot('desktop-home-data.png');
  step('刷新后足迹标记正常显示');

  // 容量显示：接口返回 500MB 配额与已用空间，用户菜单展示进度条
  const st = await evaluate("fetch('/api/account/storage').then(r => r.json())");
  if (!(st.usedBytes > 0) || st.quotaBytes !== 500 * 1024 * 1024 || !(st.percent > 0)) throw new Error(`容量接口异常: ${JSON.stringify(st)}`);
  await evaluate("document.querySelector('.avatar-btn').click()");
  await waitFor("document.querySelector('.um-storage')", 5000, '用户菜单容量显示');
  const menuText = await evaluate("document.querySelector('.user-menu')?.innerText || ''");
  const barWidth = await evaluate("document.querySelector('.um-bar i')?.style.width || ''");
  const menuHasUpdate = await evaluate("!!document.querySelector('.user-menu .um-update')");
  if (!menuText.includes('存储空间') || !menuText.includes('500 MB') || !barWidth) throw new Error(`容量显示异常: ${JSON.stringify({ menuText, barWidth })}`);
  if (menuHasUpdate) throw new Error('版本更新入口已迁移到设置，不应再出现在用户菜单');
  await sleep(300);
  await screenshot('desktop-storage-menu.png');
  await evaluate("document.querySelector('.avatar-btn').click()");
  step(`用户菜单显示存储容量（${(st.usedBytes / 1024 / 1024).toFixed(1)} MB / 500 MB）`);

  // —— 点亮足迹：不自动放大，保持当前缩放并展示预览弹窗；「查看详情」后才放大到街道级 ——
  await evaluate(`(() => {
    const input = document.querySelector('.searchbar input');
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '西湖');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor("document.querySelectorAll('.search-item').length > 0", 15000, '点亮足迹前的搜索结果');
  await evaluate("document.querySelector('.search-item').click()");
  await waitFor("document.querySelector('.tmp-popup-add')?.dataset.bound === '1'", 10000, '点亮足迹前的搜索预览');
  await sleep(1300);
  const zoomBeforeCreate = await evaluate("Number(document.querySelector('.zoom-range').value)");
  await evaluate("document.querySelector('.tmp-popup-add').click()");
  await waitFor("!!document.querySelector('.form-card')", 8000, '添加足迹表单');
  await sleep(300);
  await evaluate("document.querySelector('.form-card .modal-foot .primary').click()");
  await waitFor("!document.querySelector('.form-card') && document.querySelector('.tmp-popup-close') && document.querySelector('.tmp-popup-detail')?.dataset.bound === '1'", 15000, '点亮足迹后的预览弹窗');
  await sleep(1400);
  const createdPreview = await evaluate(`(() => {
    const popup = document.querySelector('.tmp-popup');
    return {
      zoom: Number(document.querySelector('.zoom-range').value),
      title: popup?.querySelector('.tmp-popup-title')?.textContent?.trim() || '',
      hasClose: !!popup?.querySelector('.tmp-popup-close'),
      hasAdd: !!popup?.querySelector('.tmp-popup-add'),
      hasDetail: !!popup?.querySelector('.tmp-popup-detail'),
      detailPanel: !!document.querySelector('.detail-panel'),
    };
  })()`);
  if (!createdPreview.hasClose || !createdPreview.hasDetail || createdPreview.hasAdd) {
    throw new Error(`点亮后预览弹窗按钮异常: ${JSON.stringify(createdPreview)}`);
  }
  if (createdPreview.detailPanel) throw new Error('点亮后不应立刻打开详情面板（应先展示预览弹窗）');
  if (!createdPreview.title.includes('西湖')) throw new Error(`点亮后预览标题异常: ${JSON.stringify(createdPreview)}`);
  if (Math.abs(createdPreview.zoom - zoomBeforeCreate) > 0.3) {
    throw new Error(`点亮足迹后不应自动放大: before=${zoomBeforeCreate}, after=${createdPreview.zoom}`);
  }
  await screenshot('desktop-created-preview.png');
  step(`点亮足迹后保持当前缩放（z=${createdPreview.zoom}），定位并展示预览弹窗`);

  await evaluate("document.querySelector('.tmp-popup-detail').click()");
  await waitFor("!!document.querySelector('.detail-panel') && Number(document.querySelector('.zoom-range').value) >= 15.5", 10000, '点亮后查看详情');
  await sleep(900);
  const createdDetail = await evaluate(`({
    zoom: Number(document.querySelector('.zoom-range').value),
    selectedPins: document.querySelectorAll('.fp-pin.is-selected').length,
    popup: !!document.querySelector('.tmp-popup'),
  })`);
  if (createdDetail.selectedPins < 1 || createdDetail.popup) throw new Error(`查看详情后状态异常: ${JSON.stringify(createdDetail)}`);
  await screenshot('desktop-created-detail.png');
  step(`点亮后点击「查看详情」打开详情面板并放大到街道级（z=${createdDetail.zoom}）`);

  // —— 账号与安全：本地账号说明 + 修改密码 → 退出登录 → 本机重置密码 → 自动登录 ——
  await evaluate("document.querySelector('.avatar-btn').click()");
  await waitFor("document.querySelector('.um-security')", 5000, '用户菜单中的账号与安全入口');
  const securityEntryText = await evaluate("document.querySelector('.um-security')?.textContent || ''");
  if (!securityEntryText.includes('账号与安全')) throw new Error(`账号与安全入口异常: ${securityEntryText}`);
  await evaluate("document.querySelector('.um-security').click()");
  await waitFor("document.querySelector('.account-security-card') && document.querySelector('.as-status.ok')", 8000, '账号与安全弹窗');
  const securityText = await evaluate("document.querySelector('.account-security-card')?.innerText || ''");
  if (!securityText.includes('修改密码') || !securityText.includes('本地账号') || !securityText.includes(username) || !securityText.includes('忘记密码')) {
    throw new Error(`账号与安全弹窗内容异常: ${securityText.slice(0, 260)}`);
  }
  if (securityText.includes('密码恢复码') || securityText.includes('登录邮箱')) {
    throw new Error(`桌面本地版不应展示恢复码或邮箱设置: ${securityText.slice(0, 260)}`);
  }

  // 当前密码错误：弹窗内提示，不修改密码
  await setInput('.account-security-card .as-form input[autocomplete="current-password"]', 'wrongpass1');
  await setInput('.account-security-card .as-form input[autocomplete="new-password"]', 'smoke5678', 0);
  await setInput('.account-security-card .as-form input[autocomplete="new-password"]', 'smoke5678', 1);
  await evaluate("document.querySelector('.as-save-pwd').click()");
  await waitFor("document.querySelector('.account-security-card .form-error')", 5000, '修改密码错误提示');
  const pwdErrText = await evaluate("document.querySelector('.account-security-card .form-error')?.textContent || ''");
  if (!pwdErrText.includes('当前密码不正确')) throw new Error(`修改密码错误提示异常: ${pwdErrText}`);

  // 当前密码正确：修改成功，接口校验旧密码失效、新密码可登录
  await setInput('.account-security-card .as-form input[autocomplete="current-password"]', 'smoke1234');
  await evaluate("document.querySelector('.as-save-pwd').click()");
  await waitFor("document.querySelector('.account-security-card .form-ok')", 8000, '修改密码成功提示');
  const pwdApi = await evaluate(`(async () => {
    const call = (password) => fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: '${username}', password }) });
    const oldRes = await call('smoke1234');
    const newRes = await call('smoke5678');
    const meRes = await fetch('/api/auth/me').then((r) => r.json());
    return { oldStatus: oldRes.status, newStatus: newRes.status, me: meRes.user };
  })()`);
  if (pwdApi.oldStatus !== 401 || pwdApi.newStatus !== 200 || pwdApi.me?.username !== username) {
    throw new Error(`修改密码接口联动异常: ${JSON.stringify(pwdApi)}`);
  }
  await sleep(300);
  await screenshot('desktop-account-security.png');
  step('账号与安全：本地版展示本地账号说明，修改密码成功，旧密码失效、新密码可登录');

  await evaluate("document.querySelector('.as-done-btn').click()");
  await waitFor("!document.querySelector('.account-security-card')", 3000, '关闭账号与安全弹窗');

  // 退出登录后通过「忘记密码？」在本机直接重置密码
  await evaluate("document.querySelector('.avatar-btn').click()");
  await waitFor("document.querySelector('.um-logout')", 4000, '退出登录按钮');
  await evaluate("document.querySelector('.um-logout').click()");
  await waitFor("!document.querySelector('.avatar-btn') && !!document.querySelector('.nav-login')", 6000, '退出登录');
  await evaluate("document.querySelector('.nav-login').click()");
  await waitFor("document.querySelector('.auth-card .auth-forgot')", 5000, '登录弹窗');
  await evaluate("document.querySelector('.auth-card .auth-forgot').click()");
  await waitFor("document.querySelector('.auth-card .auth-local-warn')", 5000, '忘记密码表单（本地重置）');
  const forgotText = await evaluate("document.querySelector('.auth-card')?.innerText || ''");
  if (!forgotText.includes('重置本机账号密码') || !forgotText.includes('无需邮箱验证') || !forgotText.includes('重置密码并登录')) {
    throw new Error(`本地重置密码表单内容异常: ${forgotText.slice(0, 200)}`);
  }

  // 不存在的用户名：提示错误，不离开表单
  await setInput('.auth-card input[autocomplete="username"]', 'no_such_local_user');
  await setInput('.auth-card input[autocomplete="new-password"]', 'smoke9999', 0);
  await setInput('.auth-card input[autocomplete="new-password"]', 'smoke9999', 1);
  await evaluate("document.querySelector('.auth-submit').click()");
  await waitFor("document.querySelector('.auth-card .form-error')", 5000, '本地重置用户名不存在提示');
  const localResetErr = await evaluate("document.querySelector('.auth-card .form-error')?.textContent || ''");
  if (!localResetErr.includes('用户名不存在')) throw new Error(`本地重置错误提示异常: ${localResetErr}`);

  // 正确用户名：重置成功并自动登录
  await setInput('.auth-card input[autocomplete="username"]', username);
  await sleep(250);
  await screenshot('desktop-local-reset.png');
  await evaluate("document.querySelector('.auth-submit').click()");
  await waitFor("!document.querySelector('.auth-card') && !!document.querySelector('.avatar-btn')", 10000, '本地重置成功并自动登录');
  const resetApi = await evaluate(`(async () => {
    const call = (password) => fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: '${username}', password }) });
    const meRes = await fetch('/api/auth/me').then((r) => r.json());
    const oldRes = await call('smoke5678');
    const newRes = await call('smoke9999');
    return { me: meRes.user, oldStatus: oldRes.status, newStatus: newRes.status };
  })()`);
  if (resetApi.me?.username !== username || resetApi.me?.email !== '' || resetApi.oldStatus !== 401 || resetApi.newStatus !== 200) {
    throw new Error(`本地重置密码接口联动异常: ${JSON.stringify(resetApi)}`);
  }
  await waitFor("document.querySelectorAll('.fp-pin').length > 0", 10000, '重置登录后足迹加载');
  step('忘记密码：本地版直接重置本机账号密码成功、自动登录（无需邮箱与恢复码）');

  if (ownerKey) {
    // —— 清除自己的 Key → 回退默认 Key，刷新后不再重复弹出提醒（仅首次提醒） ——
    await evaluate("document.querySelector('.settings-btn').click()");
    await waitFor("document.querySelector('.key-settings-card')", 5000, '重新打开 Key 设置');
    const settingsOwnText = await evaluate("document.querySelector('.key-settings-card')?.innerText || ''");
    if (!settingsOwnText.includes('已启用你自己的 Key')) throw new Error(`设置弹窗未显示已启用自己的 Key: ${settingsOwnText.slice(0, 150)}`);
    await evaluate("document.querySelector('.key-settings-card .key-clear').click()");
    await waitFor("!document.querySelector('.key-settings-card')", 10000, '清除自己的 Key');
    const cfgFallback = await evaluate("fetch('/api/config').then(r => r.json())");
    if (cfgFallback.usingDefaultKey !== usingDefaultKey || cfgFallback.hasCustomKey || fs.existsSync(settingsFile)) {
      throw new Error(`清除后未回退默认 Key: ${JSON.stringify(cfgFallback)}`);
    }
    await send('Page.reload');
    await waitFor("document.readyState === 'complete' && !!document.querySelector('.settings-btn')", 15000, '清除后刷新');
    await sleep(1200);
    const fallbackState = await evaluate("({ notice: !!document.querySelector('.key-notice-card'), warn: !!document.querySelector('.settings-btn.key-warn') })");
    if (fallbackState.notice) throw new Error(`回退默认 Key 后不应再次弹出提醒（只提醒一次）: ${JSON.stringify(fallbackState)}`);
    const prefsFile = path.join(dataDir, 'preferences.json');
    let prefs = {};
    try { prefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8')); } catch { /* 断言下面给出明确错误 */ }
    if (usingDefaultKey && prefs.keyNoticeShown !== true) throw new Error(`首次提醒状态未写入 preferences.json: ${JSON.stringify(prefs)}`);
    step('清除自己的 Key 后回退内置默认 Key，刷新不再重复弹出提醒（仅首次提醒，记录在 preferences.json）');
  }

  // —— 关闭窗口二次确认：取消 / 记住选择并最小化到托盘 / 再次关闭不再询问 / 从托盘恢复 / 记住直接退出 ——
  const launchSecondInstance = async () => {
    const p = smokeExe
      ? spawn(smokeExe, [], { cwd: path.dirname(smokeExe), env: childEnv, stdio: 'ignore' })
      : spawn(electronPath, ['.'], { cwd: desktopDir, env: childEnv, stdio: 'ignore' });
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } resolve(); }, 6000);
      p.once('exit', () => { clearTimeout(t); resolve(); });
    });
  };

  // 模拟用户点击窗口右上角 ×（发送原生 WM_CLOSE，才会经过 BrowserWindow 的 close 事件；
  // 渲染进程里直接调用 window.close() 在 Electron 45 中会绕过该事件，不能用于本次测试）
  const closeWindowNatively = async () => {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `$p = Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowHandle -ne 0) { $p.CloseMainWindow() | Out-Null; Write-Output 'OK' } else { Write-Output 'NOHANDLE' }`], { encoding: 'utf8' });
    if (r.stdout.trim() !== 'OK') throw new Error(`未能向窗口发送关闭信号: ${r.stdout}${r.stderr}`);
  };

  await closeWindowNatively();
  await waitFor("document.querySelector('.close-confirm-card')", 5000, '关闭确认弹窗');
  const closeText = await evaluate("document.querySelector('.close-confirm-card')?.innerText || ''");
  if (!closeText.includes('最小化到托盘') || !closeText.includes('直接退出') || !closeText.includes('记住我的选择')) {
    throw new Error(`关闭确认弹窗内容异常: ${closeText.slice(0, 200)}`);
  }
  await sleep(300);
  await screenshot('desktop-close-confirm.png');
  await evaluate("[...document.querySelectorAll('.close-confirm-card button')].find(b => b.textContent.trim() === '取消').click()");
  await waitFor("!document.querySelector('.close-confirm-card')", 3000, '取消关闭');
  step('点击关闭按钮弹出二次确认（最小化到托盘 / 直接退出 / 记住选择）');

  // 记住 → 最小化到托盘
  await closeWindowNatively();
  await waitFor("document.querySelector('.close-confirm-card')", 5000, '再次关闭确认');
  await evaluate("document.querySelector('.close-remember input').click()");
  await evaluate("document.querySelector('.close-tray-btn').click()");
  await waitFor("!document.querySelector('.close-confirm-card')", 3000, '选择最小化到托盘');
  await sleep(600);
  const prefsPath = path.join(dataDir, 'preferences.json');
  const prefsTray = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
  const hiddenAfterTray = await evaluate("document.visibilityState === 'hidden'");
  if (prefsTray.closeAction !== 'tray' || !hiddenAfterTray) throw new Error(`最小化到托盘异常: ${JSON.stringify({ prefsTray, hiddenAfterTray })}`);
  await sleep(400);
  const stillAlive = child.exitCode === null;
  if (!stillAlive) throw new Error('最小化到托盘后进程不应退出');
  step('勾选「记住我的选择」并最小化到托盘：窗口隐藏、进程保持运行、偏好已保存');

  // 再次启动应用（单实例）应唤回已隐藏的窗口
  await launchSecondInstance();
  await waitFor("document.visibilityState === 'visible'", 8000, '从托盘恢复窗口');
  step('再次启动时唤回托盘中的窗口');

  // 已记住托盘：直接点关闭不再弹窗，直接隐藏
  await closeWindowNatively();
  await sleep(700);
  const noPromptAgain = await evaluate("!document.querySelector('.close-confirm-card') && document.visibilityState === 'hidden'");
  if (!noPromptAgain) throw new Error('记住选择后再次关闭仍弹出了确认或未隐藏');
  await launchSecondInstance();
  await waitFor("document.visibilityState === 'visible'", 8000, '再次从托盘恢复窗口');
  step('记住选择后再次关闭不再询问，直接最小化到托盘');

  if (errors.length) throw new Error(`页面出现异常: ${errors.join(' | ')}`);

  // 记住「直接退出」应保存偏好并退出进程（不 await 该调用：应用会立即退出，CDP 响应可能来不及返回）
  evaluate("window.manjiDesktop.answerClose({ action: 'quit', remember: true })").catch(() => {});
  const exited = await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(true);
    const t = setTimeout(() => resolve(false), 8000);
    child.once('exit', () => { clearTimeout(t); resolve(true); });
  });
  if (!exited) throw new Error('选择直接退出后进程未退出');
  const prefsQuit = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
  if (prefsQuit.closeAction !== 'quit') throw new Error(`退出偏好未保存: ${JSON.stringify(prefsQuit)}`);
  step('选择直接退出：保存偏好并正常结束进程');

  console.log('\n桌面端冒烟测试全部通过 ✅');
} catch (err) {
  console.error('\n❌ 冒烟测试失败:', err?.message || err);
  if (logs) console.error('--- Electron 日志 ---\n' + logs.slice(-2500));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill();
  } catch { /* ignore */ }
  await sleep(800);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
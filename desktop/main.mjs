// 漫迹 · 本地版 Electron 主进程
// 启动内置 Express + SQLite 后端（仅监听 127.0.0.1 随机端口），窗口加载本地页面。
// 所有用户数据（数据库、上传图片）都保存在本机，不经过任何服务器。
import { app, BrowserWindow, Menu, dialog, shell, session, ipcMain, clipboard, Tray } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electronUpdater from 'electron-updater';

const { autoUpdater } = electronUpdater;

const APP_ROOT = app.getAppPath(); // 开发时是 desktop/，打包后是 resources/app.asar
const IS_PACKAGED = app.isPackaged;

// 默认内置的高德 Web 服务 Key：优先取环境变量 DEFAULT_AMAP_KEY，其次读取本地未入库的
// default-key.txt（开源仓库不包含真实 Key；普通用户可在设置里填写自己的 Key）
function loadDefaultAmapKey() {
  if (process.env.DEFAULT_AMAP_KEY) return process.env.DEFAULT_AMAP_KEY.trim();
  try {
    const file = path.join(APP_ROOT, 'default-key.txt');
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  } catch { /* ignore */ }
  return '';
}

// ---------------------------------------------------------------------------
// 数据目录（安装版 / 开发调试）→ %APPDATA%\Manji\{data,uploads}
// 可用环境变量 MANJI_DATA_DIR 覆盖数据根目录（自动化测试 / 高级用法）
// ---------------------------------------------------------------------------
app.setName('Manji');
const overrideRoot = (process.env.MANJI_DATA_DIR || '').trim()
  ? path.resolve(process.env.MANJI_DATA_DIR.trim())
  : '';
// 正常使用：%APPDATA%\Manji；测试/高级用法通过 MANJI_DATA_DIR 指定独立目录（同时隔离单实例锁与缓存）
app.setPath('userData', overrideRoot || path.join(app.getPath('appData'), 'Manji'));

const dataRoot = overrideRoot || app.getPath('userData');
const dataDir = path.join(dataRoot, 'data');
const uploadsDir = path.join(dataRoot, 'uploads');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(uploadsDir, { recursive: true });

// 调试辅助：MANJI_DEBUG_PORT=9333 可打开 CDP 端口用于自动化测试；MANJI_DEVTOOLS=1 自动打开开发者工具
if (process.env.MANJI_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(Number(process.env.MANJI_DEBUG_PORT) || 9333));
}

let mainWindow = null;
let tray = null;
let isQuitting = false;
let closePromptOpen = false;
let trayHintShown = false;

/* ------------------------------------------------------------------ */
/* 关闭行为：询问 / 最小化到托盘 / 直接退出（选择可记住）                 */
/* ------------------------------------------------------------------ */

const prefsPath = path.join(dataRoot, 'preferences.json');
let closeAction = null; // null = 每次询问 | 'tray' | 'quit'
let keyNoticeShown = false; // 默认高德 Key 的提醒只弹一次

function loadPreferences() {
  try {
    const p = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    if (p?.closeAction === 'tray' || p?.closeAction === 'quit') closeAction = p.closeAction;
    if (p?.keyNoticeShown === true) keyNoticeShown = true;
  } catch { /* 首次启动或文件损坏：保持默认值 */ }
}

function savePreferences() {
  try {
    fs.writeFileSync(prefsPath, `${JSON.stringify({ closeAction, keyNoticeShown }, null, 2)}\n`);
  } catch (err) {
    console.warn('[manji] 保存偏好失败:', err?.message || err);
  }
}
loadPreferences();

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideToTray() {
  if (!mainWindow) return;
  mainWindow.hide();
  if (tray && !overrideRoot && !trayHintShown && process.platform === 'win32') {
    trayHintShown = true;
    try {
      tray.displayBalloon({
        iconType: 'info',
        title: '漫迹仍在后台运行',
        content: '点击系统托盘中的漫迹图标可重新打开，右键托盘图标可退出。',
      });
    } catch { /* 部分系统不支持气泡提示，忽略 */ }
  }
}

function refreshTrayMenu() {
  if (!tray) return;
  const setMode = (mode) => () => {
    closeAction = mode;
    savePreferences();
    refreshTrayMenu();
  };
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开漫迹', click: showMainWindow },
    { type: 'separator' },
    {
      label: '关闭按钮行为',
      submenu: [
        { label: '每次询问', type: 'radio', checked: closeAction === null, click: setMode(null) },
        { label: '最小化到托盘', type: 'radio', checked: closeAction === 'tray', click: setMode('tray') },
        { label: '直接退出', type: 'radio', checked: closeAction === 'quit', click: setMode('quit') },
      ],
    },
    { type: 'separator' },
    { label: '退出漫迹', click: () => { isQuitting = true; app.quit(); } },
  ]));
}

function destroyTray() {
  const icon = tray;
  tray = null;
  if (icon && !icon.isDestroyed()) icon.destroy();
}

function createTray() {
  if (tray || (overrideRoot && process.env.MANJI_TEST_NO_TRAY === '1')) return;
  try {
    const iconPath = path.join(APP_ROOT, 'build', 'icon.ico');
    tray = new Tray(iconPath);
    tray.setToolTip('漫迹 · 旅行足迹地图');
    tray.on('click', showMainWindow);
    tray.on('double-click', showMainWindow);
    refreshTrayMenu();
  } catch (err) {
    console.warn('[manji] 创建托盘图标失败:', err?.message || err);
    destroyTray();
  }
}

/* ------------------------------------------------------------------ */
/* 自动更新（electron-updater，generic provider：服务器上的 latest.yml）  */
/* ------------------------------------------------------------------ */

const updateState = {
  status: 'idle', // idle | checking | downloading | downloaded | not-available | error
  currentVersion: app.getVersion(),
  version: '',
  percent: 0,
  bytesPerSecond: 0,
  error: '',
  checkedAt: 0,
};
let updaterEnabled = false;
let updateCheckPromise = null;

function broadcastUpdateState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('manji:update-event', { ...updateState, enabled: updaterEnabled });
  }
}

function patchUpdateState(patch) {
  Object.assign(updateState, patch);
  broadcastUpdateState();
}

function initAutoUpdater() {
  updaterEnabled = process.platform === 'win32' && IS_PACKAGED && process.env.MANJI_DISABLE_UPDATE !== '1';
  if (!updaterEnabled) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    patchUpdateState({ status: 'checking', error: '' });
  });
  autoUpdater.on('update-available', (info) => {
    patchUpdateState({ status: 'downloading', version: info?.version || '', percent: 0, bytesPerSecond: 0, error: '' });
  });
  autoUpdater.on('download-progress', (p) => {
    patchUpdateState({
      status: 'downloading',
      percent: Math.max(0, Math.min(100, Math.round(Number(p?.percent) || 0))),
      bytesPerSecond: Number(p?.bytesPerSecond) || 0,
    });
  });
  autoUpdater.on('update-downloaded', (info) => {
    patchUpdateState({
      status: 'downloaded',
      version: info?.version || updateState.version,
      percent: 100,
      checkedAt: Date.now(),
      error: '',
    });
  });
  autoUpdater.on('update-not-available', (info) => {
    patchUpdateState({
      status: 'not-available',
      version: info?.version || updateState.currentVersion,
      percent: 0,
      checkedAt: Date.now(),
      error: '',
    });
  });
  autoUpdater.on('error', (err) => {
    patchUpdateState({ status: 'error', error: String(err?.message || err || '检查更新失败') });
  });

  const runCheck = () => { checkForUpdates().catch(() => {}); };
  // 启动后静默检查一次，之后每 4 小时检查一次；不阻塞窗口显示
  setTimeout(runCheck, 4000);
  setInterval(runCheck, 4 * 60 * 60 * 1000);
}

async function checkForUpdates() {
  if (!updaterEnabled) return { ...updateState };
  // 正在检查/下载/已下载完成时，不重复触发
  if (updateCheckPromise || ['checking', 'downloading', 'downloaded'].includes(updateState.status)) {
    return { ...updateState };
  }
  updateCheckPromise = autoUpdater.checkForUpdates()
    .then((result) => {
      // 没有可用更新时 electron-updater 会立即返回 null 且不一定触发事件，这里补一个状态
      if (!result && updateState.status === 'idle') {
        patchUpdateState({ status: 'not-available', checkedAt: Date.now() });
      }
    })
    .catch((err) => {
      patchUpdateState({ status: 'error', error: String(err?.message || err || '检查更新失败') });
    })
    .finally(() => { updateCheckPromise = null; });
  await updateCheckPromise;
  return { ...updateState };
}

function installDownloadedUpdate() {
  if (updateState.status !== 'downloaded') return false;
  setImmediate(() => {
    try {
      // 静默安装并在更新完成后自动重新启动漫迹
      isQuitting = true;
      autoUpdater.quitAndInstall(true, true);
    } catch (err) {
      isQuitting = false;
      patchUpdateState({ status: 'error', error: String(err?.message || err || '安装更新失败') });
    }
  });
  return true;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return true;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}

async function startBackend() {
  const port = await getFreePort();
  process.env.PORT = String(port);
  process.env.HOST = '127.0.0.1';
  process.env.NODE_ENV = 'production';
  process.env.COOKIE_SECURE = 'false';
  process.env.DATA_DIR = dataDir;
  process.env.UPLOADS_DIR = uploadsDir;
  // 允许本地版用户在设置里填写自己的高德 Key（保存在本机 settings.json）
  process.env.ALLOW_KEY_SETTINGS = '1';
  if (!process.env.AMAP_KEY) {
    const defaultKey = loadDefaultAmapKey();
    if (defaultKey) {
      process.env.AMAP_KEY = defaultKey;
      // 标记当前使用的是站长内置的默认 Key：未填写自己的 Key 时前端会弹窗提醒额度有限
      process.env.AMAP_KEY_IS_OWNER_DEFAULT = '1';
    }
  }

  const entry = pathToFileURL(path.join(APP_ROOT, 'server', 'src', 'index.js')).href;
  // 直接以模块方式在当前进程内启动后端（与网页版同一套 API）
  const { desktopToken } = await import(entry);
  if (!desktopToken) throw new Error('本地足迹册未启动');

  const ok = await waitForServer(port);
  if (!ok) throw new Error('本地服务启动超时');
  return { port, desktopToken };
}

function createWindow({ port, desktopToken }) {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#f4efe6',
    title: '漫迹 · 旅行足迹地图',
    show: false,
    autoHideMenuBar: true,
    icon: path.join(APP_ROOT, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(APP_ROOT, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow = win;

  win.once('ready-to-show', () => {
    win.show();
    if (process.env.MANJI_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' });
  });

  // 站外链接交给系统浏览器；应用内只允许本地服务地址（用 URL.origin 严格比较，避免前缀绕过）
  const origin = `http://127.0.0.1:${port}`;
  const sameOrigin = (url) => {
    try { return new URL(url).origin === origin; } catch { return false; }
  };

  // 本地服务只提供地图页面需要的定位权限，其余（摄像头、麦克风、通知、剪贴板读取等）一律拒绝
  const ses = session.defaultSession;
  // 只向本窗口的回环服务附加临时凭据，不交给渲染进程或外部地图服务。
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    delete headers['X-Manji-Desktop'];
    if (!win.isDestroyed() && details.webContentsId === win.webContents.id && sameOrigin(details.url)) {
      headers['X-Manji-Desktop'] = desktopToken;
    }
    callback({ requestHeaders: headers });
  });
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const requestingUrl = details?.requestingUrl || wc?.getURL?.() || '';
    callback(permission === 'geolocation' && sameOrigin(requestingUrl));
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => (
    permission === 'geolocation' && (sameOrigin(requestingOrigin) || requestingOrigin === origin)
  ));

  const isTrustedSender = (event) => sameOrigin(event.senderFrame?.url || event.sender?.getURL?.() || '');

  // 仅允许本地页面通过 IPC 读取剪贴板（用户点击「读取剪贴板」按钮时触发一次）
  ipcMain.removeHandler('manji:read-clipboard');
  ipcMain.handle('manji:read-clipboard', async (event) => {
    if (!isTrustedSender(event)) return '';
    // Electron 新版 clipboard.readText() 返回 Promise<string>
    const value = await clipboard.readText();
    return typeof value === 'string' ? value.slice(0, 512) : '';
  });

  // 自动更新：查询状态 / 手动检查 / 安装已下载的更新
  ipcMain.removeHandler('manji:update-state');
  ipcMain.handle('manji:update-state', (event) => (isTrustedSender(event) ? { ...updateState, enabled: updaterEnabled } : null));
  ipcMain.removeHandler('manji:update-check');
  ipcMain.handle('manji:update-check', async (event) => {
    if (!isTrustedSender(event)) return null;
    return { ...(await checkForUpdates()), enabled: updaterEnabled };
  });
  ipcMain.removeHandler('manji:update-install');
  ipcMain.handle('manji:update-install', (event) => (isTrustedSender(event) ? installDownloadedUpdate() : false));

  win.webContents.on('did-finish-load', () => broadcastUpdateState());

  // 关闭窗口：按用户选择询问 / 最小化到托盘 / 直接退出
  win.on('close', (event) => {
    if (isQuitting) return;
    if (closeAction === 'tray') {
      event.preventDefault();
      hideToTray();
      return;
    }
    if (closeAction === 'quit') return; // 放行，窗口关闭后应用退出
    event.preventDefault();
    if (closePromptOpen) return;
    closePromptOpen = true;
    win.webContents.send('manji:close-request');
  });

  // Windows 关机/注销时不要拦截关闭
  win.on('query-session-end', () => { isQuitting = true; });
  win.on('session-end', destroyTray);

  ipcMain.removeHandler('manji:close-answer');
  ipcMain.handle('manji:close-answer', (event, choice) => {
    if (!isTrustedSender(event)) return false;
    closePromptOpen = false;
    const action = choice?.action;
    if (!['tray', 'quit', 'cancel'].includes(action)) return false;
    if (choice?.remember && (action === 'tray' || action === 'quit')) {
      closeAction = action;
      savePreferences();
      refreshTrayMenu();
    }
    if (action === 'tray') hideToTray();
    else if (action === 'quit') { isQuitting = true; app.quit(); }
    return true;
  });

  // 默认高德 Key 提醒：只弹一次，记录在 preferences.json 中
  ipcMain.removeHandler('manji:key-notice-shown');
  ipcMain.handle('manji:key-notice-shown', (event) => (isTrustedSender(event) ? keyNoticeShown : true));
  ipcMain.removeHandler('manji:key-notice-mark');
  ipcMain.handle('manji:key-notice-mark', (event) => {
    if (!isTrustedSender(event)) return false;
    if (!keyNoticeShown) {
      keyNoticeShown = true;
      savePreferences();
    }
    return true;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !sameOrigin(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (sameOrigin(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  win.on('closed', () => { mainWindow = null; destroyTray(); });
  win.loadURL(`${origin}/`);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.on('before-quit', () => { isQuitting = true; destroyTray(); });
  app.on('will-quit', destroyTray);

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    try {
      createWindow(await startBackend());
      createTray();
      initAutoUpdater();
      console.log(`[manji] 本地数据目录: ${dataRoot}${IS_PACKAGED ? '' : ' (dev)'}`);
    } catch (err) {
      console.error('[manji] 启动失败:', err);
      dialog.showErrorBox('漫迹启动失败', `本地服务未能启动：\n${err?.message || err}\n\n可尝试关闭杀毒软件拦截或重新安装。`);
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
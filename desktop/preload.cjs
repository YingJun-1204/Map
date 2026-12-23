// 漫迹 · 预加载脚本：只暴露最小化的桌面能力给本地页面
// 1) 读取剪贴板由主进程校验来源后执行，用来一键读取用户刚复制的高德 Key
// 2) 自动更新状态查询、手动检查与安装
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('manjiDesktop', {
  isDesktop: true,
  readClipboardText: () => ipcRenderer.invoke('manji:read-clipboard'),
  updates: {
    getState: () => ipcRenderer.invoke('manji:update-state'),
    check: () => ipcRenderer.invoke('manji:update-check'),
    install: () => ipcRenderer.invoke('manji:update-install'),
    onStateChange: (callback) => {
      ipcRenderer.on('manji:update-event', (_event, state) => {
        try { callback(state); } catch { /* ignore renderer callback errors */ }
      });
    },
  },
  onCloseRequest: (callback) => {
    ipcRenderer.on('manji:close-request', () => {
      try { callback(); } catch { /* ignore renderer callback errors */ }
    });
  },
  answerClose: (choice) => ipcRenderer.invoke('manji:close-answer', choice),
  prefs: {
    getKeyNoticeShown: () => ipcRenderer.invoke('manji:key-notice-shown'),
    markKeyNoticeShown: () => ipcRenderer.invoke('manji:key-notice-mark'),
  },
});
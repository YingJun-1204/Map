// 极简 CDP 驱动：用系统自带的 Edge（无头模式）做界面截图与交互验证，不引入额外依赖
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

export async function launchBrowser({ width = 1440, height = 900, port = 9333 } = {}) {
  const edge = EDGE_PATHS.find((p) => fs.existsSync(p));
  if (!edge) throw new Error('未找到 Microsoft Edge，无法做界面验证');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shj-edge-'));
  const proc = spawn(edge, [
    '--headless=new',
    '--enable-automation',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    '--no-first-run',
    '--disable-extensions',
    '--disable-background-networking',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    'about:blank',
  ], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 60 && !target; i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      target = list.find((t) => t.type === 'page');
    } catch { /* not ready */ }
  }
  if (!target) throw new Error('Edge 调试端口未就绪');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  const errors = [];

  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      if (msg.method === 'Runtime.exceptionThrown') {
        errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'unknown exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
      for (const fn of listeners.get(msg.method) || []) fn(msg.params);
    }
  };

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const once = (method) => new Promise((resolve) => {
    const fn = (params) => {
      listeners.set(method, (listeners.get(method) || []).filter((f) => f !== fn));
      resolve(params);
    };
    listeners.set(method, [...(listeners.get(method) || []), fn]);
  });

  // Edge 在 Windows 可能重启自身，启动进程的 PID 与实际浏览器不同。
  // 先核对独立配置目录，避免端口被占用时操作其他窗口。
  const command = await send('Browser.getBrowserCommandLine').catch(() => null);
  if (!command?.arguments.some(arg => arg.replaceAll('"', '') === '--user-data-dir=' + userDataDir)) {
    ws.close();
    proc.kill();
    throw new Error('调试端口没有连接到本次测试启动的浏览器');
  }
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const api = {
    send,
    on(method, fn) { listeners.set(method, [...(listeners.get(method) || []), fn]); },
    sleep,
    errors,
    async setViewport(w, h, mobile = false) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
    },
    async navigate(url) {
      const loaded = once('Page.loadEventFired');
      await send('Page.navigate', { url });
      await loaded;
      await sleep(700);
    },
    async reload() {
      const loaded = once('Page.loadEventFired');
      await send('Page.reload', { ignoreCache: true });
      await loaded;
      await sleep(700);
    },
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expression, timeout = 15000) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        try {
          if (await api.eval(`!!(${expression})`)) return true;
        } catch { /* keep waiting */ }
        await sleep(200);
      }
      throw new Error(`waitFor 超时: ${expression}`);
    },
    async click(selector) {
      const ok = await api.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
      if (!ok) throw new Error(`找不到元素: ${selector}`);
      await sleep(150);
    },
    async focus(selector) {
      const ok = await api.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); return document.activeElement === el; })()`);
      if (!ok) throw new Error(`无法聚焦: ${selector}`);
      await sleep(150);
    },
    async setInput(selector, value) {
      const ok = await api.eval(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      if (!ok) throw new Error(`找不到输入框: ${selector}`);
      await sleep(80);
    },
    async screenshot(file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      return file;
    },
    async close() {
      // 让实际浏览器退出并回收渲染和 GPU 子进程，不能只终止启动器。
      try { await Promise.race([send('Browser.close'), sleep(1500)]); } catch { /* 已关闭 */ }
      try { ws.close(); } catch { /* ignore */ }
      try { proc.kill(); } catch { /* ignore */ }
      await sleep(300);
      try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }); } catch { /* ignore */ }
    },
  };

  return api;
}
// 仅退出测试脚本自己启动的子进程。优先走应用退出流程，使 Windows 收到托盘删除事件。
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

export async function closeTestApp(child, ws) {
  const alive = () => child.pid && child.exitCode == null && child.signalCode == null;
  if (alive() && ws?.readyState === 1) {
    try {
      ws.send(JSON.stringify({ id: 999999, method: 'Runtime.evaluate', params: {
        expression: "window.manjiDesktop?.answerClose?.({ action: 'quit', remember: false })",
      } }));
    } catch { /* 调试连接可能已经断开 */ }
    for (let i = 0; i < 40 && alive(); i++) await sleep(100);
  }
  ws?.close();
  if (!alive()) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill();
}

// 独立入口，与 Vue、Leaflet 并行。只预取首屏必读请求，失败仍走常规读取。
const reads = new Map();
const web = !window.__TAURI_INTERNALS__ && !window.manjiDesktop?.isDesktop;
if (web) {
  const paths = ['/api/config'];
  if (!localStorage.getItem('manji-pending-logout')) paths.push('/api/auth/me');
  for (const path of paths) {
    reads.set(path, fetch(path, { signal:AbortSignal.timeout(8000) }).catch(() => null));
  }
  // 未使用的登录响应不能在稍后重试、注销或切换账号时重放。
  setTimeout(() => reads.clear(), 8000);
}
export function takeStartupRead(path) {
  const promise = reads.get(path);
  reads.delete(path);
  return promise;
}

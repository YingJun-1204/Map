// 每个效果独立订阅，销毁画布时同时移除监听器。
export function observeMotion(update) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const sync = () => update(document.hidden, media.matches);
  document.addEventListener('visibilitychange', sync);
  media.addEventListener('change', sync);
  sync();
  return () => {
    document.removeEventListener('visibilitychange', sync);
    media.removeEventListener('change', sync);
  };
}

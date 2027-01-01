// 网页草稿只存在当前标签页，绝不写入照片、凭证或跨账号共享的持久缓存。
const prefix = 'manji:draft:';
export function readDraft(key) {
  try {
    if (!key) return null;
    const saved = JSON.parse(sessionStorage.getItem(prefix + key));
    if (saved && Date.now() - saved.time < 86400000) return saved;
    removeDraft(key);
  } catch { /* 存储不可用时仍提供关闭保护 */ }
  return null;
}
export function saveDraft(key, data) {
  if (!key) return;
  try { sessionStorage.setItem(prefix + key, JSON.stringify({ ...data, time: Date.now() })); }
  catch { return false; }
  return true;
}
export function removeDraft(key) {
  try { if (key) sessionStorage.removeItem(prefix + key); } catch {}
}
export function clearPrivateDrafts() {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch {}
}

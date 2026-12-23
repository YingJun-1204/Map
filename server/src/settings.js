// 本地版可选设置：允许用户把自己的高德 Web 服务 Key 保存在本机数据目录的 settings.json 中。
// 网页版不开启（ALLOW_KEY_SETTINGS 未设置），行为与之前完全一致：只读环境变量 AMAP_KEY。
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const SETTINGS_FILE = path.join(config.dataDir, 'settings.json');

/** 仅桌面本地版开启（由 desktop/main.mjs 设置环境变量） */
export const keySettingsEnabled = process.env.ALLOW_KEY_SETTINGS === '1';
/** 当前进程使用的 AMAP_KEY 是否来自桌面版内置的「站长默认 Key」 */
const ownerDefault = process.env.AMAP_KEY_IS_OWNER_DEFAULT === '1';

function readStored() {
  if (!keySettingsEnabled) return '';
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    const key = typeof raw?.amapKey === 'string' ? raw.amapKey.trim() : '';
    return /^[A-Za-z0-9]{16,64}$/.test(key) ? key : '';
  } catch {
    return '';
  }
}

let cached = readStored();

export function maskKey(key) {
  const k = String(key || '');
  if (k.length <= 8) return '*'.repeat(k.length);
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

/** 用户自己填写的 Key（未填写返回空字符串） */
export function getStoredAmapKey() {
  return cached;
}

/** 实际生效的高德 Key：用户自填优先，否则回退环境变量 / 桌面版内置默认 Key */
export function getAmapKey() {
  return cached || config.amapKey;
}

/** 本地版且未填写自己的 Key → 正在使用站长内置默认 Key（可能额度不足） */
export function usingOwnerDefaultKey() {
  return keySettingsEnabled && ownerDefault && !cached && Boolean(config.amapKey);
}

export function amapKeyInfo() {
  const hasCustom = Boolean(cached);
  const key = getAmapKey();
  return {
    keySettingsEnabled,
    usingDefaultKey: usingOwnerDefaultKey(),
    hasCustomKey: hasCustom,
    hasAmap: Boolean(key),
    maskedKey: hasCustom ? maskKey(cached) : '',
  };
}

/** 保存或清除用户自己的 Key（空字符串 = 清除，回退默认 Key） */
export function setStoredAmapKey(key) {
  if (!keySettingsEnabled) throw new Error('当前版本不支持修改高德 Key');
  const val = String(key || '').trim();
  if (!val) {
    cached = '';
    try { fs.rmSync(SETTINGS_FILE, { force: true }); } catch { /* ignore */ }
    return '';
  }
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  const tmp = `${SETTINGS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ amapKey: val }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, SETTINGS_FILE);
  try { fs.chmodSync(SETTINGS_FILE, 0o600); } catch { /* Windows 下忽略 */ }
  cached = val;
  return val;
}
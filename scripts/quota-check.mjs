// 存储配额回归测试：启动一个使用临时数据目录、按样本大小设置配额的独立后端，验证
// 容量接口、正常上传计数、超额 413 与文件清理、编辑「删旧换新」扣减、删除后释放、孤儿文件清理。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = path.join(root, 'server');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manji-quota-'));
const dataDir = path.join(tmp, 'data');
const uploadsDir = path.join(tmp, 'uploads');
const PORT = 3199;
const BASE = `http://127.0.0.1:${PORT}`;

const cosMode = process.env.PHOTO_STORAGE === 'cos';
if (cosMode && !process.env.COS_PREFIX?.startsWith('manji-test/')) throw new Error('需要独立的 COS 测试前缀');
const diskCount = cosMode ? 0 : 2;

const photo = fs.readFileSync(path.join(serverDir, 'seed', 'photos', 'xihu.jpg'));
const thumb = fs.readFileSync(path.join(serverDir, 'seed', 'photos', 'thumbs', 'xihu.jpg'));
const EXPECTED_BYTES = photo.byteLength + thumb.byteLength;
const QUOTA_MB = EXPECTED_BYTES / (1024 * 1024); // 第一组刚好填满配额

let failed = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`✓ ${name}`);
  else { failed += 1; console.log(`✗ ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uploadCount = () => fs.readdirSync(uploadsDir).length;
let cookie = '';
async function call(p, { method = 'GET', json, body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(json); }
  if (body) payload = body;
  const res = await fetch(BASE + p, { method, headers, body: payload });
  for (const c of res.headers.getSetCookie?.() || []) {
    const kv = c.split(';')[0];
    if (kv.startsWith('shj_token=')) cookie = kv;
  }
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function buildForm(fields, { photos = [], thumbs = [], removeIds = [] } = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  photos.forEach((buf, i) => fd.append('photos', new File([buf], `p-${i}.jpg`, { type: 'image/jpeg' }), `p-${i}.jpg`));
  thumbs.forEach((buf, i) => fd.append('thumbs', new File([buf], `t-${i}.jpg`, { type: 'image/jpeg' }), `t-${i}.jpg`));
  if (removeIds.length) fd.append('removePhotoIds', JSON.stringify(removeIds));
  return fd;
}

const fields = { title: '配额测试', address: '', city: '', province: '', lat: '30.25', lng: '120.15', category: '城市', visitDate: '2026-05-01', notes: '' };

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.js'], {
  cwd: serverDir,
  env: {
    ...process.env,
    PHOTO_STORAGE: cosMode ? 'cos' : 'local',
    SMTP_HOST: 'localhost', SMTP_USER: 'quota@example.com', SMTP_PASS: 'test-only',
    EMAIL_TEST_SINK: path.join(tmp, 'mail.jsonl'),
    PORT: String(PORT),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    UPLOADS_DIR: uploadsDir,
    USER_QUOTA_MB: String(QUOTA_MB),
    JWT_SECRET: 'quota-test-secret-0123456789abcdef',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

async function waitReady() {
  for (let i = 0; i < 150; i += 1) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return true;
    } catch { /* not ready */ }
    await sleep(100);
  }
  return false;
}

try {
  if (!(await waitReady())) throw new Error('配额测试后端启动超时');

  const email = 'quota@example.com';
  await call('/api/auth/register-code', { method: 'POST', json: { email } });
  const { code } = JSON.parse(fs.readFileSync(path.join(tmp, 'mail.jsonl'), 'utf8'));
  await call('/api/auth/register', { method: 'POST', json: { email, code, password: 'quota12345' } });

  // 1. 初始容量
  const s0 = await call('/api/account/storage');
  check('容量接口需登录后可访问并返回配额', s0.status === 200 && s0.data.usedBytes === 0 && s0.data.quotaBytes === Math.round(QUOTA_MB * 1024 * 1024) && s0.data.percent === 0, JSON.stringify(s0));
  const anon = await (async () => { const saved = cookie; cookie = ''; const r = await call('/api/account/storage'); cookie = saved; return r; })();
  check('未登录访问容量接口返回 401', anon.status === 401);

  // 2. 正常上传：已用空间精确等于原图+缩略图体积
  const c1 = await call('/api/footprints', { method: 'POST', body: buildForm(fields, { photos: [photo], thumbs: [thumb] }) });
  check('首次上传成功并返回最新容量', c1.status === 201 && c1.data.storage?.usedBytes === EXPECTED_BYTES && c1.data.storage?.photoCount === 1, JSON.stringify(c1).slice(0, 300));
  // 远端对象和事务提交后即可响应，finally 中的本机临时文件清理可能尚在进行。
  for (let i = 0; cosMode && uploadCount() && i < 40; i++) await sleep(25);
  check('上传目录符合存储模式', uploadCount() === diskCount, `当前 ${uploadCount()}`);

  // 3. 超额上传被拒绝（413），文件被清理，数据不变
  const c2 = await call('/api/footprints', { method: 'POST', body: buildForm({ ...fields, title: '超额' }, { photos: [photo], thumbs: [thumb] }) });
  check('超出配额返回 413 并提示已用/配额', c2.status === 413 && /存储空间不足/.test(c2.data?.error || '') && c2.data.error.includes(QUOTA_MB.toFixed(1) + ' MB'), JSON.stringify(c2));
  await sleep(150);
  check('超额上传的文件已清理', uploadCount() === diskCount, `当前 ${uploadCount()}`);
  const s1 = await call('/api/account/storage');
  const list1 = await call('/api/footprints');
  check('超额后容量与足迹数保持不变', s1.data.usedBytes === EXPECTED_BYTES && list1.data.footprints?.length === 1, JSON.stringify(s1.data));

  // 4. 编辑：删掉旧图并上传 1 张新图 → 扣减后可成功
  const fp1 = c1.data.footprint;
  const upd = await call(`/api/footprints/${fp1.id}`, { method: 'PUT', body: buildForm({ ...fields, revision: fp1.revision, title: '删旧换新' }, { photos: [photo], thumbs: [thumb], removeIds: [fp1.photos[0].id] }) });
  await sleep(150);
  check('编辑时删旧换新不超额且成功', upd.status === 200 && upd.data.footprint?.title === '删旧换新' && upd.data.footprint?.photos?.length === 1 && upd.data.storage?.usedBytes === EXPECTED_BYTES, JSON.stringify(upd).slice(0, 300));
  check('换图后上传目录文件数正确', uploadCount() === diskCount, `当前 ${uploadCount()}`);

  // 5. 编辑：不删旧图再加 1 张 → 超额 413，原足迹不变
  const upd2 = await call(`/api/footprints/${fp1.id}`, { method: 'PUT', body: buildForm({ ...fields, revision: upd.data.footprint.revision }, { photos: [photo], thumbs: [thumb] }) });
  await sleep(150);
  const fpAfter = (await call('/api/footprints')).data.footprints?.[0];
  check('编辑追加照片超额返回 413', upd2.status === 413 && /存储空间不足/.test(upd2.data?.error || ''), JSON.stringify(upd2));
  check('超额编辑后原足迹保持不变且新文件已清理', fpAfter?.photos?.length === 1 && uploadCount() === diskCount, `photos=${fpAfter?.photos?.length} files=${uploadCount()}`);

  // 6. 删除足迹后容量归零、文件清空
  const del = await call(`/api/footprints/${fp1.id}`, { method: 'DELETE', json: { revision: fpAfter.revision } });
  await sleep(200);
  check('删除足迹后容量归零', del.status === 200 && del.data.storage?.usedBytes === 0 && del.data.storage?.photoCount === 0, JSON.stringify(del.data));
  check('删除后上传目录清空', uploadCount() === 0, `当前 ${uploadCount()}`);

  // 7. 孤儿文件清理脚本：只清理过期且无引用的文件
  fs.writeFileSync(path.join(uploadsDir, 'orphan-old.jpg'), 'x'.repeat(1024));
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(path.join(uploadsDir, 'orphan-old.jpg'), old, old);
  fs.writeFileSync(path.join(uploadsDir, 'orphan-new.jpg'), 'y'.repeat(1024));
  const env = { ...process.env, DATA_DIR: dataDir, UPLOADS_DIR: uploadsDir };
  const preview = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/cleanup-orphans.mjs'], { cwd: serverDir, env, encoding: 'utf8' });
  check('孤儿清理默认只预览不删除', preview.status === 0 && /发现孤儿文件 1 个/.test(preview.stdout) && fs.existsSync(path.join(uploadsDir, 'orphan-old.jpg')), preview.stdout + preview.stderr);
  const applied = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/cleanup-orphans.mjs', '--apply'], { cwd: serverDir, env, encoding: 'utf8' });
  check('孤儿清理 --apply 删除过期孤儿且保留新文件', applied.status === 0 && !fs.existsSync(path.join(uploadsDir, 'orphan-old.jpg')) && fs.existsSync(path.join(uploadsDir, 'orphan-new.jpg')), applied.stdout + applied.stderr);
} catch (err) {
  failed += 1;
  console.error('配额测试异常:', err);
} finally {
  server.kill();
  await sleep(200);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}

if (failed) {
  console.log(`\n配额检查失败 ${failed} 项`);
  process.exit(1);
}
console.log('\n全部配额检查通过');

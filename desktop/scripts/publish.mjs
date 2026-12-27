// 一键发布 Windows 新版本：自增版本号 → 构建前端 → 同步 → 打包 NSIS → 上传到服务器 → 校验线上 latest.yml
// 用法（在 desktop 目录）：
//   npm run release:win -- --skip-upload    # 本地构建，默认 patch +1
//   npm run release:win -- 1.2.0 --upload   # 经确认后仅从正式 Map/main 上传
// 可用环境变量：
//   MANJI_DEPLOY_KEY    SSH 私钥路径（默认 ~/Desktop/serve/javaAgentKey.pem）
//   MANJI_DEPLOY_HOST   服务器地址（默认 ubuntu@110.42.235.108）
//   MANJI_UPDATE_URL    线上更新目录（默认 https://map.yingzhengyu.cn/download/manji/）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseMode } from './release-policy.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectDir = path.resolve(desktopDir, '..');
const pkgPath = path.join(desktopDir, 'package.json');
const releaseDir = path.join(desktopDir, 'release');

const argv = process.argv.slice(2);
const skipUpload = releaseMode(argv, (...args) =>
  execFileSync('git', args, { cwd: projectDir, encoding: 'utf8' }).trim()) === 'local';
const spec = argv.find((a) => !a.startsWith('--')) || 'patch';

const DEPLOY_KEY = process.env.MANJI_DEPLOY_KEY || path.join(os.homedir(), 'Desktop', 'serve', 'javaAgentKey.pem');
const DEPLOY_HOST = process.env.MANJI_DEPLOY_HOST || 'ubuntu@110.42.235.108';
const UPDATE_URL = process.env.MANJI_UPDATE_URL || 'https://map.yingzhengyu.cn/download/manji/';
const REMOTE_DOWNLOAD_BASE = '/opt/shanhaiji/downloads';
const REMOTE_APP_DIR = `${REMOTE_DOWNLOAD_BASE}/manji`;

const originText = fs.readFileSync(pkgPath, 'utf8');
const pkg = JSON.parse(originText);
const currentVersion = pkg.version;

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v));
  if (!m) throw new Error(`版本号格式不正确: ${v}`);
  return m.slice(1).map(Number);
}
function cmpVersion(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}
function nextVersion(cur, s) {
  if (/^\d+\.\d+\.\d+$/.test(s)) return s;
  const [maj, min, pat] = parseSemver(cur);
  if (s === 'patch') return `${maj}.${min}.${pat + 1}`;
  if (s === 'minor') return `${maj}.${min + 1}.0`;
  if (s === 'major') return `${maj + 1}.0.0`;
  throw new Error(`无法识别的版本参数「${s}」，可用 patch / minor / major / x.y.z`);
}

const next = nextVersion(currentVersion, spec);
if (cmpVersion(next, currentVersion) <= 0) {
  throw new Error(`新版本 ${next} 必须大于当前版本 ${currentVersion}（自动更新只识别更高的版本号）`);
}

const step = (msg) => console.log(`\n==> ${msg}`);
function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: desktopDir,
    env: process.env,
    stdio: 'inherit',
    ...opts,
  });
  if (res.status !== 0) throw new Error(`命令执行失败: ${cmd} ${args.join(' ')}（退出码 ${res.status}）`);
}
function sshArgs(remoteCmd) {
  return ['-i', DEPLOY_KEY, '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes', DEPLOY_HOST, remoteCmd];
}

const exeName = `Manji-${next}-Setup.exe`;
const blockmapName = `${exeName}.blockmap`;
const latestYmlName = 'latest.yml';

let phase = 'prepare';
try {
  step(`发布版本 ${currentVersion} → ${next}`);
  if (!fs.existsSync(DEPLOY_KEY) && !skipUpload) {
    throw new Error(`找不到部署私钥: ${DEPLOY_KEY}（可通过 MANJI_DEPLOY_KEY 指定）`);
  }

  // 写入新版本号（失败时恢复原 package.json）
  pkg.version = next;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  phase = 'build';

  step('构建前端');
  // 直接调用 client 目录里的 vite，避免 Windows 下经过 npm.cmd / shell 时的路径引号问题
  const clientDir = path.join(projectDir, 'client');
  run(process.execPath, [path.join(clientDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: clientDir });

  step('同步后端与前端到桌面端目录');
  run(process.execPath, [path.join(desktopDir, 'scripts', 'sync.mjs')]);

  step('打包 Windows NSIS 安装包（electron-builder）');
  const builderCli = path.join(desktopDir, 'node_modules', 'electron-builder', 'cli.js');
  run(process.execPath, [builderCli, '--win', '--publish', 'never'], {
    env: {
      ...process.env,
      ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
      ELECTRON_BUILDER_BINARIES_MIRROR: process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/',
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    },
  });

  const exePath = path.join(releaseDir, exeName);
  const blockmapPath = path.join(releaseDir, blockmapName);
  const latestPath = path.join(releaseDir, latestYmlName);
  for (const f of [exePath, blockmapPath, latestPath]) {
    if (!fs.existsSync(f)) throw new Error(`打包产物缺失: ${f}`);
  }
  const latestText = fs.readFileSync(latestPath, 'utf8');
  if (!latestText.includes(`version: ${next}`) || !latestText.includes(exeName)) {
    throw new Error(`latest.yml 内容与版本不匹配:\n${latestText}`);
  }
  console.log(`产物就绪:\n  ${exePath} (${(fs.statSync(exePath).size / 1024 / 1024).toFixed(2)} MB)\n  ${blockmapPath}\n  ${latestPath}`);

  if (skipUpload) {
    step('已跳过上传（--skip-upload）');
  } else {
    phase = 'upload';
    step('上传到服务器（先传安装包与 blockmap，最后替换 latest.yml）');
    const stamp = `${next}-${Date.now()}`;
    const remoteStage = `${REMOTE_DOWNLOAD_BASE}/.staging-${stamp}`;
    run('ssh', sshArgs(`mkdir -p ${remoteStage}`));
    run('scp', [
      '-i', DEPLOY_KEY, '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes',
      exePath, blockmapPath, latestPath, `${DEPLOY_HOST}:${remoteStage}/`,
    ]);
    const remoteScript = [
      'set -e',
      `mkdir -p ${REMOTE_APP_DIR}`,
      `mv ${remoteStage}/${exeName} ${REMOTE_APP_DIR}/${exeName}`,
      `mv ${remoteStage}/${blockmapName} ${REMOTE_APP_DIR}/${blockmapName}`,
      `mv ${remoteStage}/${latestYmlName} ${REMOTE_APP_DIR}/${latestYmlName}`,
      `rmdir ${remoteStage}`,
      // 只保留最新 2 个安装包（及对应 blockmap），避免旧版本占满服务器磁盘
      `cd ${REMOTE_APP_DIR}`,
      "ls -1t Manji-*-Setup.exe 2>/dev/null | tail -n +3 | while read -r f; do rm -f -- \"$f\" \"$f.blockmap\"; done",
    ].join('\n');
    run('ssh', sshArgs(remoteScript));

    phase = 'verify';
    step('校验线上 latest.yml 与安装包可访问');
    const baseUrl = UPDATE_URL.endsWith('/') ? UPDATE_URL : `${UPDATE_URL}/`;
    const ymlRes = await fetch(`${baseUrl}${latestYmlName}?t=${Date.now()}`);
    const yml = await ymlRes.text();
    if (!ymlRes.ok || !yml.includes(`version: ${next}`) || !yml.includes(exeName)) {
      throw new Error(`线上 latest.yml 校验失败（HTTP ${ymlRes.status}）:\n${yml.slice(0, 300)}`);
    }
    const exeHead = await fetch(`${baseUrl}${exeName}`, { method: 'HEAD' });
    if (!exeHead.ok) throw new Error(`线上安装包不可访问: ${baseUrl}${exeName}（HTTP ${exeHead.status}）`);
    console.log(`线上版本已更新为 ${next}: ${baseUrl}${latestYmlName}`);
  }
  console.log(`\n发布成功 ✅ 版本 ${next}`);
} catch (err) {
  console.error(`\n发布失败 ❌ ${err?.message || err}`);
  // 打包前/打包阶段的失败：还原 package.json 的版本号，避免仓库状态和产物不一致
  if (phase === 'prepare' || phase === 'build') {
    try { fs.writeFileSync(pkgPath, originText); } catch { /* ignore */ }
  }
  process.exit(1);
}

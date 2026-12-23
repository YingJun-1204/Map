// 一条命令同时启动后端（:3001）与前端开发服务器（:5173）
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const children = [
  { name: 'server', color: '\x1b[36m', args: ['--prefix', path.join(root, 'server'), 'run', 'dev'] },
  { name: 'client', color: '\x1b[35m', args: ['--prefix', path.join(root, 'client'), 'run', 'dev'] },
].map(({ name, color, args }) => {
  const child = spawn(npm, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  const tag = `${color}[${name}]\x1b[0m`;
  const pipe = (stream, out) => {
    let buf = '';
    stream.on('data', (chunk) => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        out.write(`${tag} ${buf.slice(0, i).replace(/\r$/, '')}\n`);
        buf = buf.slice(i + 1);
      }
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => console.log(`${tag} 退出，代码 ${code}`));
  return child;
});

const stop = () => children.forEach((c) => { try { c.kill(); } catch {} });
process.on('SIGINT', () => { stop(); process.exit(0); });
process.on('SIGTERM', () => { stop(); process.exit(0); });
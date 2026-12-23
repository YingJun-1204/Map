import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import { config } from './config.js';

const require = createRequire(import.meta.url);
const failure = (status = 502) => Object.assign(new Error(status === 404 ? '照片不存在' : '照片存储暂时不可用，请稍后重试'), { status });
export function photoName(name) {
  if (!/^[A-Za-z0-9_-]+\.(?:jpe?g|png|webp|gif|avif)$/i.test(name)) throw failure(404);
  return name;
}
export const localPath = (name) => path.join(config.uploadsDir, photoName(name));

export function createStorage(mode = config.storageMode) {
  if (mode === 'local') return {
    id: 'local',
    async read(name) {
      const file = localPath(name);
      const stat = await fs.promises.stat(file).catch(() => { throw failure(404); });
      return { stream: fs.createReadStream(file), size: stat.size };
    },
    async remove(name) { await fs.promises.rm(localPath(name), { force: true }); },
  };
  if (mode !== 'cos' || process.versions.electron) throw new Error('不支持的照片存储模式');
  const { COS_SECRET_ID: SecretId, COS_SECRET_KEY: SecretKey, COS_BUCKET: Bucket, COS_REGION: Region,
    COS_PREFIX: prefix = 'manji/photos' } = process.env;
  if (!SecretId || !SecretKey || !/^[a-z0-9-]+-\d+$/.test(Bucket || '') || !/^[a-z0-9-]+$/.test(Region || '')
      || !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(prefix)) throw new Error('COS 服务端环境变量缺失或格式错误');
  // 桌面端安装包不包含 SDK，也不读取云凭证。
  const COS = require('cos-nodejs-sdk-v5');
  const cos = new COS({ SecretId, SecretKey, Protocol: 'https:', Timeout: 30000, KeepAlive: true });
  const params = (name) => ({ Bucket, Region, Key: prefix + '/' + photoName(name) });
  return {
    id: ['cos', Bucket, Region, prefix].join(':'),
    async put(name, file, type) {
      const body = fs.createReadStream(file);
      try {
        // CAM 未授权分块上传。大于 1 MiB 的照片也必须走简单上传。
        await cos.putObject({ ...params(name), Body: body, ContentType: type, ACL: 'private',
          Headers: { 'x-cos-forbid-overwrite': 'true' } });
      } catch (err) {
        throw failure(err.statusCode === 409 ? 409 : 502);
      } finally { body.destroy(); }
    },
    async read(name) {
      // 临时签名只用于服务端到 COS 的请求。不给浏览器返回可转发的外链。
      const url = cos.getObjectUrl({ ...params(name), Sign: true, Expires: 90 });
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) }).catch(() => { throw failure(); });
      if (!res.ok) {
        await res.body?.cancel();
        throw failure(res.status === 404 ? 404 : 502);
      }
      return { stream: Readable.fromWeb(res.body), size: Number(res.headers.get('content-length')) };
    },
    async remove(name) {
      try { await cos.deleteObject(params(name)); }
      catch (err) { if (err.statusCode !== 404) throw failure(); }
    },
    async assertPrivate(name) {
      const url = cos.getObjectUrl({ ...params(name), Sign: false });
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(12000) });
      await res.body?.cancel();
      if (res.status !== 403) throw new Error('COS 匿名访问检查未通过');
    },
  };
}

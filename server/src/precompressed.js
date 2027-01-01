import path from 'node:path';
import fs from 'node:fs';

// 只为构建时生成的带哈希静态资源协商压缩格式。其余请求交给原来的静态服务。
export function precompressed(dist) {
  const root = path.join(dist,'assets');
  const files = new Set(fs.existsSync(root) ? fs.readdirSync(root).filter(name => name.endsWith('.br')) : []);
  return (req,res,next) => {
    const name = req.path.slice(1);
    if (req.method!=='GET' || !files.has(name+'.br') || req.headers.range ||
        !req.headers['accept-encoding'] || req.acceptsEncodings('br','identity')!=='br') return next();
    res.vary('Accept-Encoding');
    res.type(path.extname(name));
    res.set('Content-Encoding','br');
    res.sendFile(name+'.br', {root, maxAge:'1y', immutable:true}, error => {
      if (!error) return;
      if (res.headersSent) return next(error);
      res.removeHeader('Content-Type');
      res.removeHeader('Content-Encoding');
      next(error.status===404 ? undefined : error);
    });
  };
}

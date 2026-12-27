import { analyzeAlbum } from './exifImport.js';

self.onmessage = async ({ data: files }) => {
  try {
    const result = await analyzeAlbum(files, done => self.postMessage({ done }));
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: err.message || '解析失败' });
  }
};

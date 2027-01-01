import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

export default defineConfig({
  plugins: [vue(), {
    name: 'precompress-assets',
    apply: 'build',
    // 在 Vite 完成模块依赖、样式和资源路径替换之后读取最终产物。
    writeBundle({dir}, bundle) {
      for (const item of Object.values(bundle)) {
        if (!/\.(js|css|wasm)$/.test(item.fileName)) continue;
        const file = path.join(dir, item.fileName);
        const data = fs.readFileSync(file);
        if (data.length < 4096) continue;
        const source = brotliCompressSync(data, {params:{[constants.BROTLI_PARAM_QUALITY]: 10}});
        fs.writeFileSync(file+'.br', source);
      }
    },
  }, {
    name: 'preload-map',
    // 与应用入口并行下载底图引擎，导航和搜索不必等其执行。
    transformIndexHtml(_html, { bundle }) {
      if (!bundle) return;
      return Object.values(bundle)
        .filter(chunk => chunk.type === 'chunk' && ['boot','leaflet', 'MapView', 'mapTiles'].includes(chunk.name))
        .map(chunk => chunk.name==='boot' ? { tag:'script', attrs:{type:'module', async:true, crossorigin:true, src:'/'+chunk.fileName}, injectTo:'head-prepend' } : ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: '/' + chunk.fileName } }));
    },
  }, {
    name:'critical-shell',
    apply:'build',
    transformIndexHtml:{order:'post',handler(html) {
      // 主样式以 preload 高优先下载，先显示独立的纸色外壳。加载完成后再挂载 Vue。
      return html.replace(/<link rel="stylesheet"([^>]*href="[^"]+index-[^"]+.css"[^>]*)>/,
        '<link rel="preload" as="style"$1><link id="app-css" rel="stylesheet" media="print"$1>');
    }},
  }],
  worker: { format: 'es' },
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      '/api': { target: 'http://127.0.0.1:3001', changeOrigin: true },
      '/uploads': { target: 'http://127.0.0.1:3001', changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        // 把不常变动的第三方库单独拆包：业务代码更新后，用户浏览器里的 Vue / Leaflet 缓存依然有效
        manualChunks(id) {
          if (id.endsWith('/src/boot.js')) return 'boot';
          if (id.endsWith('.css') || !id.includes('node_modules')) return undefined;
          if (id.includes('leaflet')) return 'leaflet';
          // exifr 只在打开「相册落痕」时按需加载，不并进首屏 vendor
          if (/[\\/]node_modules[\\/]exifr[\\/]/.test(id)) return undefined;
          if (id.includes('/vue/') || id.includes('@vue/')) return 'vue';
          return 'vendor';
        },
      },
    },
  },
});

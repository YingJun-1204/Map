import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue(), {
    name: 'preload-map',
    // 与应用入口并行下载底图引擎，导航和搜索不必等其执行。
    transformIndexHtml(_html, { bundle }) {
      if (!bundle) return;
      return Object.values(bundle)
        .filter(chunk => chunk.type === 'chunk' && ['leaflet', 'MapView', 'mapTiles'].includes(chunk.name))
        .map(chunk => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: '/' + chunk.fileName } }));
    },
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

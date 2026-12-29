import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  root: '.',
  // Assets served from /assets/* — index.html served from / by FastAPI
  base: '/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(__dirname, 'index.html'),
    },
  },
  plugins: [
    {
      name: 'strip-crossorigin',
      transformIndexHtml(html) {
        // Strip only Vite's bare attributes. Font preloads need the explicit
        // anonymous mode to share the request made by @font-face.
        return html.replace(/\s+crossorigin(?=[\s>])/g, '');
      },
    },
  ],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8000',
      '/apps': 'http://127.0.0.1:8000',
    },
  },
});

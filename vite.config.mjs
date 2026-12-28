import { cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

const api = process.env.LEAFDRAFT_API_URL || 'http://127.0.0.1:8081';
// A local account preview can upgrade only the authenticated drama routes
// while keeping the manuscript API and its long-running jobs on their port.
const dramaPort = Number(loadEnv('development', process.cwd(), 'LEAFDRAFT_DRAMA_API_PORT').LEAFDRAFT_DRAMA_API_PORT);
const proxy = {};
if (Number.isInteger(dramaPort) && dramaPort > 0 && dramaPort <= 65535) {
  proxy['^/api/drama(?:/|[?]|$)'] = 'http://127.0.0.1:' + dramaPort;
}
proxy['/api'] = api;
export default defineConfig({
  root: 'public',
  publicDir: false,
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
  build: {
    outDir: '../dist', emptyOutDir: true, target: 'es2022',
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./public/index.html', import.meta.url)),
        admin: fileURLToPath(new URL('./public/admin.html', import.meta.url)),
        drama: fileURLToPath(new URL('./public/drama.html', import.meta.url)),
        cinema: fileURLToPath(new URL('./public/cinema.html', import.meta.url)),
      },
    },
  },
  plugins: [{
    name: 'leafdraft-runtime-images',
    async closeBundle() {
      await cp(fileURLToPath(new URL('./public/assets', import.meta.url)),
        fileURLToPath(new URL('./dist/assets', import.meta.url)), { recursive: true });
    },
  }],
});

import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // relative asset paths so the built dist/index.html also works from file://
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    // `npm run dev` (vite on :5173) proxies the bridge endpoints to dashboard.py on :8080
    proxy: {
      '/events': 'http://127.0.0.1:8080',
      '/healthz': 'http://127.0.0.1:8080',
      '/command': 'http://127.0.0.1:8080',
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
})

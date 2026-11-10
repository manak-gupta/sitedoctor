import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5175,
    // Same-origin API: /api/* -> the Fastify API with the prefix stripped (Caddy does this in production).
    proxy: {
      '/api': {
        target: process.env.API_URL ?? 'http://localhost:4001',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  build: { sourcemap: true },
});

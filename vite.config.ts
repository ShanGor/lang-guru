import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => ({
  root: 'client',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:8088',
      '/ws': { target: 'ws://127.0.0.1:8088', ws: true },
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: mode !== 'app',
    target: 'es2022',
    rollupOptions: { output: { inlineDynamicImports: true } },
    ...(mode === 'app' ? { lib: { entry: 'app.tsx', formats: ['es'], fileName: () => 'app.js' } } : {}),
  },
}))

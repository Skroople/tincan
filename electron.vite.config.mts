import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: { build: { externalizeDeps: true } },
  // A sandboxed preload must be one CommonJS file.
  preload: { build: { externalizeDeps: false, rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.js' } } } },
  renderer: { plugins: [react()], build: { assetsInlineLimit: 0 } }
})

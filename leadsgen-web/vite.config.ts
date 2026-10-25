import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiTarget = process.env.LEADSGEN_API_TARGET ?? 'http://127.0.0.1:3000'
const edgeProxy: Record<string, string> = process.env.LEADSGEN_API_TARGET
  ? { '/login': apiTarget }
  : {}

export default defineConfig({
  plugins: [tanstackRouter({ target: 'react', autoCodeSplitting: true }), react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    proxy: {
      '/api': apiTarget,
      ...edgeProxy,
    },
  },
})

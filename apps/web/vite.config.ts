import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  // 桌面壳用 app:// 协议按相对路径加载产物，Web 版按根路径部署；相对 base 两边都能用
  base: './',
  resolve: {
    alias: { '@': resolve(import.meta.dirname, 'src') },
  },
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true },
})

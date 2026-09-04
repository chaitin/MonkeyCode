import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// renderer 的 Vite 配置。electron.vite.config.ts 复用它作为 renderer 段；
// 工具链（shadcn CLI 的框架探测、Vitest）也读这个文件。
export default defineConfig({
  resolve: {
    alias: { '@': resolve(import.meta.dirname, 'src/renderer/src') },
  },
  plugins: [react(), tailwindcss()],
})

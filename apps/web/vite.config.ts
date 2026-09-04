import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  // 绝对根路径：app://monkeyai/ 是带 host 的标准协议，深链接（/sessions/x）下资源仍从根解析；Web 版同样按根部署
  base: '/',
  resolve: {
    alias: { '@': resolve(import.meta.dirname, 'src') },
  },
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true },
})

import path from "node:path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const backend = process.env.MONKEYAI_DEV_BACKEND_URL ?? "http://localhost:8080"
const api = process.env.MONKEYAI_DEV_API_URL ?? backend

export default defineConfig({
  base: "/client/",
  plugins: [react()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  build: { target: "chrome86", cssTarget: "chrome86" },
  server: {
    proxy: {
      "^/(api|endpoints)(/|$)": { target: api, changeOrigin: true, ws: true },
      "^/(oauth|v1|mcp)(/|$)": { target: backend, changeOrigin: true },
      "/.well-known/oauth-authorization-server": { target: api, changeOrigin: true },
      // 开发时由原站点提供登录、授权页面及其静态文件。
      "^/(login|client-login|device|assets)(/|[?]|$)": { target: backend, changeOrigin: true },
    },
  },
})

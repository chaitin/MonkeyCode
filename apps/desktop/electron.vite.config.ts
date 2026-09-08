import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

// 桌面壳只构建 main 与 preload。前端是 apps/web，开发时加载它的 dev server，打包时把它的产物装进 Resources/web。
export default defineConfig({
  main: {
    build: { sourcemap: Boolean(process.env.MONKEYAI_RUNTIME_INSPECT_PORT) },
    // workspace 包要打进 main 的产物里，不能 externalize
    plugins: [externalizeDepsPlugin({ exclude: ['@monkeyai/runtime', '@monkeyai/host-bridge'] })],
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@monkeyai/host-bridge'] })],
  },
})

import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

// 桌面壳只构建 main 与 preload。前端是 apps/web，开发时加载它的 dev server，打包时把它的产物装进 Resources/web。
export default defineConfig({
  main: {
    build: {
      sourcemap: Boolean(process.env.MONKEYAI_RUNTIME_INSPECT_PORT),
      // ws 的可选原生加速包。不排除的话 Vite 会把没装的可选依赖换成空对象，ws 以为加载成功，
      // 运行时收到第一帧 32 字节以上的客户端消息就崩（bufferUtil.unmask is not a function）；排除后照常回退到纯 JS 实现
      rollupOptions: { external: ['bufferutil', 'utf-8-validate'] },
    },
    // workspace 包要打进 main 的产物里，不能 externalize
    plugins: [externalizeDepsPlugin({ exclude: ['@monkeyai/runtime', '@monkeyai/design-provider', '@monkeyai/host-bridge', '@monkeyai/capability-kit'] })],
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@monkeyai/host-bridge'] })],
  },
})

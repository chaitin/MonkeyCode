/**
 * [INPUT]: 依赖 electron-vite 与宿主桥、设计能力等工作区包。
 * [OUTPUT]: 构建先安装平台的 main、preload 和设计能力进程入口。
 * [POS]: 桌面编译配置；out 产物和独立 Web 产物由 electron-builder 组合。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { resolve } from 'node:path'

// 桌面壳只构建 main 与 preload。前端是 apps/web，开发时加载它的 dev server，打包时把它的产物装进 Resources/web。
// 运行时是 Go 二进制（scripts/runtime-go.mjs 编到 resources/bin/），不经 Vite。
export default defineConfig({
  main: {
    build: {
      // ws 的可选原生加速包。不排除的话 Vite 会把没装的可选依赖换成空对象，ws 以为加载成功，
      // 收到第一帧 32 字节以上的客户端消息就崩（bufferUtil.unmask is not a function）；排除后照常回退到纯 JS 实现
      rollupOptions: { input: { index: resolve(__dirname, 'src/main-entry.ts') }, external: ['bufferutil', 'utf-8-validate'] },
    },
    // workspace 包要打进 main 的产物里，不能 externalize
    plugins: [externalizeDepsPlugin({ exclude: ['@monkeyai/design-provider', '@monkeyai/host-bridge', '@monkeyai/capability-kit'] })],
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@monkeyai/host-bridge'] })],
  },
})

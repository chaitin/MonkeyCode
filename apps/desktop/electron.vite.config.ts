/**
 * [INPUT]: 依赖 electron-vite、公开 runtime 发行配置、宿主桥及设计能力。
 * [OUTPUT]: 构建平台 main、preload、设计能力和图片 worker 入口；main 内嵌下载根及发行公钥。
 * [POS]: 桌面编译配置；out 产物和独立 Web 产物由 electron-builder 组合。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { resolve } from 'node:path'
import { runtimeInstallerConfig } from '../../scripts/runtime-installer-config.mjs'
import { oemConstants } from '../../scripts/oem-constants.mjs'

// 桌面壳只构建 main 与 preload。前端是 apps/web，开发时加载它的 dev server，打包时把它的产物装进 Resources/web。
// 运行时是 Go 二进制（scripts/runtime-go.mjs 编到 resources/bin/），不经 Vite。
export default defineConfig({
  main: {
    define: {
      __MONKEYAI_CLIENT_FEED__: JSON.stringify(process.env.MONKEYAI_CLIENT_FEED || (process.env.MONKEYAI_OEM_PROFILE?.trim() ? '' : null)),
      __MONKEYAI_RUNTIME_DISTRIBUTION__: JSON.stringify(runtimeInstallerConfig()),
      __MONKEYAI_OEM__: JSON.stringify(oemConstants()),
    },
    build: {
      // ws 的可选原生加速包。不排除的话 Vite 会把没装的可选依赖换成空对象，ws 以为加载成功，
      // 收到第一帧 32 字节以上的客户端消息就崩（bufferUtil.unmask is not a function）；排除后照常回退到纯 JS 实现
      // 原生图片包保留操作内加载边界；modulePath 子构建也继承这一规则。
      rollupOptions: { input: { index: resolve(__dirname, 'src/main-entry.ts') }, external: ['bufferutil', 'utf-8-validate', 'sharp', '@neplex/vectorizer'] },
    },
    // workspace 包要打进 main 的产物里，不能 externalize
    plugins: [externalizeDepsPlugin({ exclude: ['@monkeyai/design-provider', '@monkeyai/host-bridge', '@monkeyai/capability-kit'] })],
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@monkeyai/host-bridge'] })],
  },
})

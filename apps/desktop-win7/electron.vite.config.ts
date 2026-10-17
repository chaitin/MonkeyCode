/**
 * [INPUT]: 依赖兼容入口、共享主进程与固定 Electron 22。
 * [OUTPUT]: 构建 Node 16.17 目标的 main/preload。
 * [POS]: Win7 构建边界；现代 Electron 仅用于共享源码的类型检查，不进入运行产物。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { resolve } from 'node:path'

const bundled = ['@monkeyai/host-bridge', '@monkeyai/capability-kit']
export default defineConfig({
  main: {
    build: { target: 'node16.17', outDir: 'out/main', rollupOptions: { input: { index: resolve(__dirname, 'src/main.ts'), application: resolve(__dirname, '../desktop/src/main/index.ts') }, external: ['bufferutil', 'utf-8-validate'], output: { format: 'cjs' } } },
    plugins: [externalizeDepsPlugin({ exclude: bundled })],
  },
  preload: {
    build: { target: 'node16.17', outDir: 'out/preload', rollupOptions: { input: { index: resolve(__dirname, 'src/preload.ts') }, output: { format: 'cjs' } } },
    plugins: [externalizeDepsPlugin({ exclude: bundled })],
  },
})

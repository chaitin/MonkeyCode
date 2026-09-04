import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import rendererConfig from './vite.config'

export default defineConfig({
  main: {
    // workspace 包要打进 main 的产物里，不能 externalize
    plugins: [externalizeDepsPlugin({ exclude: ['@monkeyai/runtime', '@monkeyai/protocol'] })],
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
  },
  renderer: rendererConfig,
})

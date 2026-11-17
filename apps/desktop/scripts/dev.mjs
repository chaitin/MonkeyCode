/**
 * [INPUT]: 依赖开发包、Linux 独立 Node 准备、electron-vite CLI 与环境清理。
 * [OUTPUT]: 启动支持系统唤起的桌面开发进程，转发参数、信号与退出状态。
 * [POS]: pnpm dev 的桌面入口；macOS 使用项目缓存中的独立开发包。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareDevApp } from './dev-app.mjs'
import { electronEnvironment } from './electron-environment.mjs'
import { prepareNodeRuntime } from '../../../scripts/node-runtime.mjs'

const require = createRequire(import.meta.url)
const desktopDir = fileURLToPath(new URL('..', import.meta.url))
if (process.platform === 'linux') await prepareNodeRuntime(resolve(desktopDir, '../..'), process.arch)
const electronPath = prepareDevApp({ desktopDir, electronPath: require('electron') })
const viteManifest = require('electron-vite/package.json')
const cli = resolve(dirname(require.resolve('electron-vite/package.json')), viteManifest.bin['electron-vite'])
const child = spawn(process.execPath, [cli, 'dev', ...process.argv.slice(2)], {
  cwd: desktopDir,
  stdio: 'inherit',
  env: { ...electronEnvironment(), ELECTRON_EXEC_PATH: electronPath },
})
const interrupt = () => child.kill('SIGINT')
const terminate = () => child.kill('SIGTERM')
process.on('SIGINT', interrupt)
process.on('SIGTERM', terminate)
child.on('error', error => { process.stderr.write(`桌面开发进程启动失败：${error.message}\n`); process.exitCode = 1 })
child.on('exit', (code, signal) => {
  process.off('SIGINT', interrupt)
  process.off('SIGTERM', terminate)
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1)
})

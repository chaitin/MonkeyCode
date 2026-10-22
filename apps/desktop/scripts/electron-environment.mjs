/**
 * [INPUT]: 接收将传给 Electron 子进程的环境变量，以及 electron 包提供的可执行文件路径。
 * [OUTPUT]: 返回移除 ELECTRON_RUN_AS_NODE 的环境对象、仅显式测试开关启用的启动参数，以及按 override 目录解析出的 Electron 可执行文件。
 * [POS]: 桌面冒烟测试共用的进程启动边界；保证 Electron 以桌面应用运行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

export function electronEnvironment(source = process.env) {
  // Windows treats an empty ELECTRON_RUN_AS_NODE as enabled; omit every casing of the key.
  return Object.fromEntries(Object.entries(source).filter(([key]) => key.toUpperCase() !== 'ELECTRON_RUN_AS_NODE'))
}

// 仅供受限 CI 容器中的测试使用；默认保留 Electron sandbox。
export function electronSmokeArguments(entry, source = process.env) {
  return [...(source.MONKEYAI_TEST_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), entry]
}

/**
 * Electron 可执行文件。
 *
 * 设了 ELECTRON_OVERRIDE_DIST_PATH 时不能直接 `require('electron')`：
 *
 *   const p = fs.existsSync(pathFile) ? fs.readFileSync(pathFile, 'utf-8') : undefined
 *   if (process.env.ELECTRON_OVERRIDE_DIST_PATH) return path.join(override, p || 'electron')
 *
 * 那个入口把 override 目录和 `path.txt` 里的相对路径拼起来，而 `path.txt` 由 electron 的 postinstall
 * 写。`path.txt` 缺失时它**既不下载也不报错**，直接返回 `<override>/electron`——spawn 就 ENOENT。
 * mac-arm64 的 job 没设 override，同一个缺失会被 downloadElectron() 自愈，所以只有 mac-x64 报错。
 * 这里按平台直接拼包内相对路径，并确认文件存在，把「缺的是 path.txt 而不是 override 目录」讲清楚。
 */
export function electronBinary({ environment = process.env, platform = process.platform } = {}) {
  const override = environment.ELECTRON_OVERRIDE_DIST_PATH?.trim()
  if (!override) return createRequire(import.meta.url)('electron')
  const relative = { darwin: 'Electron.app/Contents/MacOS/Electron', win32: 'electron.exe' }[platform] ?? 'electron'
  const file = join(override, relative)
  if (!existsSync(file)) throw new Error(`ELECTRON_OVERRIDE_DIST_PATH 下没有 ${relative}：${override}（目录应来自 x64 Electron 解压步骤；这不是 node_modules/electron/path.txt 的问题）`)
  return file
}

/**
 * [INPUT]: 依赖工作区已安装的 electron-builder 签名工具与 sharp 的 Windows x64 预编译包。
 * [OUTPUT]: 提供测试用的真实 PE 夹具：带版本资源的 x64 可执行文件，以及不带版本资源、导入兼容 Win7 的 N-API 插件。
 * [POS]: 仅供测试读取字节，不加载也不执行；pnpm-workspace.yaml 的 supportedArchitectures 让任何主机都装上 win32 包。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const desktop = createRequire(new URL('../apps/desktop/package.json', import.meta.url))

/** @electron/windows-sign 随带的微软 signtool.exe：x64，版本资源齐全 */
export function versionedExecutable() {
  const builder = createRequire(desktop.resolve('electron-builder'))
  const appBuilder = createRequire(builder.resolve('app-builder-lib/package.json'))
  return join(dirname(appBuilder.resolve('@electron/windows-sign/package.json')), 'vendor/signtool.exe')
}

/** sharp 的 win32-x64 原生插件：N-API 导出、导入 libvips，没有版本资源，PE 目标与导入都不超出 Win7 */
export function napiAddon() {
  const directory = join(dirname(createRequire(desktop.resolve('sharp')).resolve('@img/sharp-win32-x64/package')), 'lib')
  const name = readdirSync(directory).find(entry => /^sharp-win32-x64(?:-[\d.]+)?\.node$/.test(entry))
  if (!name) throw new Error(`找不到 sharp 的 Windows x64 插件：${directory}`)
  return join(directory, name)
}

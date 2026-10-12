/**
 * [INPUT]: 依赖目标平台与打包产物的 Resources 目录结构。
 * [OUTPUT]: 提供 Resources/bin 的精确清单、electron-builder 过滤器与顶层条目白名单的核验函数。
 * [POS]: 安装包内容的唯一清单；electron-builder.yml 的 bin 过滤器和打包前后的核验都以它为准。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** 由固定 Go 工具链编出来的程序；打包时逐个读回编译器版本核对 */
export const GO_PROGRAMS = ['ohmyagent', 'monkeyai-runtime', 'monkeyai-browser-host']
/** 由固定 Rust 工具链编出来的程序 */
export const RUST_PROGRAMS = ['office-preview-server']
/** Resources/bin 里随包分发的程序。新增二进制只改这里和 electron-builder.yml 的 bin 过滤器，测试核对两处一致 */
export const BIN_PROGRAMS = [...GO_PROGRAMS, ...RUST_PROGRAMS]
/** 随程序一起放在 bin 里的数据文件 */
export const BIN_DATA_FILES = ['font_subtitution.yaml']

/** 目标平台上程序的文件名 */
export function programFile(name, os) {
  return os === 'win' ? `${name}.exe` : name
}

/** 目标平台的 bin 目录必须恰好包含的文件 */
export function binFiles(os) {
  return [...BIN_PROGRAMS.map(name => programFile(name, os)), ...BIN_DATA_FILES].sort()
}

/** electron-builder.yml 里 bin 的 filter：YAML 不分平台，两种后缀都列出，只有清单上的文件会被复制 */
export const BIN_FILTER = [...BIN_PROGRAMS.flatMap(name => [name, `${name}.exe`]), ...BIN_DATA_FILES]

/** bin 目录与清单的差异；少了装上起不来，多了就是别的分支或旧构建留下的残留 */
export function binDirectoryProblems(directory, os) {
  if (!existsSync(directory)) return [`缺少 bin 目录：${directory}`]
  const expected = binFiles(os)
  const actual = readdirSync(directory).sort()
  return [
    ...expected.filter(name => !actual.includes(name)).map(name => `bin 缺少 ${name}`),
    ...actual.filter(name => !expected.includes(name)).map(name => `bin 混入清单之外的文件：${name}`),
  ]
}

/** Resources 顶层允许出现的条目：electron-builder 自己写的、extraResources 复制的，以及各平台专有的 */
const COMMON_ENTRIES = ['app.asar', 'app.asar.unpacked', 'app-update.yml', 'bin', 'web', 'browser-extension', 'design-expert', 'tray', 'icon.png', 'fonts']
const PLATFORM_ENTRIES = {
  mac: ['icon.icns', 'LICENSE.electron.txt', 'LICENSES.chromium.html', /^[A-Za-z0-9_-]+\.lproj$/],
  win: ['elevate.exe'],
  linux: ['apparmor-profile', 'package-type'],
}

export function resourceEntryAllowed(name, os) {
  const platform = PLATFORM_ENTRIES[os]
  if (!platform) throw new Error(`未知平台：${os}`)
  return COMMON_ENTRIES.includes(name) || platform.some(rule => (rule instanceof RegExp ? rule.test(name) : rule === name))
}

/** 产物 Resources 目录的问题列表：顶层多出清单外的条目，或 bin 与清单不一致 */
export function resourcesProblems(resources, os) {
  if (!existsSync(resources)) return [`缺少 Resources 目录：${resources}`]
  const extras = readdirSync(resources).filter(name => !resourceEntryAllowed(name, os)).sort()
  return [...extras.map(name => `Resources 混入清单之外的条目：${name}`), ...binDirectoryProblems(join(resources, 'bin'), os)]
}

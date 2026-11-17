/**
 * [INPUT]: 依赖目标平台、flavor 与资源目录，包括 WinPTY 子目录及 Linux 独立 Node。
 * [OUTPUT]: 按 flavor 提供 Resources/bin 的精确清单、electron-builder 过滤器与顶层条目白名单的核验函数。
 * [POS]: 安装包内容的唯一清单；electron-builder.yml 的 bin 过滤器和打包前后的核验都以它为准。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** 由固定 Go 工具链编出来的程序；打包时逐个读回编译器版本核对 */
export const GO_PROGRAMS = ['ohmyagent', 'monkeyai-runtime', 'monkeyai-browser-host']
/** 只有 Windows 目标才随包的 Go 程序：DPAPI 是 Windows 的接口，别的平台没有对应能力 */
export const WINDOWS_PROGRAMS = ['monkeyai-dpapi']
/** 由固定 Rust 工具链编出来的程序 */
export const RUST_PROGRAMS = ['office-preview-server']
/** 仅 Linux 随包的独立 Node；不使用 Electron 的 Node 模式 */
export const LINUX_PROGRAMS = ['monkeyai-node']
/** Resources/bin 里随包分发的程序。新增二进制只改这里和 electron-builder.yml 的 bin 过滤器，测试核对两处一致 */
export const BIN_PROGRAMS = [...GO_PROGRAMS, ...WINDOWS_PROGRAMS, ...RUST_PROGRAMS, ...LINUX_PROGRAMS]
/** 随程序一起放在 bin 里的数据文件 */
export const WIN7_GO_PROGRAMS = ['ohmyagent', 'monkeyai-runtime']
export const RUNTIME_LICENSE_FILE = 'monkeyai-runtime-LICENSES.txt'
export const WINPTY_RUNTIME_FILES = ['winpty.dll', 'winpty-agent.exe', 'LICENSE']
export const WIN7_BIN_FILTER = ['ohmyagent.exe', 'monkeyai-runtime.exe', 'office-preview-server.exe', 'font_subtitution.yaml', RUNTIME_LICENSE_FILE, ...WINPTY_RUNTIME_FILES.map(name => 'winpty/' + name)]
export const WIN7_BUILD_FILES = ['engine-build.json', 'runtime-build.json', 'office-build.json']
export const BIN_DATA_FILES = ['font_subtitution.yaml', RUNTIME_LICENSE_FILE]
export const LINUX_DATA_FILES = ['monkeyai-node-LICENSE']

/** 目标平台上程序的文件名 */
export function programFile(name, os) {
  return os === 'win' ? `${name}.exe` : name
}

/** 目标平台上要随包的程序；Windows 多一个 DPAPI 解密程序，其它平台不带它 */
export function binPrograms(os, flavor) {
  if (flavor === 'win7') return [...WIN7_GO_PROGRAMS, ...RUST_PROGRAMS]
  return [...GO_PROGRAMS, ...(os === 'win' ? WINDOWS_PROGRAMS : []), ...RUST_PROGRAMS, ...(os === 'linux' ? LINUX_PROGRAMS : [])]
}

/** 目标平台上由 Go 工具链编出来的程序；打包时按它核对编译器版本 */
export function goPrograms(os, flavor) {
  if (flavor === 'win7') return WIN7_GO_PROGRAMS
  return os === 'win' ? [...GO_PROGRAMS, ...WINDOWS_PROGRAMS] : GO_PROGRAMS
}

/** 目标平台的 bin 目录必须恰好包含的文件；Windows 目标还带 runtime 的 winpty/ 子目录，1809 一代系统没有可用的 ConPTY 时用它 */
export function binFiles(os, flavor) {
  return [...binPrograms(os, flavor).map(name => programFile(name, os)), ...BIN_DATA_FILES, ...(os === 'win' ? WINPTY_RUNTIME_FILES.map(name => 'winpty/' + name) : []), ...(os === 'linux' ? LINUX_DATA_FILES : [])].sort()
}

/**
 * electron-builder.yml 里 bin 的 filter：YAML 不分平台，两种后缀都列出，只有清单上的文件会被复制。
 * 过滤器本身不区分平台，所以 mac/linux 的包里不带 Windows 专有程序是由 binDirectoryProblems 保证的：
 * 打包前 bin 目录必须恰好等于该平台的 binFiles，多出来（哪怕是清单里别的平台的程序）就直接失败。
 */
export const BIN_FILTER = [...BIN_PROGRAMS.filter(name => !LINUX_PROGRAMS.includes(name)).flatMap(name => [name, `${name}.exe`]), ...BIN_DATA_FILES, ...WINPTY_RUNTIME_FILES.map(name => 'winpty/' + name), ...LINUX_PROGRAMS, ...LINUX_DATA_FILES]

/** bin 目录与清单的差异；少了装上起不来，多了就是别的分支或旧构建留下的残留。清单按平台取，Windows 才有 DPAPI 解密程序 */
export function binDirectoryProblems(directory, os, flavor) {
  if (!existsSync(directory)) return [`缺少 bin 目录：${directory}`]
  const expected = binFiles(os, flavor)
  const actual = [], invalid = []
  const visit = (path, prefix = '') => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const name = prefix + entry.name
      if (entry.isSymbolicLink()) { invalid.push(`bin 不允许符号链接：${name}`); actual.push(name) }
      else if (entry.isDirectory() && expected.some(file => file.startsWith(name + '/'))) visit(join(path, entry.name), name + '/')
      else {
        actual.push(name)
        if (expected.includes(name) && !entry.isFile()) invalid.push(`bin 文件不是普通文件：${name}`)
      }
    }
  }
  visit(directory)
  return [
    ...invalid,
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

export function resourceEntryAllowed(name, os, flavor) {
  if (flavor === 'win7') return ['app.asar', 'app.asar.unpacked', 'app-update.yml', 'bin', 'web', 'tray', 'icon.png', 'fonts', 'build', 'licenses', 'elevate.exe'].includes(name)
  const platform = PLATFORM_ENTRIES[os]
  if (!platform) throw new Error(`未知平台：${os}`)
  return COMMON_ENTRIES.includes(name) || platform.some(rule => (rule instanceof RegExp ? rule.test(name) : rule === name))
}

/** 产物 Resources 目录的问题列表：顶层多出清单外的条目，或 bin 与清单不一致 */
export function resourcesProblems(resources, os, flavor) {
  if (!existsSync(resources)) return [`缺少 Resources 目录：${resources}`]
  const extras = readdirSync(resources).filter(name => !resourceEntryAllowed(name, os, flavor)).sort()
  return [...extras.map(name => `Resources 混入清单之外的条目：${name}`), ...binDirectoryProblems(join(resources, 'bin'), os, flavor)]
}

/**
 * 鸿蒙 HAP 的 electron/libs/arm64-v8a 必须恰好包含这些文件。
 * 前 4 个来自官方 Electron OHOS 运行时（镜像里的 ${HARMONY_RUNTIME_DIR}/libs），
 * 其余由 scripts/*.mjs 编译产出。清单之外的文件说明有残留或漏了复制，打包前直接失败。
 */
export const OHOS_LIBS = [
  'libelectron.so',
  'libadapter.so',
  'libffmpeg.so',
  'libvk_swiftshader.so',
  'monkeyai-runtime',
  'ohmyagent',
  'office-preview-server',
  'rg',
  'font_subtitution.yaml',
  'vectorizer/vectorizer.node',
  'deviceinfo.node',
  'fileshare.node',
]

/** libs 目录与清单的差异；缺一个就装上起不来，多一个是上一次构建的残留 */
export function ohosLibsProblems(directory) {
  if (!existsSync(directory)) return [`缺少 libs 目录：${directory}`]
  const actual = new Set()
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(dir, entry.name), rel)
      else actual.add(rel)
    }
  }
  walk(directory, '')
  return [
    ...OHOS_LIBS.filter(name => !actual.has(name)).map(name => `libs 缺少 ${name}`),
    ...[...actual].filter(name => !OHOS_LIBS.includes(name)).map(name => `libs 混入清单之外的文件：${name}`),
  ]
}

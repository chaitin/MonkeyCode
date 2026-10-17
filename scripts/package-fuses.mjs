/**
 * [INPUT]: 依赖 @electron/fuses 与打包产物的二进制及 Info.plist。
 * [OUTPUT]: 提供按 flavor 选择的产物路径、fuses 解码及可用开关核验。
 * [POS]: 打包后的安全开关验证器；package.mjs 在发行签名核验前调用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import { desktopDirectory } from './package-config.mjs'

// 打包后核对 Electron fuses：electron-builder 按 electron-builder.yml 的 electronFuses 改写二进制，
// 这里用 @electron/fuses 把产物里的实际状态读回来，和期望逐项比对，不一致就让打包失败。
// 关掉的三项防止本机其它进程借用应用的签名身份执行任意代码；asar 完整性校验防止篡改应用代码。

/** 期望的 fuse 状态：键名与 @electron/fuses 的 FuseV1Options 一致 */
export const EXPECTED_FUSES = {
  RunAsNode: false,
  EnableCookieEncryption: true,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
  LoadBrowserProcessSpecificV8Snapshot: false,
  GrantFileProtocolExtraPrivileges: false,
}

/** 交给 @electron/fuses 的路径：macOS 传 .app 包，它自己定位到 Electron Framework；其它平台传主可执行文件 */
export function electronBinary(output, target, productName = 'MonkeyAI', executableName = 'monkeyai') {
  if (target.os === 'mac') return join(output, target.arch === 'arm64' ? 'mac-arm64' : 'mac', `${productName}.app`)
  if (target.os === 'win') return join(output, target.arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked', `${productName}.exe`)
  return join(output, target.arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked', executableName)
}

/** macOS 的 asar 完整性哈希写在 Info.plist 里；没有这一项，校验开关开了也拦不住篡改 */
export function asarIntegrityPlist(output, target, productName = 'MonkeyAI') {
  return join(output, target.arch === 'arm64' ? 'mac-arm64' : 'mac', `${productName}.app`, 'Contents', 'Info.plist')
}

/** 把 @electron/fuses 返回的线上状态（FuseState 数值）整理成 { 名称: boolean }；未知或 removed 的按 null */
export function decodeFuseWire(wire, options, states) {
  const decoded = {}
  for (const [name, index] of Object.entries(options)) {
    if (typeof index !== 'number') continue
    const state = wire[index]
    decoded[name] = state === states.ENABLE ? true : state === states.DISABLE ? false : null
  }
  return decoded
}

/** 期望与实际的差异列表；空数组表示全部一致 */
export function fuseMismatches(actual, expected = EXPECTED_FUSES) {
  const problems = []
  for (const [name, wanted] of Object.entries(expected)) {
    if (actual[name] !== wanted) problems.push(`${name}: 期望 ${wanted ? 'enabled' : 'disabled'}，实际 ${actual[name] === null || actual[name] === undefined ? 'unknown' : actual[name] ? 'enabled' : 'disabled'}`)
  }
  return problems
}

export async function verifyFuses(project, target, output = join(desktopDirectory(project, target), 'dist')) {
  const desktop = desktopDirectory(project, target)
  const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'))
  const binary = electronBinary(output, target, pkg.productName ?? 'MonkeyAI')
  if (!existsSync(binary)) throw new Error(`找不到用于核对 fuses 的 Electron 二进制：${binary}`)
  const load = createRequire(join(desktop, 'package.json'))
  const fuses = load('@electron/fuses')
  // FuseState 没有从包入口导出，只能从 dist/constants 取
  const { FuseState } = load('@electron/fuses/dist/constants')
  const wire = await fuses.getCurrentFuseWire(binary)
  const actual = decodeFuseWire(wire, fuses.FuseV1Options, FuseState)
  const expected = expectedFuses(target)
  const problems = fuseMismatches(actual, expected)
  if (target.os === 'mac') {
    const plist = asarIntegrityPlist(output, target, pkg.productName ?? 'MonkeyAI')
    if (!existsSync(plist) || !readFileSync(plist, 'utf8').includes('ElectronAsarIntegrity')) problems.push('Info.plist 缺少 ElectronAsarIntegrity，asar 完整性校验没有生效')
  }
  if (problems.length) throw new Error(`Electron fuses 与期望不符：\n  ${problems.join('\n  ')}`)
  console.log(`[package] fuses 核对通过：${Object.keys(expected).length} 项`)
  return actual
}

/** Electron 22 没有文件协议 fuse，Windows asar 完整性位也不代表运行时会校验。 */
export function expectedFuses(target = {}) {
  if (target.flavor !== 'win7') return EXPECTED_FUSES
  const { GrantFileProtocolExtraPrivileges: _unavailable, ...expected } = EXPECTED_FUSES
  return expected
}

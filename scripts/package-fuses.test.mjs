/**
 * [INPUT]: 依赖 fuses 验证函数、@electron/fuses 枚举和打包配置。
 * [OUTPUT]: 验证安全开关、配置一致性及平台产物路径。
 * [POS]: fuses 验证器的单元测试；不修改应用二进制。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { EXPECTED_FUSES, asarIntegrityPlist, decodeFuseWire, electronBinary, fuseMismatches } from './package-fuses.mjs'

const load = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const fuses = { ...load('@electron/fuses'), ...load('@electron/fuses/dist/constants') }

test('expected fuses cover every V1 option the library knows and match electron-builder.yml', () => {
  const options = Object.entries(fuses.FuseV1Options).filter(([, value]) => typeof value === 'number').map(([name]) => name)
  assert.deepEqual(Object.keys(EXPECTED_FUSES).sort(), options.sort())
  const yml = new URL('../apps/desktop/electron-builder.yml', import.meta.url)
  const config = createRequire(import.meta.url)('fs').readFileSync(yml, 'utf8')
  for (const [name, wanted] of Object.entries(EXPECTED_FUSES)) {
    const key = name[0].toLowerCase() + name.slice(1)
    assert.match(config, new RegExp(`^\\s+${key}: ${wanted}$`, 'm'), `electron-builder.yml 里 ${key} 应为 ${wanted}`)
  }
})

test('fuse wire states decode to booleans and mismatches are reported by name', () => {
  const { FuseV1Options: O, FuseState: S } = fuses
  const wire = { [O.RunAsNode]: S.DISABLE, [O.EnableCookieEncryption]: S.ENABLE, [O.EnableNodeOptionsEnvironmentVariable]: S.DISABLE, [O.EnableNodeCliInspectArguments]: S.DISABLE, [O.EnableEmbeddedAsarIntegrityValidation]: S.ENABLE, [O.OnlyLoadAppFromAsar]: S.ENABLE, [O.LoadBrowserProcessSpecificV8Snapshot]: S.DISABLE, [O.GrantFileProtocolExtraPrivileges]: S.DISABLE }
  const actual = decodeFuseWire(wire, O, S)
  assert.deepEqual(actual, EXPECTED_FUSES)
  assert.deepEqual(fuseMismatches(actual), [])
  // 默认出厂状态：RunAsNode 开着、完整性校验关着，应该被指出来
  const factory = decodeFuseWire({ ...wire, [O.RunAsNode]: S.ENABLE, [O.EnableEmbeddedAsarIntegrityValidation]: S.DISABLE, [O.OnlyLoadAppFromAsar]: S.REMOVED }, O, S)
  const problems = fuseMismatches(factory)
  assert.equal(problems.length, 3)
  assert.match(problems.join('\n'), /RunAsNode: 期望 disabled，实际 enabled/)
  assert.match(problems.join('\n'), /OnlyLoadAppFromAsar: 期望 enabled，实际 unknown/)
})

test('binary and plist paths follow electron-builder output layout for every target', () => {
  // macOS 传 .app 包路径：@electron/fuses 只对以 .app 结尾的路径正确定位 Electron Framework
  // 期望值用 join 拼：这组测试也在 Windows 的 tag 流水线上跑，分隔符不能写死
  assert.equal(electronBinary('/out', { os: 'mac', arch: 'arm64' }), join('/out', 'mac-arm64/MonkeyAI.app'))
  assert.equal(electronBinary('/out', { os: 'mac', arch: 'x64' }), join('/out', 'mac/MonkeyAI.app'))
  assert.equal(electronBinary('/out', { os: 'win', arch: 'x64' }), join('/out', 'win-unpacked/MonkeyAI.exe'))
  assert.equal(electronBinary('/out', { os: 'linux', arch: 'x64' }), join('/out', 'linux-unpacked/monkeyai'))
  assert.equal(electronBinary('/out', { os: 'linux', arch: 'arm64' }), join('/out', 'linux-arm64-unpacked/monkeyai'))
  assert.equal(asarIntegrityPlist('/out', { os: 'mac', arch: 'arm64' }), join('/out', 'mac-arm64/MonkeyAI.app/Contents/Info.plist'))
})

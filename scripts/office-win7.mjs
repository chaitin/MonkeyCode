/**
 * [INPUT]: 依赖 docserver 源码、固定 nightly、rust-src 与 Windows MSVC。
 * [OUTPUT]: 构建 tier 3 Win7 Office 服务、字体映射和来源记录。
 * [POS]: 兼容 Office 构建入口；隔离 Cargo 输出，不修改 vendor 源码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest, inspectRustBinary, nativeMsvc, officeLock, rustEnvironment, rustVersion, treeHash } from './rust-win7.mjs'
import { isMain } from './is-main.mjs'

export function buildWin7Office(project = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  const msvc = nativeMsvc()
  const source = join(project, 'vendor/docserver')
  const crate = join(source, 'office-preview-server')
  const target = join(project, '.cache/office-win7/target')
  const before = treeHash(source)
  const env = rustEnvironment(officeLock.channel, source, target)
  const compiler = rustVersion(officeLock.channel, env)
  execFileSync('cargo', ['build', '--locked', '--release', '--target', officeLock.target, '-Zbuild-std=std,panic_abort'], { cwd: crate, env, stdio: 'inherit' })
  if (treeHash(source) !== before) throw new Error('Office source changed during build')
  const data = readFileSync(join(target, officeLock.target, 'release/office-preview-server.exe'))
  const pe = inspectRustBinary(data, 'office-preview-server')
  const output = join(project, 'apps/desktop-win7/resources/bin/win-x64')
  const records = join(project, 'apps/desktop-win7/resources/build')
  mkdirSync(output, { recursive: true }); mkdirSync(records, { recursive: true })
  writeFileSync(join(output, 'office-preview-server.exe'), data)
  copyFileSync(join(source, 'font_subtitution.yaml'), join(output, 'font_subtitution.yaml'))
  const record = { schema: 1, flavor: 'win7', program: 'office-preview-server', sourceSha256: before, cargoLockSha256: digest(readFileSync(join(crate, 'Cargo.lock'))), channel: officeLock.channel, target: officeLock.target, compiler, msvc, crtStatic: true, buildStd: ['std', 'panic_abort'], win32Winnt: '0x0601', sha256: digest(data), ...pe, win7Acceptance: 'pending' }
  writeFileSync(join(records, 'office-build.json'), JSON.stringify(record, null, 2) + '\n')
  console.log(`Built Win7 Office server: SHA256 ${record.sha256}`)
  return record
}
if (isMain(import.meta.url)) buildWin7Office()

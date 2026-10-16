/**
 * [INPUT]: 依赖 docserver 源码、固定 Rust/MSVC 或经过校验的独立构建产物。
 * [OUTPUT]: 构建或暂存 Win7 Office 服务、字体映射和来源记录。
 * [POS]: 兼容 Office 的构建与输入边界；Mac 可复用 Windows 产物，缓存独立于组包输出。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest, inspectRustBinary, nativeMsvc, officeLock, rustEnvironment, rustVersion, treeHash } from './rust-win7.mjs'
import { isMain } from './is-main.mjs'

export const officeOutput = project => join(project, '.cache/office-win7/output')

/** 预编译输入必须对应当前源码、固定工具链和未签名负载，不能只凭文件名复用。 */
export function inspectWin7Office(project, directory) {
  const record = JSON.parse(readFileSync(join(directory, 'office-build.json'), 'utf8'))
  const data = readFileSync(join(directory, 'office-preview-server.exe'))
  const font = readFileSync(join(directory, 'font_subtitution.yaml'))
  const source = join(project, 'vendor/docserver')
  if (record.schema !== 1 || record.flavor !== 'win7' || record.program !== 'office-preview-server'
    || record.channel !== officeLock.channel || record.target !== officeLock.target
    || typeof record.compiler !== 'string' || !record.compiler.startsWith(`rustc ${officeLock.rustVersion} `)
    || record.msvc?.kind !== 'windows-msvc' || record.crtStatic !== true || record.win32Winnt !== officeLock.win32Winnt
    || JSON.stringify(record.buildStd) !== JSON.stringify(officeLock.buildStd)) throw new Error('Win7 Office compiler configuration does not match the lock')
  if (record.sourceSha256 !== treeHash(source) || record.cargoLockSha256 !== digest(readFileSync(join(source, 'office-preview-server/Cargo.lock')))) throw new Error('Win7 Office input was built from different source; rebuild it')
  if (record.sha256 !== digest(data) || record.payloadSha256 !== inspectRustBinary(data, 'office-preview-server').payloadSha256) throw new Error('Win7 Office input digest mismatch')
  if (!font.equals(readFileSync(join(source, 'font_subtitution.yaml')))) throw new Error('Win7 Office font mapping does not match the source')
  return { data, font, record }
}

export function stageWin7Office(project, directory) {
  const { data, font, record } = inspectWin7Office(project, directory)
  const output = join(project, 'apps/desktop-win7/resources/bin/win-x64')
  const records = join(project, 'apps/desktop-win7/resources/build')
  mkdirSync(output, { recursive: true }); mkdirSync(records, { recursive: true })
  writeFileSync(join(output, 'office-preview-server.exe'), data)
  writeFileSync(join(output, 'font_subtitution.yaml'), font)
  writeFileSync(join(records, 'office-build.json'), JSON.stringify(record, null, 2) + '\n')
  return record
}

export function buildWin7Office(project = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  const supplied = process.env.MONKEYAI_WIN7_OFFICE_DIR
  if (supplied || process.platform !== 'win32') return stageWin7Office(project, supplied || officeOutput(project))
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
  const output = officeOutput(project)
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, 'office-preview-server.exe'), data)
  copyFileSync(join(source, 'font_subtitution.yaml'), join(output, 'font_subtitution.yaml'))
  const record = { schema: 1, flavor: 'win7', program: 'office-preview-server', sourceSha256: before, cargoLockSha256: digest(readFileSync(join(crate, 'Cargo.lock'))), channel: officeLock.channel, target: officeLock.target, compiler, msvc, crtStatic: true, buildStd: ['std', 'panic_abort'], win32Winnt: '0x0601', sha256: digest(data), ...pe, win7Acceptance: 'pending' }
  writeFileSync(join(output, 'office-build.json'), JSON.stringify(record, null, 2) + '\n')
  console.log(`Built Win7 Office server: SHA256 ${record.sha256}`)
  return stageWin7Office(project, output)
}
if (isMain(import.meta.url)) buildWin7Office()

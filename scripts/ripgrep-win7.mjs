/**
 * [INPUT]: 依赖锁定 ripgrep 源码、Rust 1.77.2、MSVC 原生或 LLVM 交叉构建与 PE 门禁。
 * [OUTPUT]: 构建静态 CRT 的 ripgrep 并生成不改子模块的 Go embed overlay。
 * [POS]: Win7 引擎的搜索工具供应；摘要、源码和编译环境不符即失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { digest, inspectRustBinary, inspectRustBuildHost, rustBuildEnvironment, rustVersion } from './rust-win7.mjs'
import { msvcLockSha256 } from './msvc-win7.mjs'
import { isMain } from './is-main.mjs'
import { extractArchive } from './tar-extract.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const lockFile = new URL('../build/toolchains/ripgrep-win7.lock.json', import.meta.url)
export const ripgrepLock = JSON.parse(readFileSync(lockFile, 'utf8'))
const sourceText = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const recipeSha256 = () => digest(sourceText(lockFile) + sourceText(fileURLToPath(import.meta.url)) + sourceText(new URL('./rust-win7.mjs', import.meta.url)) + sourceText(new URL('./msvc-win7.mjs', import.meta.url)) + msvcLockSha256)
export const ripgrepOutput = join(root, '.cache/ripgrep-win7/output')

export function inspectWin7Ripgrep(directory) {
  const record = JSON.parse(readFileSync(join(directory, 'ripgrep-build.json'), 'utf8'))
  const data = readFileSync(join(directory, 'rg.exe'))
  if (record.recipeSha256 !== recipeSha256() || record.sourceSha256 !== ripgrepLock.sourceSha256 || record.rust !== ripgrepLock.rust || record.sha256 !== digest(data)) throw new Error('Win7 ripgrep build provenance or digest mismatch')
  if (record.version !== ripgrepLock.version || record.cargoLockSha256 !== ripgrepLock.cargoLockSha256 || record.target !== ripgrepLock.target || JSON.stringify(record.features) !== JSON.stringify(ripgrepLock.features) || record.crtStatic !== true || record.win32Winnt !== '0x0601') throw new Error('Unexpected ripgrep compiler configuration')
  inspectRustBuildHost(record.msvc)
  inspectRustBinary(data, 'embedded ripgrep')
  return { record, data }
}

export async function buildWin7Ripgrep({ output = ripgrepOutput } = {}) {
  const cache = join(root, '.cache/ripgrep-win7')
  mkdirSync(cache, { recursive: true })
  const archive = join(cache, 'ripgrep-14.1.1.tar.gz')
  if (!existsSync(archive)) {
    const response = await fetch(ripgrepLock.sourceUrl, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new Error(`ripgrep source download failed: ${response.status}`)
    const data = Buffer.from(await response.arrayBuffer())
    if (digest(data) !== ripgrepLock.sourceSha256) throw new Error('ripgrep source archive digest mismatch')
    writeFileSync(archive, data)
  }
  if (digest(readFileSync(archive)) !== ripgrepLock.sourceSha256) throw new Error('Cached ripgrep source digest mismatch')
  const staging = mkdtempSync(join(cache, 'source-'))
  const source = join(staging, 'ripgrep-14.1.1')
  try {
    // HomebrewFormula 是指向 pkg/brew 的符号链接，Windows runner 没有创建链接的权限；
    // 它不参与编译，解包时直接排除
    extractArchive(archive, staging, { exclude: ['ripgrep-14.1.1/HomebrewFormula'] })
    if (digest(readFileSync(join(source, 'Cargo.lock'))) !== ripgrepLock.cargoLockSha256) throw new Error('Unexpected ripgrep Cargo.lock')
    const target = join(staging, 'target')
    const { env, record: msvc } = rustBuildEnvironment(ripgrepLock.rust, source, target)
    const compiler = rustVersion(ripgrepLock.rust, env)
    execFileSync('cargo', ['build', '--locked', '--release', '--target', ripgrepLock.target, '--features', ripgrepLock.features.join(',')], { cwd: source, env, stdio: 'inherit' })
    const file = join(target, ripgrepLock.target, 'release/rg.exe')
    const data = readFileSync(file)
    const pe = inspectRustBinary(data, 'ripgrep')
    const record = { schema: 2, version: ripgrepLock.version, sourceSha256: ripgrepLock.sourceSha256, cargoLockSha256: ripgrepLock.cargoLockSha256, recipeSha256: recipeSha256(), rust: ripgrepLock.rust, compiler, msvc, win32Winnt: '0x0601', target: ripgrepLock.target, features: ripgrepLock.features, crtStatic: true, sha256: digest(data), bytes: data.length, ...pe, win7Acceptance: 'pending' }
    mkdirSync(output, { recursive: true })
    copyFileSync(file, join(output, 'rg.exe'))
    writeFileSync(join(output, 'ripgrep-build.json'), JSON.stringify(record, null, 2) + '\n')
    for (const name of ['COPYING', 'UNLICENSE', 'LICENSE-MIT']) copyFileSync(join(source, name), join(output, name))
    inspectWin7Ripgrep(output)
    return output
  } finally { rmSync(staging, { recursive: true, force: true }) }
}

export async function prepareRipgrepOverlay(source, directory) {
  const input = process.env.MONKEYAI_WIN7_RIPGREP_DIR || ripgrepOutput
  if (!process.env.MONKEYAI_WIN7_RIPGREP_DIR) {
    try { inspectWin7Ripgrep(input) } catch { await buildWin7Ripgrep() }
  }
  const { data, record } = inspectWin7Ripgrep(input)
  const asset = join(source, 'internal/ripgrep/asset_windows.go')
  const compressedFile = join(source, 'internal/ripgrep/assets/rg_windows_amd64.gz')
  if (digest(sourceText(asset)) !== ripgrepLock.originalAssetSourceSha256 || digest(readFileSync(compressedFile)) !== ripgrepLock.originalCompressedSha256) throw new Error('Upstream embedded ripgrep changed; review the Win7 overlay before building')
  const replacement = readFileSync(asset, 'utf8').replace(ripgrepLock.originalExecutableSha256, record.sha256)
  const compressed = gzipSync(data, { level: 9 })
  const goFile = join(directory, 'asset_windows.go'), gzipFile = join(directory, 'rg_windows_amd64.gz'), overlay = join(directory, 'ripgrep-overlay.json')
  writeFileSync(goFile, replacement)
  writeFileSync(gzipFile, compressed)
  writeFileSync(overlay, JSON.stringify({ Replace: { [asset]: goFile, [compressedFile]: gzipFile } }))
  return { overlay, compressed, record: { ...record, compressedSha256: digest(compressed), compressedBytes: compressed.length }, licenseDirectory: input }
}

if (isMain(import.meta.url)) await buildWin7Ripgrep()

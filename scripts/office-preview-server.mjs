// 把 Rust 预览服务（mso-preview-server 的 office-preview-server crate）编成当前（或指定）平台的二进制，
// 放到 apps/desktop/resources/bin/<os>-<arch>/，与引擎、runtime 同一目录，
// electron-builder 再按 ${os}-${arch} 复制到 Resources/bin/。
//
//   node scripts/office-preview-server.mjs                      当前平台
//   node scripts/office-preview-server.mjs --os win --arch x64  交叉编译（需 rustup 装有对应 target）
//
// 与 runtime-go.mjs 不同，Rust 的交叉编译依赖 target 工具链，非本机目标会走 `cargo build --target`。
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Rust 交叉编译三元组；与 runtime-go.mjs 的 os/arch 命名保持一致 */
export const RUST_TARGETS = {
  'mac-x64': 'x86_64-apple-darwin',
  'mac-arm64': 'aarch64-apple-darwin',
  'win-x64': 'x86_64-pc-windows-msvc',
  'win-arm64': 'aarch64-pc-windows-msvc',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
}

const host = {
  os: { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform] ?? process.platform,
  arch: process.arch === 'arm64' ? 'arm64' : 'x64',
}

/** 目标平台的二进制路径；desktop 开发时与打包时都从这里取 */
export function officePreviewBinaryPath(project, { os, arch }) {
  return join(project, 'apps/desktop/resources/bin', `${os}-${arch}`, os === 'win' ? 'office-preview-server.exe' : 'office-preview-server')
}

/** 随二进制一起放到 resources/bin/<os>-<arch>/ 的字体替换映射；server 从 FONT_SUBSTITUTION_FILE 指向它 */
export function officePreviewFontPath(project, { os, arch }) {
  return join(project, 'apps/desktop/resources/bin', `${os}-${arch}`, 'font_subtitution.yaml')
}

/** 把 mso-preview-server 仓库的字体替换映射拷到二进制旁边；返回产物路径 */
export function stageOfficePreviewFont(project, { os, arch }) {
  const source = resolve(project, '..', 'mso-preview-server', 'font_subtitution.yaml')
  const dest = officePreviewFontPath(project, { os, arch })
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(source, dest)
  return dest
}

/** 编译 office-preview-server 并复制到 resources/bin；返回产物路径 */
export function buildOfficePreview(project, { os, arch }) {
  const key = `${os}-${arch}`
  const triple = RUST_TARGETS[key]
  if (!triple) throw new Error(`unsupported target ${key}`)
  const crate = resolve(project, '..', 'mso-preview-server', 'crates', 'office-preview-server')
  const out = officePreviewBinaryPath(project, { os, arch })
  mkdirSync(dirname(out), { recursive: true })
  const cross = key !== `${host.os}-${host.arch}`
  const args = ['build', '--release', ...(cross ? ['--target', triple] : [])]
  console.log(`building office-preview-server for ${key}${cross ? ` (${triple})` : ''} → ${out}`)
  try {
    execFileSync('cargo', args, { cwd: crate, stdio: 'inherit' })
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('找不到 cargo：office 预览服务是 Rust 程序，请安装 Rust 工具链（https://rustup.rs）', { cause: error })
    throw error
  }
  const name = os === 'win' ? 'office-preview-server.exe' : 'office-preview-server'
  const built = cross ? join(crate, 'target', triple, 'release', name) : join(crate, 'target', 'release', name)
  copyFileSync(built, out)
  stageOfficePreviewFont(project, { os, arch })
  console.log(`done: ${(statSync(out).size / 1024 / 1024).toFixed(1)} MB`)
  return out
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: {
      os: { type: 'string', default: host.os },
      arch: { type: 'string', default: host.arch },
    },
  })
  buildOfficePreview(root, values)
}

// 把 Rust 预览服务（vendor/docserver 的 office-preview-server crate，源自 mso-preview-server）编成当前（或指定）平台的二进制，
// 放到 apps/desktop/resources/bin/<os>-<arch>/，与引擎、runtime 同一目录，
// electron-builder 再按 ${os}-${arch} 复制到 Resources/bin/。
//
//   node scripts/office-preview-server.mjs                      当前平台
//   node scripts/office-preview-server.mjs --os win --arch x64  交叉编译
//
// 与 runtime-go.mjs 不同，Rust 交叉编译依赖工具链：
//   - 非 Windows 主机交叉到 Windows：走 `cargo xwin build`（msvc 目标，clang-cl/lld-link/llvm-lib 链接，
//     自动下载 Windows SDK）。前置：cargo install cargo-xwin、LLVM 工具、rustup target add <triple>。
//   - Windows 主机：原生 MSVC，直接 `cargo build [--target <triple>]`。
//   - 其余目标：`cargo build --target <triple>`（mac 只能在 macOS 上打）。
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

/** 把 vendor/docserver 里的字体替换映射拷到二进制旁边；返回产物路径 */
export function stageOfficePreviewFont(project, { os, arch }) {
  const source = resolve(project, 'vendor', 'docserver', 'font_subtitution.yaml')
  const dest = officePreviewFontPath(project, { os, arch })
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(source, dest)
  return dest
}

/** 计算 cargo 调用：Windows 目标在非 Windows 主机走 cargo-xwin（msvc 目标），本机目标直接 build */
export function cargoInvocation(target, hostPlatform = host) {
  const key = `${target.os}-${target.arch}`
  const triple = RUST_TARGETS[key]
  if (!triple) throw new Error(`unsupported target ${key}`)
  const cross = key !== `${hostPlatform.os}-${hostPlatform.arch}`
  const viaXwin = target.os === 'win' && hostPlatform.os !== 'win'
  const args = [...(viaXwin ? ['xwin'] : []), 'build', '--release', ...(cross ? ['--target', triple] : [])]
  return { triple, cross, viaXwin, args }
}

/** 交叉到 Windows 的前置检查：cargo-xwin 与 msvc target 缺一就直说 */
function preflightXwin(triple) {
  try {
    execFileSync('cargo', ['xwin', '--version'], { stdio: 'pipe' })
  } catch {
    throw new Error('交叉编译 Windows 需要 cargo-xwin 与 LLVM 工具：先运行 cargo install cargo-xwin，并确保有 clang-cl、lld-link、llvm-lib')
  }
  let installed = ''
  try {
    installed = execFileSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' })
  } catch {
    return
  }
  if (!installed.split('\n').map(line => line.trim()).includes(triple)) throw new Error(`缺少 Rust 目标 ${triple}：先运行 rustup target add ${triple}`)
}

/** 编译 office-preview-server 并复制到 resources/bin；返回产物路径 */
export function buildOfficePreview(project, { os, arch }) {
  const key = `${os}-${arch}`
  const triple = RUST_TARGETS[key]
  if (!triple) throw new Error(`unsupported target ${key}`)
  const crate = resolve(project, 'vendor', 'docserver', 'office-preview-server')
  const out = officePreviewBinaryPath(project, { os, arch })
  mkdirSync(dirname(out), { recursive: true })
  const { cross, viaXwin, args } = cargoInvocation({ os, arch })
  if (viaXwin) preflightXwin(triple)
  console.log(`building office-preview-server for ${key}${cross ? ` (${triple}${viaXwin ? ', cargo-xwin' : ''})` : ''} → ${out}`)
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

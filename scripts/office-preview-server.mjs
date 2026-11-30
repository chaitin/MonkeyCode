/**
 * [INPUT]: 依赖 docserver 源码、固定 Rust、zig 与宿主 LLVM/交叉编译工具。
 * [OUTPUT]: 编译并原子替换随包 Office 服务（Linux 按 glibc 2.28 链接），暂存字体，并提供共享的 LLVM 工具路径发现。
 * [POS]: 现代 Office 构建入口；Win7 仅复用工具路径发现，使用独立编译参数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 把 Rust 预览服务（vendor/docserver 的 office-preview-server crate，源自 mso-preview-server）编成当前（或指定）平台的二进制，
// 放到 apps/desktop/resources/bin/<os>-<arch>/，与引擎、runtime 同一目录，
// electron-builder 再按 ${os}-${arch} 复制到 Resources/bin/。
//
//   node scripts/office-preview-server.mjs                      当前平台
//   node scripts/office-preview-server.mjs --os win --arch x64  交叉编译
//
// Rust 版本由 crate 里的 rust-toolchain.toml 固定（scripts/toolchains.mjs 读它）。rustup 的 target 按工具链分别安装，
// 交叉目标必须装在这条固定的工具链上：rustup target add <triple> --toolchain <版本>。
// 与 runtime-go.mjs 不同，Rust 交叉编译还依赖链接器：
//   - 非 Windows 主机交叉到 Windows：`cargo xwin build`（msvc 目标，clang-cl / lld-link / llvm-lib 链接，自动下载 Windows SDK）。
//     前置：cargo install cargo-xwin；brew install llvm lld。这两个包是 keg-only，脚本会自己把它们的 bin 目录放进 PATH。
//   - Linux 目标一律 `cargo zigbuild`（不论主机是否 Linux），用 zig 当链接器，glibc 下限固定为 2.28
//     （统信 UOS 20 / Debian 10 起可运行）。宿主原生链接会吃到宿主的 glibc 版本（CI 镜像 ubuntu:24.04 上是 2.39），
//     产物最高符号版本随宿主上浮，所以不按宿主编译。
//     前置：brew install zig / apt 装 zig；cargo install cargo-zigbuild。
//   - Windows 主机：原生 MSVC；macOS 上的两种 Mac 架构：直接 `cargo build [--target <triple>]`。
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { ohosNativeDir, pinnedRustChannel } from './toolchains.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Rust 交叉编译三元组；与 runtime-go.mjs 的 os/arch 命名保持一致 */
export const RUST_TARGETS = {
  'mac-x64': 'x86_64-apple-darwin',
  'mac-arm64': 'aarch64-apple-darwin',
  'win-x64': 'x86_64-pc-windows-msvc',
  'win-arm64': 'aarch64-pc-windows-msvc',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  // 鸿蒙用 Rust 官方的 aarch64-unknown-linux-ohos target，链接器与 sysroot 来自 OHOS SDK
  'ohos-arm64': 'aarch64-unknown-linux-ohos',
}

/** Linux 目标 zig 链接的 glibc 下限：统信 UOS 20 / Debian 10 最高 2.28，作为 Office 预览服务的 Linux 兼容基线 */
export const LINUX_GLIBC = '2.28'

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

/** 计算 cargo 调用：Windows 目标在非 Windows 主机走 cargo-xwin，Linux 目标一律走 cargo-zigbuild，其余直接 build */
export function cargoInvocation(target, hostPlatform = host) {
  const key = `${target.os}-${target.arch}`
  const triple = RUST_TARGETS[key]
  if (!triple) throw new Error(`unsupported target ${key}`)
  const cross = key !== `${hostPlatform.os}-${hostPlatform.arch}`
  const viaXwin = target.os === 'win' && hostPlatform.os !== 'win'
  // Linux 恒走 zig：宿主编译会把 glibc 上限拉到宿主版本，绕开固定的兼容基线
  const viaZig = target.os === 'linux'
  const args = viaXwin
    ? ['xwin', 'build', '--release', '--target', triple]
    : viaZig
      ? ['zigbuild', '--release', '--target', `${triple}.${LINUX_GLIBC}`]
      : ['build', '--release', ...(cross ? ['--target', triple] : [])]
  return { triple, cross, viaXwin, viaZig, args }
}

function probeCommand(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: toolEnvironment() })
}

/** Homebrew 的 llvm、lld 是 keg-only，装了也不在 PATH 里；按版本从新到旧找出它们的 bin 目录，带版本号的排在不带的前面 */
export function toolDirectories({ roots = ['/opt/homebrew/opt', '/usr/local/opt'], list = readdirSync, exists = existsSync } = {}) {
  const directories = []
  for (const root of roots) {
    let entries = []
    try { entries = list(root) } catch { continue }
    const matched = entries.map(name => /^(llvm|lld)(?:@(\d+))?$/.exec(name)).filter(Boolean)
    matched.sort((a, b) => (Number(b[2] ?? -1) - Number(a[2] ?? -1)) || a[1].localeCompare(b[1]))
    for (const match of matched) {
      const bin = join(root, match[0], 'bin')
      if (exists(bin)) directories.push(bin)
    }
  }
  return directories
}

/** 给 cargo 与工具探测用的环境：把 Homebrew 的 LLVM 工具目录放到 PATH 前面 */
export function toolEnvironment(env = process.env, directories = toolDirectories()) {
  const current = (env.PATH ?? '').split(delimiter).filter(Boolean)
  const extra = directories.filter(directory => !current.includes(directory))
  return extra.length ? { ...env, PATH: [...extra, ...current].join(delimiter) } : { ...env }
}

/** PATH 里有没有这个工具 */
export function onPath(tool, env = toolEnvironment()) {
  const names = process.platform === 'win32' ? [tool, `${tool}.exe`] : [tool]
  return (env.PATH ?? '').split(delimiter).filter(Boolean).some(directory => names.some(name => existsSync(join(directory, name))))
}

/** 交叉编译的前置条件问题列表；probe 执行命令并返回输出、失败抛错，found 判断 PATH 里有没有工具。缺什么就直说怎么装 */
export function crossPreflightProblems({ triple, cross, viaXwin, viaZig }, channel, { probe = probeCommand, found = tool => onPath(tool) } = {}) {
  const problems = []
  if (cross) {
    // rustup 的 target 按工具链分别安装：装在 stable 上的对固定版本不可见
    let installed = null
    try { installed = probe('rustup', ['target', 'list', '--installed', '--toolchain', channel]) } catch {}
    if (installed !== null && !installed.split('\n').map(line => line.trim()).includes(triple)) {
      problems.push(`Rust ${channel} 没有安装目标 ${triple}：rustup target add ${triple} --toolchain ${channel}`)
    }
  }
  if (viaXwin) {
    try { probe('cargo', ['xwin', '--version']) } catch { problems.push('交叉编译 Windows 需要 cargo-xwin：cargo install cargo-xwin') }
    const missing = ['clang-cl', 'lld-link', 'llvm-lib'].filter(tool => !found(tool))
    if (missing.length) problems.push(`交叉编译 Windows 需要 LLVM 工具 ${missing.join('、')}：brew install llvm lld`)
  }
  if (viaZig) {
    // cargo-zigbuild 不认 --version，用 --help 探测
    try { probe('cargo', ['zigbuild', '--help']) } catch { problems.push('Linux 目标需要 cargo-zigbuild：cargo install cargo-zigbuild') }
    if (!found('zig')) problems.push('Linux 目标需要 zig 作为链接器：brew install zig（Linux 主机可 pip install ziglang）')
  }
  return problems
}

/** 固定版本的工具链不在时让 rustup 装上，已安装时立刻返回；没有 rustup 就交给 cargo 自己处理 */
export function ensureRustToolchain(channel, exec = execFileSync) {
  try {
    exec('rustup', ['run', channel, 'rustc', '--version'], { stdio: 'ignore' })
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
  }
  try {
    exec('rustup', ['toolchain', 'install', channel, '--profile', 'minimal', '--no-self-update'], { stdio: 'inherit' })
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  return true
}

/**
 * 鸿蒙目标的 cargo 环境：Rust 官方的 aarch64-unknown-linux-ohos target 没有附带链接器，
 * 必须显式指向 OHOS SDK 里的 clang，并把 sysroot 传进去。链接参数与
 * scripts/build-native.sh 编译原生模块时保持一致（-z max-page-size=4096 见
 * docs/native-modules.md：没有它 ELF 会出现 0x10000 对齐的 RW 段，加载即 SIGSEGV）。
 */
export function ohosCargoEnvironment(environment = process.env) {
  const native = ohosNativeDir(environment)
  const clang = join(native, 'llvm', 'bin', 'clang')
  const sysroot = join(native, 'sysroot')
  if (!existsSync(clang)) throw new Error(`找不到 OHOS clang：${clang}（DEVECO_HOME 指向的 SDK 不完整）`)
  if (!existsSync(sysroot)) throw new Error(`找不到 OHOS sysroot：${sysroot}`)
  const flags = [
    '-Clink-arg=--target=aarch64-linux-ohos',
    `-Clink-arg=--sysroot=${sysroot}`,
    '-Clink-arg=-Wl,-z,max-page-size=4096',
  ].join(' ')
  return {
    ...environment,
    CARGO_TARGET_AARCH64_UNKNOWN_LINUX_OHOS_LINKER: clang,
    CARGO_TARGET_AARCH64_UNKNOWN_LINUX_OHOS_RUSTFLAGS: flags,
  }
}

/** 编译 office-preview-server 并复制到 resources/bin；返回产物路径 */
export function buildOfficePreview(project, { os, arch }) {
  const key = `${os}-${arch}`
  const invocation = cargoInvocation({ os, arch })
  const { triple, cross, viaXwin, viaZig, args } = invocation
  const crate = resolve(project, 'vendor', 'docserver', 'office-preview-server')
  const out = officePreviewBinaryPath(project, { os, arch })
  mkdirSync(dirname(out), { recursive: true })
  const channel = pinnedRustChannel(project)
  ensureRustToolchain(channel)
  const problems = crossPreflightProblems(invocation, channel)
  if (problems.length) throw new Error(`office 预览服务无法构建到 ${key}：\n  ${problems.join('\n  ')}`)
  const viaOhos = os === 'ohos'
  const how = viaXwin ? ', cargo-xwin' : viaZig ? `, cargo-zigbuild glibc ${LINUX_GLIBC}` : viaOhos ? ', OHOS clang' : ''
  const targeted = cross || viaZig
  console.log(`building office-preview-server for ${key} with Rust ${channel}${targeted ? ` (${triple}${how})` : ''} → ${out}`)
  try {
    // 交叉到 Windows 时让 cargo-xwin 找得到 Homebrew 的 clang-cl、lld-link、llvm-lib；其余构建用原环境
    const env = viaXwin ? toolEnvironment() : viaOhos ? ohosCargoEnvironment() : process.env
    execFileSync('cargo', args, { cwd: crate, stdio: 'inherit', env })
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('找不到 cargo：office 预览服务是 Rust 程序，请安装 Rust 工具链（https://rustup.rs）', { cause: error })
    throw error
  }
  const name = os === 'win' ? 'office-preview-server.exe' : 'office-preview-server'
  // cargo-zigbuild 与 --target 的输出都在按三元组建名的目录里；不带 glibc 后缀
  const built = targeted ? join(crate, 'target', triple, 'release', name) : join(crate, 'target', 'release', name)
  // macOS 可能仍缓存旧可执行文件的签名。先复制到新 inode，再一次替换已发布的路径。
  const pending = out + '.' + randomUUID() + '.tmp'
  try {
    copyFileSync(built, pending)
    renameSync(pending, out)
  } finally { rmSync(pending, { force: true }) }
  stageOfficePreviewFont(project, { os, arch })
  console.log(`done: ${(statSync(out).size / 1024 / 1024).toFixed(1)} MB`)
  return out
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      os: { type: 'string', default: host.os },
      arch: { type: 'string', default: host.arch },
    },
  })
  buildOfficePreview(root, values)
}

/**
 * [INPUT]: 依赖现代 go.mod/Rust 配置、Win7 Go 锁文件与 go version 输出。
 * [OUTPUT]: 提供固定工具链的读取、GOTOOLCHAIN 环境注入与二进制 Go 版本核对。
 * [POS]: 工具链版本的唯一来源；四个 Go 构建脚本、打包核验与 CI 都从这里取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 各 Go 模块的 toolchain 行必须一致；以 runtime 的为准 */
export const GO_MODULES = ['apps/runtime/go.mod', 'apps/browser-native-host/go.mod', 'apps/dpapi/go.mod']
export const RUST_TOOLCHAIN_FILE = 'vendor/docserver/office-preview-server/rust-toolchain.toml'

export function parseGoToolchain(text) {
  return /^toolchain\s+(go\d+\.\d+\.\d+)\s*$/m.exec(text)?.[1] ?? null
}

/** go.mod 里固定的 Go 版本，例如 go1.26.9 */
export function pinnedGoToolchain(project, module = GO_MODULES[0]) {
  const file = join(project, module)
  const toolchain = parseGoToolchain(readFileSync(file, 'utf8'))
  if (!toolchain) throw new Error(`${module} 缺少 toolchain 行，无法固定 Go 版本`)
  return toolchain
}

/** 给 go 子进程的环境：GOTOOLCHAIN 指定精确版本，本机版本不符时 go 命令自己下载，引擎子模块的 go.mod 没有 toolchain 行也能跟着固定 */
export function goEnvironment(project, env = process.env) {
  return { ...env, GOTOOLCHAIN: pinnedGoToolchain(project) }
}

export function parseRustChannel(text) {
  return /^channel\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? null
}

/** rust-toolchain.toml 固定的 Rust 版本 */
export function pinnedRustChannel(project) {
  const channel = parseRustChannel(readFileSync(join(project, RUST_TOOLCHAIN_FILE), 'utf8'))
  if (!channel) throw new Error(`${RUST_TOOLCHAIN_FILE} 缺少 channel，无法固定 Rust 版本`)
  return channel
}

/** `go version <file>` 的输出里的编译器版本，例如 "bin/monkeyai-runtime: go1.26.9" */
export function parseGoBinaryVersion(output) {
  return /:\s*(go\d+\.\d+(?:\.\d+)?(?:[a-z]+\d+)?)\b/.exec(output.split('\n')[0] ?? '')?.[1] ?? null
}

/** 读回二进制里记录的 Go 版本；交叉编译的产物也能读 */
export function goBinaryVersion(project, file, run = execFileSync) {
  const output = run('go', ['version', file], { encoding: 'utf8', stdio: 'pipe', env: goEnvironment(project) })
  const version = parseGoBinaryVersion(String(output))
  if (!version) throw new Error(`读不出 ${file} 的 Go 版本：${String(output).trim()}`)
  return version
}

/** 产物里每个 Go 二进制都必须由固定的工具链编出来；旧二进制或别的机器编的会在这里被拦下 */
export function goToolchainProblems(project, files, run = execFileSync, target = {}) {
  const expected = targetGoToolchain(project, target)
  const problems = []
  for (const file of files) {
    const actual = goBinaryVersion(project, file, run)
    if (actual !== expected) problems.push(`${file} 由 ${actual} 编译，固定的工具链是 ${expected}`)
  }
  return problems
}

/** Win7 使用独立 SDK；读取产物元数据的 go 命令仍可使用现代工具链。 */
export function targetGoToolchain(project, target = {}) {
  return target.flavor === 'win7' ? 'go' + JSON.parse(readFileSync(join(project, 'build/toolchains/go-win7.lock.json'), 'utf8')).version : pinnedGoToolchain(project)
}

/**
 * vectorizer（@neplex/vectorizer 的 napi-rs 产物）固定的 Rust 版本，与 office 预览服务不同：
 * 它的依赖树要求比 1.89.0 更新的 Rust，而当时的 stable 指向 1.92.0、与 1.96.0 的 ohos std 不配套。
 * 只在鸿蒙构建里使用（scripts/ohos-native-node-bin.mjs）。
 */
export const VECTORIZER_RUST_CHANNEL = '1.96.0'

/** 鸿蒙 SDK 的 native 根目录；clang、sysroot 都在它下面 */
export function ohosNativeDir(environment = process.env) {
  const home = environment.DEVECO_HOME?.trim()
  if (!home) throw new Error('未设置 DEVECO_HOME：鸿蒙构建需要 DevEco command-line-tools 提供 clang 与 sysroot')
  return join(home, 'sdk', 'default', 'openharmony', 'native')
}

/**
 * [INPUT]: 依赖 DevEco command-line-tools 的 SDK、镜像里的 Electron OHOS 运行时、
 *          固定的 Go/Rust 工具链、harmony/build-profile.json5 与 HarmonyOS 原生构建产物。
 * [OUTPUT]: 构建前校验鸿蒙环境，构建后核对随包二进制均为 aarch64 且没有 TLSDESC 重定位。
 * [POS]: 鸿蒙的日常 CI 预检；只读检查，不触发下载或编译。发版 job 与 PR 共用同一套判定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 .github/workflows/guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { accessSync, constants as fsConstants, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { COMPATIBLE_VERSION } from './harmony-hap-sign.mjs'
import { ohosNativeDir, goEnvironment, pinnedGoToolchain, pinnedRustChannel, VECTORIZER_RUST_CHANNEL } from './toolchains.mjs'
import { ohosBinDir } from './ohos-native-node-bin.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const OHOS_TARGET = 'aarch64-unknown-linux-ohos'
const AARCH64 = 0xb7
const ELF_TLSDESC = 1031n
const SHT_RELA = 4

/** 文件存在但当前用户打不开；root 下恒为 false（root 不受权限位限制） */
export function inaccessible(file, mode = fsConstants.R_OK) {
  try {
    accessSync(file, mode)
    return false
  } catch (error) {
    return error.code !== 'ENOENT'
  }
}

/** 报「缺少」还是「没权限」：两者在 Node 里都表现为 existsSync 为 false，很容易误判成镜像没装好 */
function fileProblem(label, file, mode = fsConstants.R_OK) {
  if (!existsSync(file)) return `缺少 ${label}：${file}`
  if (inaccessible(file, mode)) return `${label} 存在但当前用户（uid ${process.getuid?.() ?? '?'}）没有访问权限：${file}`
  return undefined
}

/**
 * 运行时里的二进制资产至少要这么大。
 *
 * 「存在且可读」不足以证明 runtime 可用：归档解压失败留下空壳目录、或 HARMONY_RUNTIME_DIR
 * 指到临时解包残留时，8 个文件照样全在，预检会静默放行，直到 seedRuntime 或 hvigor 才失败。
 * 真实大小分别是 187 MB / 16.7 MB / 10.8 MB，1 MB 只用来区分「真文件」与 touch 出来的
 * 占位文件，不校验版本。
 *
 * 只列这三项：RUNTIME_FILES 里的其余条目是小文件（`resfile/electron` 是 6.5 KB 的启动配置、
 * `.ets`/`.json5` 是源码与清单），套用体积下限会误判成运行时损坏。
 */
export const MIN_RUNTIME_BINARY_BYTES = 1024 * 1024

/** 需要参与体积下限检查的运行时二进制 */
export const RUNTIME_BINARIES = [
  'libs/libelectron.so',
  'libs/libvk_swiftshader.so',
  'web_engine/src/main/resources/resfile/icudtl.dat',
]

/** 镜像里 Electron OHOS 运行时的关键文件；任一项缺失说明 runtime 包不完整或版本不对 */
export const RUNTIME_FILES = [
  'libs/libelectron.so',
  'libs/libvk_swiftshader.so',
  'web_engine/Index.ets',
  'web_engine/oh-package.json5',
  'web_engine/src/main/module.json5',
  'web_engine/src/main/ets/adapter/AppWindowAdapter.ets',
  'web_engine/src/main/resources/resfile/icudtl.dat',
  'web_engine/src/main/resources/resfile/electron',
]

/** 随包二进制清单；顺序与 package-manifest 的 OHOS_LIBS 一致，但不含镜像提供的 4 个 .so */
export const OHOS_ARTIFACTS = [
  'monkeyai-runtime',
  'ohmyagent',
  'office-preview-server',
  'rg',
  'vectorizer.node',
  'deviceinfo.node',
  'fileshare.node',
  'font_subtitution.yaml',
]

/** compatibleSdkVersion 形如 "6.0.0(20)"，取括号里的 API 级别 */
export function compatibleApi(text) {
  const match = /"compatibleSdkVersion"\s*:\s*"[^"]*?\((\d+)\)"/.exec(text)
  if (!match) throw new Error('harmony/build-profile.json5 里没有 compatibleSdkVersion，鸿蒙工程结构可能变了')
  return Number(match[1])
}

/** SDK 各组件目录下的 oh-uni-package.json 记录实际 API 级别 */
export function sdkApi(text, file) {
  const api = Number(JSON.parse(text).apiVersion)
  if (!Number.isInteger(api)) throw new Error(`${file} 里没有可用的 apiVersion`)
  return api
}

/**
 * 构建前环境：SDK、签名工具、Electron OHOS 运行时与两条 Rust 工具链都不受 pnpm 锁文件约束，
 * 镜像或 SDK 升级时它们最可能先漂移，所以在编译前逐项核对。
 */
export function sdkProblems(project, environment = process.env) {
  let native
  try {
    native = ohosNativeDir(environment)
  } catch (error) {
    return [error.message]
  }

  const problems = []
  // clang 与 hvigorw 需要执行位，其余文件只要可读
  const required = [
    ['clang', join(native, 'llvm/bin/clang'), fsConstants.R_OK | fsConstants.X_OK],
    ['clang++', join(native, 'llvm/bin/clang++'), fsConstants.R_OK | fsConstants.X_OK],
    ['node_api.h', join(native, 'sysroot/usr/include/node_api.h')],
    ['hap-sign-tool.jar', join(native, '..', 'toolchains/lib/hap-sign-tool.jar')],
  ]
  for (const [name, file, mode] of required) {
    const problem = fileProblem(name, file, mode)
    if (problem) problems.push(`${problem}（检查 DEVECO_HOME 与镜像内的读权限）`)
  }

  const metadata = join(native, 'oh-uni-package.json')
  const compatible = compatibleApi(readFileSync(join(project, 'harmony/build-profile.json5'), 'utf8'))
  if (String(compatible) !== COMPATIBLE_VERSION) {
    problems.push(`build-profile 的 compatibleSdkVersion(${compatible}) 与签名脚本的 ${COMPATIBLE_VERSION} 不一致`)
  }
  if (!existsSync(metadata)) {
    problems.push(`SDK 缺少 ${metadata}：无法确认 API 级别与 compatibleSdkVersion 配套`)
  } else if (inaccessible(metadata)) {
    problems.push(`SDK 元数据不可读（当前用户没有权限）：${metadata}`)
  } else {
    const api = sdkApi(readFileSync(metadata, 'utf8'), metadata)
    if (api < compatible) problems.push(`SDK API ${api} 低于 build-profile 的 compatibleSdkVersion(${compatible})`)
  }

  const runtime = environment.HARMONY_RUNTIME_DIR?.trim()
  if (!runtime) {
    problems.push('未设置 HARMONY_RUNTIME_DIR：需要 harmonyos-app-builder 镜像提供 Electron OHOS 运行时')
  } else {
    for (const relative of RUNTIME_FILES) {
      const problem = fileProblem('Electron OHOS 运行时文件', join(runtime, relative))
      if (problem) problems.push(problem)
    }
    // 存在且可读不等于可用：解包失败的空壳目录会让上面 8 项全部通过。
    for (const relative of RUNTIME_BINARIES) {
      const file = join(runtime, relative)
      if (!existsSync(file) || inaccessible(file)) continue
      const size = statSync(file).size
      if (size < MIN_RUNTIME_BINARY_BYTES) {
        problems.push(`${relative} 只有 ${size} 字节（< ${MIN_RUNTIME_BINARY_BYTES}）：` +
          `${runtime} 不是完整的 Electron OHOS 运行时，重新解包 electron-runtime.tar.gz`)
      }
    }
  }

  // 容器 uid 与 workspace 属主不一致时，pnpm store 与 node_modules 的属主会混在一起，
  // 同一台 runner 上的后续 job 连 git clean 都做不了。
  const workspace = environment.GITHUB_WORKSPACE?.trim()
  if (workspace && existsSync(workspace) && typeof process.getuid === 'function') {
    const owner = statSync(workspace).uid
    if (owner !== process.getuid()) {
      problems.push(`当前用户（uid ${process.getuid()}）不是 workspace 属主（uid ${owner}）：容器应以 runner 用户的 uid 运行（--user / 镜像 USER）`)
    }
  }
  return problems
}

function commandOutput(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options })
}

/** 工具链：Go 按 go.mod 固定，Rust 两条（office 与 vectorizer）都要带 aarch64-unknown-linux-ohos */
export function toolchainProblems(project, { run = commandOutput } = {}) {
  const problems = []
  const go = pinnedGoToolchain(project)
  try {
    const output = String(run('go', ['version'], { env: goEnvironment(project) })).trim()
    if (!output.includes(go)) problems.push(`go version 与固定工具链 ${go} 不符：${output}`)
  } catch (error) {
    problems.push(`找不到可用的 go：${error.message}`)
  }

  const channels = [...new Set([pinnedRustChannel(project), VECTORIZER_RUST_CHANNEL])]
  let installed
  try {
    installed = String(run('rustup', ['toolchain', 'list']))
  } catch (error) {
    problems.push(`找不到 rustup：${error.message}`)
  }
  if (installed) {
    for (const channel of channels) {
      if (!new RegExp(`^${channel.replace(/\./g, '\\.')}-`, 'm').test(installed)) {
        problems.push(`缺少 Rust ${channel} 工具链：office 与 vectorizer 各用一条，镜像必须都装好`)
        continue
      }
      try {
        const targets = String(run('rustup', ['target', 'list', '--installed', '--toolchain', channel]))
        if (!targets.split(/\s+/).includes(OHOS_TARGET)) {
          problems.push(`Rust ${channel} 没有安装 ${OHOS_TARGET}：rustup target add ${OHOS_TARGET} --toolchain ${channel}`)
        }
      } catch (error) {
        problems.push(`读不出 Rust ${channel} 的目标列表：${error.message}`)
      }
    }
  }

  for (const tool of ['hvigorw', 'ohpm']) {
    try {
      if (!String(run(tool, ['--version'])).trim()) problems.push(`${tool} --version 没有输出`)
    } catch (error) {
      problems.push(`找不到可用的 ${tool}：${error.message}`)
    }
  }
  return problems
}

/** 头部检查：ELF64、小端、aarch64 */
export function elfTargetProblems(buffer, label) {
  if (buffer.length < 20 || buffer.readUInt32BE(0) !== 0x7f454c46) return [`${label} 不是 ELF 文件`]
  const problems = []
  if (buffer[4] !== 2) problems.push(`${label} 不是 64 位 ELF`)
  if (buffer[5] !== 1) problems.push(`${label} 不是小端 ELF`)
  const machine = buffer.readUInt16LE(18)
  if (machine !== AARCH64) problems.push(`${label} 的机器类型是 0x${machine.toString(16)}，不是 aarch64`)
  return problems
}

/**
 * 数 R_AARCH64_TLSDESC 重定位。Alpine 的预编译产物带这种重定位，
 * 鸿蒙 musl 不支持，加载后一访问 TLS 变量就 SIGSEGV（见 harmony/docs/native-modules.md）。
 */
export function tlsDescCount(buffer) {
  if (buffer.length < 64 || buffer[4] !== 2 || buffer[5] !== 1) return 0
  const shoff = Number(buffer.readBigUInt64LE(0x28))
  const shentsize = buffer.readUInt16LE(0x3a)
  const shnum = buffer.readUInt16LE(0x3c)
  if (!shoff || shentsize < 64) return 0

  let count = 0
  for (let index = 0; index < shnum; index++) {
    const header = shoff + index * shentsize
    if (header + 64 > buffer.length) break
    if (buffer.readUInt32LE(header + 4) !== SHT_RELA) continue
    const offset = Number(buffer.readBigUInt64LE(header + 24))
    const size = Number(buffer.readBigUInt64LE(header + 32))
    const entsize = Number(buffer.readBigUInt64LE(header + 56)) || 24
    for (let at = offset; at + 16 <= offset + size && at + entsize <= buffer.length; at += entsize) {
      if ((buffer.readBigUInt64LE(at + 8) & 0xffffffffn) === ELF_TLSDESC) count++
    }
  }
  return count
}

/** 构建后核对：清单齐全、全部是 aarch64、.node 不依赖 TLSDESC */
export function artifactProblems(directory) {
  if (!existsSync(directory)) {
    return [`缺少 ${directory}：先运行 engine / runtime-go / office-preview-server / ohos-native-node-bin / ohos-ripgrep`]
  }
  const problems = OHOS_ARTIFACTS
    .filter(name => !existsSync(join(directory, name)))
    .map(name => `缺少 ${name}`)

  for (const name of readdirSync(directory)) {
    if (name === 'font_subtitution.yaml' || name.endsWith('.txt')) continue
    const file = join(directory, name)
    const content = readFileSync(file)
    problems.push(...elfTargetProblems(content, name))
    if (name.endsWith('.node')) {
      const count = tlsDescCount(content)
      if (count) problems.push(`${name} 含 ${count} 个 R_AARCH64_TLSDESC 重定位，鸿蒙加载即崩溃`)
    }
  }
  return problems
}

export function environmentProblems(project, environment = process.env) {
  return [...sdkProblems(project, environment), ...toolchainProblems(project)]
}

if (isMain(import.meta.url)) {
  const artifacts = process.argv.includes('--artifacts')
  const problems = artifacts ? artifactProblems(ohosBinDir(root)) : environmentProblems(root)
  if (problems.length) {
    console.error(`鸿蒙${artifacts ? '原生产物' : '构建环境'}校验失败：`)
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exitCode = 1
  } else {
    console.log(artifacts
      ? `鸿蒙原生产物校验通过：${OHOS_ARTIFACTS.length} 个文件，均为 aarch64`
      : '鸿蒙构建环境校验通过：SDK、Electron OHOS 运行时、Go 与 Rust 工具链就绪')
  }
}

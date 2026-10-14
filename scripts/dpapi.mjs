/**
 * [INPUT]: 依赖 apps/dpapi 的 Go 模块、固定工具链与目标平台。
 * [OUTPUT]: 把 monkeyai-dpapi 编到 apps/desktop/resources/bin/win-<arch>/；非 Windows 目标直接跳过。
 * [POS]: DPAPI 解密程序的构建；它只随 Windows 包分发，所以只有 Windows 目标才产出二进制。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// DPAPI 是 Windows 的接口（CryptUnprotectData），macOS/Linux 没有对应能力，清单里也只在 Windows 目标列出它。
// 模块本身仍能在各平台编译、跑测试（unprotect_other.go 是占位实现），方便开发机与 CI 的 Linux job。
//
//   node scripts/dpapi.mjs                         当前平台（非 Windows 只打印跳过）
//   node scripts/dpapi.mjs --os win --arch x64     交叉编译，打包流程走这一条
import { execFileSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { goEnvironment } from './toolchains.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 目标平台的二进制路径；desktop 开发时与打包时都从这里取 */
export function dpapiBinaryPath(project, { os, arch }) {
  return join(project, 'apps/desktop/resources/bin', `${os}-${arch}`, os === 'win' ? 'monkeyai-dpapi.exe' : 'monkeyai-dpapi')
}

/** 编出 monkeyai-dpapi；非 Windows 目标没有这个程序，返回 undefined */
export function buildDpapi(project, { os, arch }) {
  if (os !== 'win') {
    console.log(`[dpapi] ${os}-${arch} 不需要 monkeyai-dpapi（DPAPI 只在 Windows），跳过`)
    return undefined
  }
  const GOARCH = { x64: 'amd64', arm64: 'arm64' }[arch]
  if (!GOARCH) throw new Error(`unsupported target ${os}-${arch}`)
  const out = dpapiBinaryPath(project, { os, arch })
  mkdirSync(dirname(out), { recursive: true })
  console.log(`building monkeyai-dpapi for windows/${GOARCH} → ${out}`)
  try {
    execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-mod=readonly', '-ldflags', '-s -w', '-o', out, '.'], {
      cwd: join(project, 'apps/dpapi'),
      stdio: 'inherit',
      env: goEnvironment(project, { ...process.env, CGO_ENABLED: '0', GOOS: 'windows', GOARCH }),
    })
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('找不到 go：monkeyai-dpapi 是 Go 程序，请安装 Go（docs/BUILDING.md）；具体版本由 apps/dpapi/go.mod 的 toolchain 行固定，go 命令会自己下载', { cause: error })
    throw error
  }
  console.log(`done: ${(statSync(out).size / 1024 / 1024).toFixed(1)} MB`)
  return out
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      os: { type: 'string', default: { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform] },
      arch: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x64' },
    },
  })
  buildDpapi(root, values)
}

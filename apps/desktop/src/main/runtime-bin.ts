/**
 * [INPUT]: 依赖 Electron 打包状态、资源目录、目标平台和二进制文件是否存在。
 * [OUTPUT]: 提供 runtime、引擎、Office 预览及 DPAPI 程序的可执行文件路径。
 * [POS]: 宿主子进程的路径边界；安装版仅使用随包程序，开发版允许显式覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { resourcesDir } from './paths'

// 随包二进制的位置：打包后在 Resources/bin/；开发时是各 scripts/*.mjs 编到 resources/bin/<os>-<arch>/ 的那份。
// 环境变量可以指定别的（本机调试、race 构建），但只在未打包的开发版生效：
// 运行时拿的是解开的数据密钥，打包版不能让一个环境变量把它换成别的程序。

const osName = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform] ?? process.platform

/**
 * 鸿蒙随包二进制目录。HarmonyOS 的 BinSec 只允许执行 `libs/arm64/` 下、且在 module.json5
 * 的 executableBinaryPaths 里声明过的 ELF；`resources/resfile/` 里的会被拒绝执行。
 * 该路径由鸿蒙工程的打包结构固定，与 process.resourcesPath 无关。
 */
export const OHOS_BIN_DIR = '/data/storage/el1/bundle/libs/arm64'

function bundled(name: string): string {
  const file = process.platform === 'win32' ? `${name}.exe` : name
  if (app.isPackaged && (process.platform as string) === 'ohos') return join(OHOS_BIN_DIR, file)
  return app.isPackaged ? join(process.resourcesPath, 'bin', file) : join(resourcesDir, 'bin', `${osName}-${process.arch}`, file)
}

function override(name: string): string | undefined {
  return app.isPackaged ? undefined : process.env[name] || undefined
}

/** 引擎二进制；都没有就不传，运行时按 PATH 找 */
export function engineBin(): string | undefined {
  const custom = override('MONKEYAI_OHMYAGENT_BIN')
  if (custom) return custom
  const candidate = bundled('ohmyagent')
  return existsSync(candidate) ? candidate : undefined
}

/** 运行时二进制（monkeyai-runtime）；找不到就抛错，拉起和登录都做不了 */
export function runtimeBin(): string {
  const candidate = override('MONKEYAI_RUNTIME_BIN') ?? bundled('monkeyai-runtime')
  if (!existsSync(candidate)) throw new Error(`runtime binary is missing: ${candidate} (run pnpm runtime:go)`)
  return candidate
}

/** office 预览服务二进制（office-preview-server）；由 main 按需拉起，未编译时 spawn 会失败并按退避重试 */
export function officePreviewBin(): string {
  return override('MONKEYAI_OFFICE_PREVIEW_BIN') ?? bundled('office-preview-server')
}

/** DPAPI 解密程序（monkeyai-dpapi）；只在 Windows 随包，由 scripts/dpapi.mjs 编出来，找不到就抛错 */
export function dpapiBin(): string {
  const candidate = override('MONKEYAI_DPAPI_BIN') ?? bundled('monkeyai-dpapi')
  if (!existsSync(candidate)) throw new Error(`DPAPI helper is missing: ${candidate} (run pnpm dpapi)`)
  return candidate
}

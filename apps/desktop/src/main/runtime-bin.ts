import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { resourcesDir } from './paths'

// 两个 Go 二进制的位置：打包后在 Resources/bin/；开发时是 scripts/engine.mjs 与 scripts/runtime-go.mjs
// 编到 resources/bin/<os>-<arch>/ 的那份。环境变量可以指定别的（本机调试、race 构建）。

const osName = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform] ?? process.platform

function bundled(name: string): string {
  const file = process.platform === 'win32' ? `${name}.exe` : name
  return app.isPackaged ? join(process.resourcesPath, 'bin', file) : join(resourcesDir, 'bin', `${osName}-${process.arch}`, file)
}

/** 引擎二进制；都没有就不传，运行时按 PATH 找 */
export function engineBin(): string | undefined {
  if (process.env.MONKEYAI_OHMYAGENT_BIN) return process.env.MONKEYAI_OHMYAGENT_BIN
  const candidate = bundled('ohmyagent')
  return existsSync(candidate) ? candidate : undefined
}

/** 运行时二进制（monkeyai-runtime）；找不到就抛错，拉起和登录都做不了 */
export function runtimeBin(): string {
  const candidate = process.env.MONKEYAI_RUNTIME_BIN || bundled('monkeyai-runtime')
  if (!existsSync(candidate)) throw new Error(`runtime binary is missing: ${candidate} (run pnpm runtime:go)`)
  return candidate
}

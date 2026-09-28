import { execFile } from 'node:child_process'
import { delimiter } from 'node:path'

// 运行时拉起的子进程（引擎、本机 MCP 探测）共用的环境规则。

/** 运行时自己的凭据不能进入任何子进程及它们再拉起的工具（不变量 5） */
export const RUNTIME_SECRET_ENV = ['MONKEYAI_DATA_KEY', 'MONKEYAI_ACCESS_TOKEN', 'MONKEYAI_MEDIA_API_KEY', 'MONKEYAI_MEDIA_BASE_URL'] as const

export function stripRuntimeSecrets(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env }
  for (const name of RUNTIME_SECRET_ENV) delete out[name]
  return out
}

/** 只追加，不改顺序：现有目录保持原位，快照里多出来的目录接在后面 */
export function unionPath(base: string, extra: string): string {
  const have = new Set(base.split(delimiter))
  let merged = base
  for (const dir of extra.split(delimiter)) {
    if (!dir || have.has(dir)) continue
    have.add(dir)
    merged = merged ? merged + delimiter + dir : dir
  }
  return merged
}

const LOGIN_SHELL_TIMEOUT_MS = 5_000
const MARKER = '__MONKEYAI_PATH__'
let loginPath: Promise<string | null> | null = null

/**
 * 图形界面拉起的进程继承的是系统默认 PATH，rc 文件里的 nvm / pyenv / homebrew 目录都不在。
 * 引擎（tools.RepairProcessPATH）会用登录 shell 的 PATH 补齐再去找 MCP 命令；探测走同一条规则，否则这里
 * 报"找不到命令"而引擎能跑，或者反过来。只跑 `-l` 不跑 `-i`：profile 里有 PATH，rc 的交互式初始化不需要，
 * 也避免触发 macOS 的目录访问授权弹窗。Windows 的图形进程本来就有完整用户环境，不处理。
 */
export function loginShellPath(): Promise<string | null> {
  if (!loginPath) loginPath = captureLoginShellPath()
  return loginPath
}

/** 测试用：重置缓存 */
export function resetLoginShellPath(): void {
  loginPath = null
}

function captureLoginShellPath(): Promise<string | null> {
  const shell = process.env.SHELL
  if (process.platform === 'win32' || !shell) return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile(shell, ['-l', '-c', `printf '\\n${MARKER}%s${MARKER}' "$PATH"`], { timeout: LOGIN_SHELL_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) return resolve(null)
      // rc 文件可能往 stdout 打杂音，只认标记之间的那一段
      const match = String(stdout).match(new RegExp(`${MARKER}([^]*?)${MARKER}`))
      resolve(match?.[1]?.trim() || null)
    })
  })
}

/** 子进程的 PATH：当前值在前，登录 shell 里多出来的目录接在后面 */
export async function repairedPath(current = process.env.PATH ?? ''): Promise<string> {
  const login = await loginShellPath()
  return login ? unionPath(current, login) : current
}

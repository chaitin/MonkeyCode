/**
 * [INPUT]: 依赖宿主平台标识与调用方给出的额外环境变量。
 * [OUTPUT]: 提供 runtimeEnv、runtimeSpawnEnv 和 OHOS_SHELL，按平台补充子进程环境。
 * [POS]: 运行时进程的环境准备；只放启动子进程需要的变量，不涉及账号与连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/**
 * 鸿蒙只有 toybox 提供的 sh，没有 bash；引擎按 PATH 找 `bash`、`sh` 会落空
 * （Bash 工具直接报 no usable shell found）。这里显式把解释器交给引擎。
 *
 * 用 /system/bin/sh 而不是 /bin/sh：/bin 是指向 /system/bin 的符号链接，但目录权限是
 * drwxr-x--x，非授权进程连 ls 都读不了。真实路径不依赖那个软链。
 *
 * 返回 undefined 表示不需要改动：调用方不要传 env，子进程照旧继承宿主环境，
 * 免得把宿主环境（可能含凭据）显式拷进子进程。
 */
export const OHOS_SHELL = '/system/bin/sh'

export function runtimeEnv(env: NodeJS.ProcessEnv = process.env, extra?: Record<string, string>): NodeJS.ProcessEnv | undefined {
  // Electron 的 Platform 类型不含 'ohos'（鸿蒙运行时确实返回 'ohos'），用 string 比较绕过收窄
  if ((process.platform as string) !== 'ohos') return undefined
  return { ...env, OHMYAGENT_SHELL: env.OHMYAGENT_SHELL || OHOS_SHELL, ...extra }
}

/** spawn 选项：需要时才加 env 键，其它平台保持原有调用形态。 */
export function runtimeSpawnEnv(extra?: Record<string, string>): { env?: NodeJS.ProcessEnv } {
  const env = runtimeEnv(process.env, extra)
  return env ? { env } : {}
}

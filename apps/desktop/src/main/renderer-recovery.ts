/**
 * [INPUT]: 接收工作台渲染进程的崩溃时间及上一轮计数。
 * [OUTPUT]: 提供连续崩溃计数、稳定间隔和重载、回首页、停止三种恢复动作。
 * [POS]: 工作台共用的页面恢复策略。Windows 首屏恢复优先接管特定原生崩溃。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** 一轮里前几次崩溃原地重载 */
export const RELOAD_LIMIT = 3
/** 再往后的几次退回首页；超过这个数就不再自动恢复 */
export const RESET_LIMIT = 6
/** 两次崩溃相隔超过这个时间，说明页面中间正常跑过一阵，算新的一轮 */
export const RELOAD_STABLE_MS = 60_000

export type RecoveryAction = 'reload' | 'reset' | 'stop'

export interface RendererRecoveryState {
  /** 这一轮连续崩溃的次数 */
  crashes: number
  /** 上次崩溃的时间戳 */
  lastCrashAt: number | null
}

export const initialRecoveryState = (): RendererRecoveryState => ({ crashes: 0, lastCrashAt: null })

export function recordRendererCrash(state: RendererRecoveryState, now: number): RendererRecoveryState {
  const fresh = state.lastCrashAt === null || now - state.lastCrashAt > RELOAD_STABLE_MS
  return { crashes: fresh ? 1 : state.crashes + 1, lastCrashAt: now }
}

/** 这次崩溃之后怎么恢复 */
export function recoveryAction(state: RendererRecoveryState): RecoveryAction {
  if (state.crashes <= RELOAD_LIMIT) return 'reload'
  if (state.crashes <= RESET_LIMIT) return 'reset'
  return 'stop'
}

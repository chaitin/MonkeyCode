// 主窗口渲染进程消失（崩溃、OOM、被杀）后的自动恢复策略：崩了原地重载；紧接着又崩就退回首页，
// 不再恢复上次会话（那一页的内容可能就是崩溃原因）；首页也反复崩就停手，留给用户从托盘唤起窗口时再试。
// 纯函数，不碰 Electron，便于单测；时间由调用方传入。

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

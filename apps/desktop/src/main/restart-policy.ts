/**
 * [INPUT]: 依赖监督者提供的退出次数、时间和就绪事件。
 * [OUTPUT]: 提供退避间隔、熔断判断和重启状态转换。
 * [POS]: runtime 与设计能力监督者共用的纯策略；具体进程操作留在调用方。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 运行时监督的重启策略：意外退出后按指数退避重新拉起，连续失败进入熔断。
// 纯函数，不碰 Electron，便于单测；时间由调用方传入。

export const RESTART_BACKOFF_BASE_MS = 1_000
export const RESTART_BACKOFF_MAX_MS = 30_000
/** 连续多少次未达 ready 就退出后进入熔断 */
export const RESTART_FAILURE_LIMIT = 5
/** 熔断持续时间，过后允许再试一次 */
export const RESTART_COOLDOWN_MS = 60_000

export interface RestartState {
  /** 自上次 ready 以来连续意外退出的次数 */
  failures: number
  /** 上次意外退出的时间戳 */
  lastExitAt: number | null
}

export const initialRestartState = (): RestartState => ({ failures: 0, lastExitAt: null })

/** 第 n 次连续失败后、再次拉起前要等的时间：1s、2s、4s、8s、16s，上限 30s */
export function restartBackoffMs(failures: number): number {
  if (failures <= 0) return 0
  return Math.min(RESTART_BACKOFF_BASE_MS * 2 ** (failures - 1), RESTART_BACKOFF_MAX_MS)
}

export function recordUnexpectedExit(state: RestartState, now: number): RestartState {
  return { failures: state.failures + 1, lastExitAt: now }
}

/** 运行时报告 ready：这一轮启动成功，计数清零 */
export function recordReady(): RestartState {
  return initialRestartState()
}

/** 熔断中：连续失败达到上限且冷却期未过 */
export function isCircuitOpen(state: RestartState, now: number): boolean {
  return state.failures >= RESTART_FAILURE_LIMIT && state.lastExitAt !== null && now - state.lastExitAt < RESTART_COOLDOWN_MS
}

/** 现在拉起前还要等多久；熔断中返回 null，表示暂不允许拉起 */
export function restartDelayMs(state: RestartState, now: number): number | null {
  if (isCircuitOpen(state, now)) return null
  if (state.failures === 0 || state.lastExitAt === null) return 0
  return Math.max(0, state.lastExitAt + restartBackoffMs(state.failures) - now)
}

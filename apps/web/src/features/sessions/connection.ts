/**
 * [INPUT]: 依赖 ACP 断开入口、重连回调和定时器。
 * [OUTPUT]: 提供连接代次、指数退避与账号切换时的请求失效。
 * [POS]: 会话 store 的连接生命周期；业务异步结果按代次检查归属。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { disconnect } from '@/services/acp'

// 连接纪元与重连排期。账号切换或断线后纪元加一，之前发出的异步请求结果一律作废；
// 重连按指数退避，连上后清零，手动重试也清零。主进程会按需重启运行时，第一次稍等一下再连，
// 避免在它退出的瞬间打空；一直失败也不停，只是间隔越来越长。

export const RECONNECT_BASE_MS = 1500
export const RECONNECT_MAX_MS = 30_000
/** 连续第 n 次失败后的等待：1.5s、3s、6s、12s、24s，之后封顶 30s */
export function reconnectDelay(failures: number): number {
  return Math.min(RECONNECT_BASE_MS * 2 ** Math.max(0, failures), RECONNECT_MAX_MS)
}

export interface ConnectionOptions {
  /** 下一次自动重连的时间戳，没有排期时为 null */
  setReconnectAt(at: number | null): void
  /** 退避到期后要执行的重连动作 */
  retry(): void
}

export function createConnection(options: ConnectionOptions) {
  let epoch = 0
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const clear = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  const schedule = () => {
    clear()
    const delay = reconnectDelay(failures)
    options.setReconnectAt(Date.now() + delay)
    timer = setTimeout(() => {
      timer = null
      options.setReconnectAt(null)
      options.retry()
    }, delay)
  }
  return {
    epoch: () => epoch,
    /** 发请求前记下的纪元是否仍有效 */
    current: (value: number) => value === epoch,
    /** 通道意外关闭：作废在途结果，排下一次重连（不计入失败次数） */
    lost: () => {
      epoch++
      schedule()
    },
    /** 连接成功：退避清零 */
    established: () => {
      failures = 0
      clear()
    },
    /** 连接失败：计数并排下一次重连 */
    failed: () => {
      failures++
      schedule()
    },
    /** 用户手动重试：取消排期、退避清零 */
    resetBackoff: () => {
      clear()
      failures = 0
      options.setReconnectAt(null)
    },
    /** 账号切换：作废一切并断开通道 */
    dispose: () => {
      epoch++
      clear()
      failures = 0
      disconnect()
    },
  }
}

export type Connection = ReturnType<typeof createConnection>

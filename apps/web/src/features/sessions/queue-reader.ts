/**
 * [INPUT]: 依赖队列读取函数、修订号及界面更新回调。
 * [OUTPUT]: 合并同会话的并发读取，追上在途更新，隔离重连和移除后的结果。
 * [POS]: 队列通知到数据通道快照的协调器；读取不触发任何队列写入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode, type SessionQueueResponse } from '@monkeyai/protocol'

interface Options {
  load(sessionId: string): Promise<SessionQueueResponse>
  apply(snapshot: SessionQueueResponse): void
  failed(sessionId: string, error: unknown): void
}
interface Pending { wanted: number; promise: Promise<void> }

export function createQueueReader(options: Options) {
  const pending = new Map<string, Pending>()
  const read = (sessionId: string, minimum: number): Promise<void> => {
    if (!Number.isSafeInteger(minimum) || minimum < 0) return Promise.reject(new Error(ErrorCode.sessionReadFailed))
    const previous = pending.get(sessionId)
    if (previous) { previous.wanted = Math.max(previous.wanted, minimum); return previous.promise }
    const job: Pending = { wanted: minimum, promise: Promise.resolve() }
    pending.set(sessionId, job)
    const current = () => pending.get(sessionId) === job
    job.promise = (async () => {
      try {
        do {
          const requested = job.wanted
          const snapshot = await options.load(sessionId)
          if (!current()) return
          if (snapshot.sessionId !== sessionId || !Number.isSafeInteger(snapshot.eventSeq) || snapshot.eventSeq < requested) throw new Error(ErrorCode.sessionReadFailed)
          if (snapshot.eventSeq >= job.wanted) { options.apply(snapshot); return }
        } while (current())
      } catch (error) {
        if (current()) { options.failed(sessionId, error); throw error }
      } finally {
        if (current()) pending.delete(sessionId)
      }
    })()
    return job.promise
  }
  return { read, clear: () => pending.clear(), forget: (sessionId: string) => pending.delete(sessionId) }
}

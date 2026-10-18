/**
 * [INPUT]: 依赖历史修订通知、当前阅读位置和既有分页加载函数。
 * [OUTPUT]: 合并超大正文的刷新通知，等待导航完成，禁止将旧历史自动切回最新。
 * [POS]: 控制通知到 HTTP 历史的协调器；断线与视图移除后旧任务失效。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionHistoryChangedNotification } from '@monkeyai/protocol'

interface Options {
  visible(id: string): boolean
  latest(id: string): boolean
  revision(id: string): number | undefined
  mark(id: string): void
  wait(id: string): Promise<void> | undefined
  load(id: string): Promise<number | null>
}
export function createHistoryRefresh(options: Options) {
  const pending = new Map<string, { wanted: number }>()
  const changed = ({ sessionId: id, eventSeq }: SessionHistoryChangedNotification): void => {
    if (!Number.isSafeInteger(eventSeq) || eventSeq < 0 || !options.visible(id) || eventSeq <= (options.revision(id) ?? -1)) return
    options.mark(id)
    const existing = pending.get(id)
    if (existing) { existing.wanted = Math.max(existing.wanted, eventSeq); return }
    const job = { wanted: eventSeq }
    pending.set(id, job)
    const current = () => pending.get(id) === job && options.visible(id)
    void (async () => {
      try {
        while (current()) {
          await options.wait(id)
          if (!current() || !options.latest(id)) return
          if ((options.revision(id) ?? -1) >= job.wanted) return
          const requested = job.wanted
          const revision = await options.load(id)
          if (!current() || revision === null || revision < requested || revision >= job.wanted) return
        }
      } finally { if (pending.get(id) === job) pending.delete(id) }
    })().catch(() => {})
  }
  return { changed, clear: () => pending.clear(), forget: (id: string) => pending.delete(id) }
}

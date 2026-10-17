/**
 * [INPUT]: 依赖带事件位置的 ACP 文本增量和批次应用回调。
 * [OUTPUT]: 合并渲染批次，保留原始顺序，限制后台定时器节流时的积压。
 * [POS]: 会话 store 的显示调度；历史缓冲仍由历史加载流程持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionNotification } from '@agentclientprotocol/sdk'

const FLUSH_MS = 33
export function createStreamingUpdates(apply: (id: string, updates: SessionNotification[]) => void) {
  const pending = new Map<string, SessionNotification[]>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = (id: string) => {
    const updates = pending.get(id)
    if (!updates) return
    pending.delete(id)
    if (!pending.size) { clearTimeout(timer); timer = undefined }
    apply(id, updates)
  }
  const flushAll = () => { for (const id of [...pending.keys()]) flush(id) }
  return {
    flush, flushAll,
    forget: (id: string) => pending.delete(id),
    clear: () => { clearTimeout(timer); timer = undefined; pending.clear() },
    push: (notification: SessionNotification) => {
      const id = notification.sessionId, batch = pending.get(id)
      if (batch) batch.push(notification)
      else pending.set(id, [notification])
      if (batch && batch.length >= 256) { flush(id); return }
      timer ??= setTimeout(() => { timer = undefined; flushAll() }, FLUSH_MS)
    },
  }
}

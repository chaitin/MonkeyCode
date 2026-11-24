/**
 * [INPUT]: 依赖大状态字段、修订通知和数据读取回调。
 * [OUTPUT]: 合并详情读取，按字段拒绝迟到值；文件增量推进在途完整清单的读取下限，不把增量当作完整快照；在途任务详情追上控制摘要的修订，不覆盖较新的运行标记。
 * [POS]: 已加载会话的详情读取边界。重连后仅收到任务摘要时补读清单；详情响应不产生完成事件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode, SESSION_STATE_DETAIL_FIELDS, type SessionStateDetailField, type SessionStateDetails, type SessionStateNotification } from '@monkeyai/protocol'
import type { SessionNotification } from '@agentclientprotocol/sdk'

interface Options {
  enabled(id: string): boolean
  load(id: string): Promise<SessionStateDetails>
  apply(value: SessionStateNotification): void
  failed(id: string, error: unknown): void
}
interface Entry { covered: Map<SessionStateDetailField, number>; wanted: Map<SessionStateDetailField, number>; running: boolean }
const MAX_READS = 3

export function createStateReader(options: Options) {
  const entries = new Map<string, Entry>()
  const entry = (id: string) => {
    let value = entries.get(id)
    if (!value) { value = { covered: new Map(), wanted: new Map(), running: false }; entries.set(id, value) }
    return value
  }
  const coverField = (value: Entry, field: SessionStateDetailField, seq: number) => {
    value.covered.set(field, Math.max(value.covered.get(field) ?? -1, seq))
    if ((value.wanted.get(field) ?? Infinity) <= seq) value.wanted.delete(field)
  }
  const start = (id: string, value: Entry) => {
    if (value.running || !value.wanted.size) return
    value.running = true
    const current = () => entries.get(id) === value && options.enabled(id)
    void (async () => {
      try {
        for (let attempt = 0; attempt < MAX_READS && value.wanted.size; attempt++) {
          const minimum = Math.max(...value.wanted.values())
          const result = await options.load(id)
          if (!current()) return
          if (!value.wanted.size) return
          if (result.sessionId !== id || !Number.isSafeInteger(result.eventSeq) || result.eventSeq < minimum) throw new Error(ErrorCode.sessionReadFailed)
          const state: Record<string, unknown> = {}
          for (const [field, wanted] of value.wanted) {
            if (result.eventSeq < wanted || result.eventSeq < (value.covered.get(field) ?? -1)) continue
            if (!Object.hasOwn(result.state, field)) throw new Error(ErrorCode.sessionReadFailed)
            state[field] = result.state[field]
            coverField(value, field, result.eventSeq)
          }
          if (Object.keys(state).length) options.apply({ sessionId: id, state, eventSeq: result.eventSeq, finish: false })
        }
        if (current() && value.wanted.size) throw new Error(ErrorCode.sessionReadBusy)
      } catch (error) { if (current() && value.wanted.size) options.failed(id, error) }
      finally { value.running = false }
    })()
  }
  const notice = (notification: SessionStateNotification): SessionStateNotification => {
    const { sessionId: id, eventSeq: seq } = notification
    if (!options.enabled(id) || !Number.isSafeInteger(seq) || seq < 0) return notification
    const value = entry(id), state = { ...notification.state }
    // 重连后运行时可能只推列表摘要。缓存的任务行需要同修订的详情才能恢复操作。
    if (notification.taskSummary && !state.tasks && !notification.stateDeferred?.length && seq > (value.covered.get('tasks') ?? -1)) {
      notification = { ...notification, stateDeferred: ['tasks'] }
    }
    for (const field of SESSION_STATE_DETAIL_FIELDS) {
      if (!Object.hasOwn(state, field)) continue
      if (seq < (value.covered.get(field) ?? -1)) delete state[field]
      else coverField(value, field, seq)
    }
    for (const field of notification.stateDeferred ?? []) {
      if (!SESSION_STATE_DETAIL_FIELDS.includes(field) || seq <= (value.covered.get(field) ?? -1)) continue
      value.wanted.set(field, Math.max(value.wanted.get(field) ?? -1, seq))
    }
    // 摘要也确认了任务修订；在途正文必须追上它，不能用旧任务列表清掉运行标记。
    if (notification.taskSummary && value.wanted.has('tasks')) value.wanted.set('tasks', Math.max(value.wanted.get('tasks')!, seq))
    start(id, value)
    return { ...notification, state }
  }
  return {
    notice,
    update: (notification: SessionNotification): SessionNotification | null => {
      const id = notification.sessionId, seq = notification._meta?.eventSeq
      if (!options.enabled(id) || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return notification
      const value = entry(id)
      if (notification.update.sessionUpdate === 'plan') {
        if (seq < (value.covered.get('plan') ?? -1)) return null
        coverField(value, 'plan', seq)
      }
      if (Array.isArray(notification._meta?.fileChanges) && notification._meta.fileChanges.length) {
        value.covered.set('files', Math.max(value.covered.get('files') ?? -1, seq))
        // 增量只能保护已有条目，不能满足仍需补齐其他文件的完整读取。
        const wanted = value.wanted.get('files')
        if (wanted !== undefined) value.wanted.set('files', Math.max(wanted, seq))
      }
      if (Array.isArray(notification._meta?.files)) {
        if (seq < (value.covered.get('files') ?? -1)) { const meta = { ...notification._meta }; delete meta.files; return { ...notification, _meta: meta } }
        coverField(value, 'files', seq)
      }
      return notification
    },
    cover: (id: string, seq: number) => { if (options.enabled(id)) { const value = entry(id); for (const field of SESSION_STATE_DETAIL_FIELDS) coverField(value, field, seq) } },
    clear: () => entries.clear(), forget: (id: string) => entries.delete(id),
  }
}

/**
 * [INPUT]: 消息工具引用、工具投影、历史修订与按需全文读取器。
 * [OUTPUT]: 缓存工具语义字段；工具小结通知直接更新已索引或尚未读入的旧调用；两路补读截断输出，保留失败提示，旧响应不覆盖新调用，全文到达后解除结构化预览限制，关闭后停止排队读取。
 * [POS]: 对话搜索的独立工具文字索引，不渲染历史、写回全文或改变阅读位置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { StoredMessage } from '@monkeyai/protocol'
import type { ToolCallView } from '@/entities/tool-call/types'
import { toolSearchParts } from '@/entities/tool-call/tool-search'
import type { SearchRecord } from './conversation-search'

type PageTarget = Pick<SearchRecord, 'cursor' | 'direction'>
interface Snapshot { message: StoredMessage; calls: ToolCallView[]; eventSeq: number; target: PageTarget; records: SearchRecord[]; labels: (string | undefined)[] }
interface Output { key: string; pending: boolean; text?: string; error?: string }
const outputKey = (call: ToolCallView) => JSON.stringify([call.output, call.outputLength, call.outputTruncated, call.status])

export class ToolSearchIndex {
  private messages = new Map<string, Snapshot>()
  private outputs = new Map<string, Output>()
  private summaries = new Map<string, string>()
  private queue: (() => Promise<void>)[] = []
  private active = 0
  private disposed = false
  constructor(private changed?: () => void, private readOutput?: (id: string) => Promise<string>, private labelFor?: (call: ToolCallView) => string | undefined) {}

  get pending() { return [...this.outputs.values()].filter(output => output.pending).length }
  get error() { return [...this.outputs.values()].find(output => output.error)?.error }
  get records() {
    for (const snapshot of this.messages.values()) if (snapshot.calls.some((call, index) => this.labelFor?.(call) !== snapshot.labels[index])) this.build(snapshot)
    return [...this.messages.values()].flatMap(snapshot => snapshot.records)
  }
  dispose() { this.disposed = true; this.queue = []; for (const output of this.outputs.values()) output.pending = false }

  summarize(ids: readonly string[], summary: string) {
    const changed = new Set(ids.filter(id => this.summaries.get(id) !== summary))
    if (!changed.size) return
    for (const id of changed) this.summaries.set(id, summary)
    for (const snapshot of this.messages.values()) if (snapshot.calls.some(call => changed.has(call.id))) this.build(snapshot)
    this.changed?.()
  }

  private pump() {
    while (!this.disposed && this.active < 2 && this.queue.length) {
      this.active++
      void this.queue.shift()!().finally(() => { this.active--; this.pump() })
    }
  }

  private prepare(call: ToolCallView) {
    if (!call.outputTruncated) { this.outputs.delete(call.id); return }
    if (!this.readOutput || this.disposed) return
    const key = outputKey(call)
    if (this.outputs.get(call.id)?.key === key) return
    const output: Output = { key, pending: true }
    this.outputs.set(call.id, output)
    this.queue.push(async () => {
      if (this.disposed || this.outputs.get(call.id) !== output) { output.pending = false; return }
      try {
        const text = await this.readOutput!(call.id)
        if (this.disposed || this.outputs.get(call.id) !== output) return
        output.text = text
        for (const snapshot of this.messages.values()) if (snapshot.calls.some(item => item.id === call.id)) this.build(snapshot)
      } catch (reason) {
        if (!this.disposed && this.outputs.get(call.id) === output) output.error = (reason as Error).message
      } finally {
        output.pending = false
        if (!this.disposed) this.changed?.()
      }
    })
    this.pump()
  }

  private build(snapshot: Snapshot) {
    const { message, calls, eventSeq, target } = snapshot
    snapshot.labels = calls.map(call => this.labelFor?.(call))
    snapshot.records = calls.flatMap((call, index) => {
      const output = this.outputs.get(call.id)
      const source = this.summaries.has(call.id) ? { ...call, summary: this.summaries.get(call.id) } : call
      const current = output?.key === outputKey(call) && output.text !== undefined ? { ...source, output: output.text, outputTruncated: false } : source
      const ancestors: string[] = []
      let parent = call.parentToolCallId
      while (parent && !ancestors.includes(parent) && parent !== call.id) {
        ancestors.push(parent)
        parent = calls.find(item => item.id === parent)?.parentToolCallId
      }
      return toolSearchParts(current, snapshot.labels[index]).map(part => ({
        messageId: message.id, role: message.role, at: message.at, source: [], text: part.text, eventSeq, ...target,
        tool: { toolCallId: call.id, partKey: part.key, ancestors },
      }))
    })
  }

  upsert(message: StoredMessage, all: Record<string, ToolCallView>, eventSeq: number, target: PageTarget) {
    if (message.role !== 'assistant') return
    const previous = this.messages.get(message.id)
    if (previous && previous.eventSeq > eventSeq) return
    const ids = new Set(message.parts.flatMap(part => part.type === 'tool_call' ? [part.toolCallId] : []))
    const available = Object.values(all)
    let expanded = true
    while (expanded) {
      expanded = false
      for (const call of available) if (call.parentToolCallId && ids.has(call.parentToolCallId) && !ids.has(call.id)) { ids.add(call.id); expanded = true }
    }
    const calls = available.filter(call => ids.has(call.id)).map(call =>
      call.deferredDetail ? previous?.calls.find(saved => saved.id === call.id && !saved.deferredDetail) ?? call : call)
    // 部分历史投影尚无对应卡片时，不用空投影抹掉已读到的记录。
    if (ids.size && !calls.length) return
    if (previous && previous.calls.length === calls.length && calls.every((call, index) => call === previous.calls[index])) {
      if (previous.eventSeq !== eventSeq || previous.target.cursor !== target.cursor || previous.target.direction !== target.direction) {
        previous.eventSeq = eventSeq; previous.target = target
        previous.records = previous.records.map(record => ({ ...record, eventSeq, ...target }))
      }
      return
    }
    const snapshot: Snapshot = { message, calls, eventSeq, target, records: [], labels: [] }
    this.messages.set(message.id, snapshot)
    for (const call of calls) this.prepare(call)
    this.build(snapshot)
  }
}

/**
 * [INPUT]: 依赖带修订号的会话事件与共享预算。
 * [OUTPUT]: 限制单会话及窗口的历史回放缓冲，记录未保留事件的覆盖边界。
 * [POS]: 历史请求期间的临时事件容器；超限不截断正文，调用方必须取得覆盖边界的快照。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BufferedEvent } from './transcript'

export const HISTORY_BUFFER_BUDGET = { viewBytes: 2 * 1024 * 1024, viewEvents: 512, totalBytes: 8 * 1024 * 1024, totalEvents: 2048 }
export const HISTORY_READ_ATTEMPTS = 3
type Budget = typeof HISTORY_BUFFER_BUDGET
interface Entry { owner: HistoryBuffer; event: BufferedEvent; bytes: number }
const encoder = new TextEncoder()

export class HistoryBuffer {
  readonly entries = new Set<Entry>()
  bytes = 0
  private lostThrough = -1
  private unknownLoss = false
  constructor(readonly id: string, private readonly owner: HistoryBuffers) {}
  push(event: BufferedEvent): void { this.owner.append(this, event) }
  events(): BufferedEvent[] { return [...this.entries].map(entry => entry.event) }
  coveredBy(eventSeq: number): boolean {
    return Number.isSafeInteger(eventSeq) && eventSeq >= 0 && !this.unknownLoss && eventSeq >= this.lostThrough
  }
  lost(event: BufferedEvent): void {
    const revision = event.type === 'update' ? event.value._meta?.eventSeq : event.value.eventSeq
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || revision !== event.seq) this.unknownLoss = true
    else this.lostThrough = Math.max(this.lostThrough, event.seq)
  }
}

export class HistoryBuffers {
  private readonly buffers = new Map<string, HistoryBuffer>()
  private readonly entries = new Set<Entry>()
  private bytes = 0
  private readonly budget: Budget
  constructor(budget: Partial<Budget> = {}) { this.budget = { ...HISTORY_BUFFER_BUDGET, ...budget } }
  get(id: string): HistoryBuffer | undefined { return this.buffers.get(id) }
  begin(id: string): HistoryBuffer {
    this.delete(id)
    const buffer = new HistoryBuffer(id, this)
    this.buffers.set(id, buffer)
    return buffer
  }
  delete(id: string): void {
    const buffer = this.buffers.get(id)
    if (!buffer) return
    this.buffers.delete(id)
    for (const entry of buffer.entries) this.remove(entry)
  }
  clear(): void { for (const id of this.buffers.keys()) this.delete(id) }
  // 统计的是保留事件的 UTF-8 JSON 字节，视图、编码临时对象和 HTTP 正文另计。
  usage(): { bytes: number; events: number } { return { bytes: this.bytes, events: this.entries.size } }
  append(buffer: HistoryBuffer, event: BufferedEvent): void {
    if (this.buffers.get(buffer.id) !== buffer) return
    const json = JSON.stringify(event)
    const size = json.length > this.budget.viewBytes ? this.budget.viewBytes + 1 : encoder.encode(json).length
    if (size > this.budget.viewBytes || size > this.budget.totalBytes) { buffer.lost(event); return }
    const entry: Entry = { owner: buffer, event, bytes: size }
    buffer.entries.add(entry); buffer.bytes += size
    this.entries.add(entry); this.bytes += size
    while (buffer.bytes > this.budget.viewBytes || buffer.entries.size > this.budget.viewEvents) this.evict(buffer.entries.values().next().value!)
    while (this.bytes > this.budget.totalBytes || this.entries.size > this.budget.totalEvents) this.evict(this.entries.values().next().value!)
  }
  private evict(entry: Entry): void { entry.owner.lost(entry.event); this.remove(entry) }
  private remove(entry: Entry): void {
    this.entries.delete(entry); this.bytes -= entry.bytes
    entry.owner.entries.delete(entry); entry.owner.bytes -= entry.bytes
  }
}

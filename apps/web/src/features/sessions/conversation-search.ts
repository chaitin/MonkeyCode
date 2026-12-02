/**
 * [INPUT]: 依赖共享 Unicode 匹配位置。 依赖历史分页、共享可见文字解析、工具语义索引与消息版本。
 * [OUTPUT]: 逐条产出命中，支持暂停和继续匹配；折叠预览不覆盖完整历史，切换语言复用已验证的路径及历史分页。
 * [POS]: 对话内查找的计算与历史缓存；不修改会话显示区间，也不渲染历史消息。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionHistoryPage, StoredMessage } from '@monkeyai/protocol'
import { textMatches } from '@/shared/text-search'
import type { MarkdownFiles } from '@/shared/markdown/MarkdownFile'
import { workspaceRelativePath } from '@/shared/workspace-path'
import type { ViewMessage, ViewToolCall } from './types'
import type { ToolSearchTarget } from '@/entities/tool-call/tool-search'
import { ToolSearchIndex } from './conversation-search-tools'
import { userMessageBody, visibleUserParts } from './transcript'
import { normalizeSearchText, visibleSearchText, resolveSearchFileText, type SearchFileText } from './conversation-search-text'
export { searchRanges, watchSearchText } from './conversation-search-text'

export interface SearchRecord {
  messageId: string
  role: StoredMessage['role']
  at: number
  source: string[]
  text: string
  eventSeq: number
  cursor: string | null
  direction: 'older' | 'newer'
  tool?: ToolSearchTarget
}
export interface SearchHit extends SearchRecord {
  key: string
  occurrence: number
  start: number
  end: number
  before: string
  match: string
  after: string
}

function searchSource(message: StoredMessage): string[] {
  const parts = message.role === 'user' ? visibleUserParts(message.parts) : message.parts
  return parts.flatMap(part => part.type === 'text' ? [message.role === 'user' ? userMessageBody(part.text) : part.text] : [])
}

export const searchText = (message: StoredMessage, userMarkdown = true) => normalizeSearchText(searchSource(message).map(source => visibleSearchText(source, message.role, userMarkdown)).join(' '))
const sameSource = (previous: string[] | undefined, next: string[]) => previous?.length === next.length && previous.every((source, index) => source === next[index])

interface FileSearchRecord {
  final: boolean
  pending: boolean
  text?: string
  workspace?: string
  parts?: SearchFileText[]
}

export class ConversationSearchHistory {
  readonly records = new Map<string, SearchRecord>()
  private liveRecords = new Map<string, SearchRecord>()
  private matches = new WeakMap<SearchRecord, { query: string; text: string; hits: SearchHit[] }>()
  private fileText = new WeakMap<string[], FileSearchRecord>()
  pendingFiles = 0
  readonly tools: ToolSearchIndex
  constructor(private files?: MarkdownFiles, private workspace: string | (() => string) = '', private changed?: () => void, readOutput?: (id: string) => Promise<string>, labelFor?: (call: ViewToolCall) => string | undefined) {
    this.tools = new ToolSearchIndex(changed, readOutput, labelFor)
  }
  dispose() { this.tools.dispose() }

  private prepareFiles(record: SearchRecord, message: StoredMessage, final: boolean): void {
    if (!this.files || record.role !== 'assistant' || this.fileText.get(record.source)?.final === final) return
    const files = this.files.paths?.length || !message.files?.length ? this.files : {
      ...this.files,
      paths: message.files.filter(file => file.operation !== 'deleted').map(file => workspaceRelativePath(file.path, this.files!.root ?? '')).filter((path): path is string => path !== null),
    }
    const state: FileSearchRecord = { final, pending: false }
    this.fileText.set(record.source, state)
    const pending = record.source.map(source => resolveSearchFileText(source, files, final))
    if (!pending.some(Boolean)) return
    state.pending = true
    this.pendingFiles++
    void Promise.all(record.source.map((source, index) => pending[index] ?? Promise.resolve(visibleSearchText(source, record.role)))).then(parts => {
      if (parts.some(part => typeof part === 'function')) state.parts = parts
      else state.text = normalizeSearchText(parts.join(' '))
    }).catch(() => {}).finally(() => {
      state.pending = false
      this.pendingFiles--
      this.changed?.()
    })
  }

  nextCursor: string | null | undefined
  complete = false

  merge(page: SessionHistoryPage, cursor: string | null): void {
    const target = page.olderCursor !== null
      ? { cursor: page.olderCursor, direction: 'newer' as const }
      : { cursor, direction: 'older' as const }
    for (const message of page.messages) {
      const previous = this.records.get(message.id)
      if (previous && previous.eventSeq > page.eventSeq) continue
      const source = searchSource(message)
      const record: SearchRecord = {
        messageId: message.id, role: message.role, at: message.at, source: sameSource(previous?.source, source) ? previous!.source : source,
        text: sameSource(previous?.source, source) ? previous!.text : searchText(message),
        eventSeq: page.eventSeq, ...target,
      }
      this.records.set(message.id, record)
      this.tools.upsert(message, page.toolCalls, page.eventSeq, target)
      this.prepareFiles(record, message, page.session.status !== 'running' || page.newerCursor !== null || message.id !== page.messages.at(-1)?.id)
    }
  }

  add(page: SessionHistoryPage, cursor: string | null): void {
    this.merge(page, cursor)
    this.nextCursor = page.olderCursor
    this.complete = page.olderCursor === null
  }

  hits(query: string, live: ViewMessage[] = [], userMarkdown = true, liveRevision = Infinity, streamingId?: string, liveTools: Record<string, ViewToolCall> = {}): SearchHit[] {
    return Array.from(this.scan(query, live, userMarkdown, liveRevision, streamingId, liveTools)).filter((hit): hit is SearchHit => !!hit)
  }

  *scan(query: string, live: ViewMessage[] = [], userMarkdown = true, liveRevision = Infinity, streamingId?: string, liveTools: Record<string, ViewToolCall> = {}): Generator<SearchHit | undefined> {
    query = normalizeSearchText(query)
    if (!query) return
    const records = new Map(this.records)
    const liveIds = new Set<string>()
    for (const message of live) {
      yield undefined
      liveIds.add(message.id)
      const saved = records.get(message.id)
      const eventSeq = message.lastUpdate?.eventSeq ?? liveRevision
      if (saved && (message.deferredSteps || saved.eventSeq > eventSeq)) continue
      this.tools.upsert(message, liveTools, eventSeq, saved ? { cursor: saved.cursor, direction: saved.direction } : { cursor: null, direction: 'older' })
      const source = searchSource(message)
      if (sameSource(saved?.source, source)) { this.prepareFiles(saved!, message, message.id !== streamingId); continue }
      let record = this.liveRecords.get(message.id)
      if (!record || !sameSource(record.source, source)) {
        record = {
          messageId: message.id, role: message.role, at: message.at, cursor: null, direction: 'older',
          ...saved, source, text: searchText(message), eventSeq,
        }
        this.liveRecords.set(message.id, record)
      }
      this.prepareFiles(record, message, message.id !== streamingId)
      records.set(message.id, record)
    }
    for (const record of this.tools.records) records.set(JSON.stringify([record.messageId, record.tool]), record)
    for (const id of this.liveRecords.keys()) if (!liveIds.has(id)) this.liveRecords.delete(id)
    const workspace = typeof this.workspace === 'string' ? this.workspace : this.workspace()
    for (const record of [...records.values()].sort((a, b) => b.at - a.at)) {
      yield undefined
      const fileText = this.fileText.get(record.source)
      if (fileText?.pending) continue
      if (fileText?.parts && fileText.workspace !== workspace) {
        fileText.text = normalizeSearchText(fileText.parts.map(part => typeof part === 'string' ? part : part(workspace)).join(' '))
        fileText.workspace = workspace
      }
      const text = record.role === 'user' && !userMarkdown ? normalizeSearchText(record.source.join('\n\n')) : fileText?.text ?? record.text
      const cached = this.matches.get(record)
      if (cached?.query === query && cached.text === text) { yield* cached.hits; continue }
      const found: SearchHit[] = []
      let occurrence = 0
      for (const { start, end } of textMatches(text, query)) {
        found.push({
          ...record, text, key: JSON.stringify(record.tool ? [record.messageId, record.tool.toolCallId, record.tool.partKey, occurrence] : [record.messageId, occurrence]), occurrence: occurrence++, start, end,
          before: (start > 36 ? '…' : '') + text.slice(Math.max(0, start - 36), start),
          match: text.slice(start, end),
          after: text.slice(end, end + 60) + (end + 60 < text.length ? '…' : ''),
        })
        yield found[found.length - 1]
      }
      this.matches.set(record, { query, text, hits: found })
    }
  }
}

/**
 * [INPUT]: 工具调用投影、调用记录 JSON 与选中的语义字段位置。
 * [OUTPUT]: 仅索引可查看的名称、说明、参数及输出，卡片本地化名称独立定位且不改写原始记录；排除调用身份、隐藏句柄及脱敏值，结构化文字返回逐层过滤，并将匹配映射回多层 JSON 转义文字。
 * [POS]: 搜索和调用记录共用的纯文字契约，不读取服务或创建 DOM。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ToolCallView } from './types'
import { continuedAgentId, describeTool, inputRecord, inputText } from './presentation'

export interface ToolSearchTarget { toolCallId: string; partKey: string; ancestors: string[] }
export interface ToolSearchSelection { target: ToolSearchTarget; query: string; start: number; end: number }
interface EncodedRecord { path: (string | number)[]; raw: string }
export interface ToolSearchPart { key: string; path: (string | number)[]; kind: 'key' | 'value'; raw: string; text: string; encoded?: EncodedRecord[] }
const normalize = (text: string) => text.replace(/\s+/gu, ' ').trim()
const hidden = new Set(['_meta', 'sessionId', 'toolCallId', 'parentToolCallId', 'requestId', 'tabId', 'snapshotId', 'ref', 'frameId', 'dialogId', 'downloadId', 'fileIds'])

export function toolSearchLabel(call: ToolCallView, translate: (key: string) => string, background = false): string | undefined {
  const { action } = describeTool(call)
  const continued = continuedAgentId(call)
  if (continued || action === 'agent' || action === 'agentBackground') return translate('tools.actions.' + (continued ? 'agentResume' : background ? 'agentBackground' : 'agent'))
  if (action === 'other' || action === 'executeCode') return
  if ((action === 'command' || action === 'commandBackground') && inputText(inputRecord(call.input), 'description').trim()) return
  return translate('tools.actions.' + action)
}

export function toolSearchParts(call: ToolCallView, label?: string): ToolSearchPart[] {
  const parts: ToolSearchPart[] = []
  const add = (path: (string | number)[], kind: ToolSearchPart['kind'], raw: string, encoded: EncodedRecord[]) => {
    const text = normalize(raw)
    if (text && !/^\[(?:redacted|已脱敏)\]$/iu.test(text)) parts.push({ key: JSON.stringify([path, kind]), path, kind, raw, text, ...(encoded.length ? { encoded } : {}) })
  }
  const visit = (value: unknown, path: (string | number)[], encoded: EncodedRecord[] = []) => {
    if (typeof value === 'string' && /^\s*[\[{]/u.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value)
        if (parsed !== null && typeof parsed === 'object') {
          visit(parsed, path, [...encoded, { path, raw: value }])
          return
        }
      } catch {
        // 截断的结构化预览不能绕过字段过滤，待全文补读后再索引。
        if (path[0] === 'output' && call.outputTruncated) return
      }
    }
    if (Array.isArray(value)) value.forEach((item, index) => visit(item, [...path, index], encoded))
    else if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (hidden.has(key) || item === undefined) continue
        const next = [...path, key]
        add(next, 'key', key, encoded)
        visit(item, next, encoded)
      }
    } else if (value !== undefined) add(path, 'value', typeof value === 'string' ? value : JSON.stringify(value), encoded)
  }
  for (const field of ['name', 'title', 'summary', 'input', 'output'] as const) visit(call[field], [field])
  if (label && ![call.name, call.title].some(value => value?.includes(label))) parts.push({ key: 'label', path: [], kind: 'value', raw: label, text: normalize(label) })
  return parts
}

/** 找到真实 JSON 中对应的键或值，不依赖重复字符串的首次出现位置。 */
function jsonPart(record: string, part: Pick<ToolSearchPart, 'path' | 'kind'>): { start: number; quoted: boolean } | undefined {
  let cursor = 0
  let found: { start: number; quoted: boolean } | undefined
  const space = () => { while (/\s/u.test(record[cursor] ?? '') && cursor < record.length) cursor++ }
  const stringEnd = () => {
    cursor++
    while (cursor < record.length) {
      if (record[cursor] === '\\') cursor += 2
      else if (record[cursor++] === '"') break
    }
  }
  const same = (path: (string | number)[]) => path.length === part.path.length && path.every((key, index) => key === part.path[index])
  const visit = (path: (string | number)[]) => {
    space()
    const start = cursor
    if (part.kind === 'value' && same(path)) found = { start, quoted: record[start] === '"' }
    if (record[cursor] === '{') {
      cursor++; space()
      while (record[cursor] !== '}' && cursor < record.length) {
        const keyStart = cursor
        stringEnd()
        const key = JSON.parse(record.slice(keyStart, cursor)) as string
        const next = [...path, key]
        if (part.kind === 'key' && same(next)) found = { start: keyStart, quoted: true }
        space(); cursor++
        visit(next); space()
        if (record[cursor] !== ',') break
        cursor++; space()
      }
      cursor++
    } else if (record[cursor] === '[') {
      cursor++; space()
      let index = 0
      while (record[cursor] !== ']' && cursor < record.length) {
        visit([...path, index++]); space()
        if (record[cursor] !== ',') break
        cursor++; space()
      }
      cursor++
    } else if (record[cursor] === '"') stringEnd()
    else while (cursor < record.length && !/[\s,\]}]/u.test(record[cursor]!)) cursor++
  }
  visit([])
  return found
}

export function toolRecordRange(call: ToolCallView, record: string, selection: ToolSearchSelection): [number, number] | undefined {
  const part = toolSearchParts(call).find(part => part.key === selection.target.partKey)
  if (!part || selection.end <= selection.start) return
  const query = normalize(selection.query)
  const expression = new RegExp(query.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&'), 'iu')
  if (!query || expression.exec(part.text.slice(selection.start, selection.end))?.[0].length !== selection.end - selection.start) return
  const layers: { start: number; raw: string }[] = []
  let current = record, prefix = 0
  for (const encoded of part.encoded ?? []) {
    const position = jsonPart(current, { path: encoded.path.slice(prefix), kind: 'value' })
    if (!position?.quoted) return
    layers.push({ start: position.start, raw: encoded.raw })
    current = encoded.raw
    prefix = encoded.path.length
  }
  const position = jsonPart(current, { ...part, path: part.path.slice(prefix) })
  if (!position) return
  let length = 0, from: number | undefined, to: number | undefined
  for (const token of part.raw.matchAll(/\S+/gu)) {
    if (length) length++
    const start = length
    length += token[0].length
    if (from === undefined && selection.start >= start && selection.start < length) from = token.index + selection.start - start
    if (selection.end > start && selection.end <= length) { to = token.index + selection.end - start; break }
  }
  if (from === undefined || to === undefined) return
  const offset = (index: number) => position.start + (position.quoted ? 1 + JSON.stringify(part.raw.slice(0, index)).length - 2 : index)
  let range: [number, number] = [offset(from), offset(to)]
  for (const layer of layers.reverse()) {
    const encodedOffset = (index: number) => layer.start + 1 + JSON.stringify(layer.raw.slice(0, index)).length - 2
    range = [encodedOffset(range[0]), encodedOffset(range[1])]
  }
  return range
}

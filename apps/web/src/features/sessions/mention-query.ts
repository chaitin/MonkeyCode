/**
 * [INPUT]: 依赖工作区搜索条目的路径与类型，以及输入正文和选区位置。
 * [OUTPUT]: 提供文件引用的查询、插入、补全与正文分段函数，以及 MentionQuery、MentionSegment 类型。
 * [POS]: 会话输入与消息气泡共用的引用语法；只解析文本，文件存在性由搜索或读取入口校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WorkspaceSearchEntry } from '@monkeyai/protocol'

// 输入框里 `@路径` 的语法定在这里：@ 前是行首或空白；不带引号时到下一个空白为止，带引号时是 @"…"。
// 补全产生的文本永远满足这条语法，气泡里的 chip 和以后可能的运行时解析都按它来。

export interface MentionQuery { start: number; end: number; query: string; quoted: boolean }

/** 光标所在的 @ token；@ 前必须是行首或空白，光标必须在 token 末尾且没有选区，否则返回 null */
export function mentionQuery(text: string, caret: number, selectionEnd = caret): MentionQuery | null {
  if (caret !== selectionEnd || caret > text.length) return null
  const head = text.slice(0, caret)
  const after = text[caret]
  const plain = /(^|\s)@([^\s"@]*)$/u.exec(head)
  if (plain) {
    if (after !== undefined && !/\s/u.test(after)) return null
    return { start: plain.index + plain[1].length, end: caret, query: plain[2], quoted: false }
  }
  // 引号形式还在输入中：闭合引号还没打，或者补全目录后光标停在闭合引号前面
  const quoted = /(^|\s)@"([^"\n]*)$/u.exec(head)
  if (quoted) {
    if (after !== undefined && after !== '"' && !/\s/u.test(after)) return null
    return { start: quoted.index + quoted[1].length, end: after === '"' ? caret + 1 : caret, query: quoted[2], quoted: true }
  }
  return null
}

/** 在光标处插入 @，两边不是空白就补空格，让光标落在一个新 token 的末尾；已经在 @ token 里则原地返回 */
export function beginMention(text: string, caret: number): { text: string; caret: number } {
  const at = Math.min(Math.max(0, caret), text.length)
  if (mentionQuery(text, at)) return { text, caret: at }
  const before = text.slice(0, at), rest = text.slice(at)
  const head = before + (before && !/\s$/u.test(before) ? ' ' : '') + '@'
  return { text: head + (rest && !/^\s/u.test(rest) ? ' ' : '') + rest, caret: head.length }
}

const needsQuotes = (path: string) => /\s/u.test(path)

/** 文件：`@path ` 并把光标放到空格后；目录：`@path/` 光标停在斜杠后，浮层继续列该目录。含空白的路径加引号 */
export function completeMention(text: string, query: MentionQuery, entry: WorkspaceSearchEntry): { text: string; caret: number } {
  const rest = text.slice(query.end)
  if (entry.kind === 'directory') {
    const path = entry.path + '/'
    const head = text.slice(0, query.start) + (needsQuotes(path) ? '@"' + path : '@' + path)
    return { text: head + (needsQuotes(path) ? '"' : '') + rest, caret: head.length }
  }
  const head = text.slice(0, query.start) + '@' + (needsQuotes(entry.path) ? `"${entry.path}"` : entry.path)
  const tail = /^\s/u.test(rest) ? rest : ' ' + rest
  return { text: head + tail, caret: head.length + 1 }
}

export type MentionSegment = { type: 'text'; text: string } | { type: 'mention'; path: string; raw: string }

const MENTION_TOKEN = /(^|\s)(@(?:"([^"\n]+)"|([^\s"@]+)))/gu
const TRAILING_PUNCTUATION = /[,;:!?)\]}>，；：！？）】」』》…]+$/u

/** 把正文切成文本和引用两种片段，供气泡渲染 chip；只认语法，不校验文件存在。不带 / 或 . 的 token 不算路径 */
export function mentionSegments(text: string): MentionSegment[] {
  const segments: MentionSegment[] = []
  let last = 0
  for (const match of text.matchAll(MENTION_TOKEN)) {
    let raw = match[2], path = match[3] ?? match[4]!
    if (match[4] !== undefined) {
      const trimmed = path.replace(TRAILING_PUNCTUATION, '')
      raw = raw.slice(0, raw.length - (path.length - trimmed.length))
      path = trimmed
    }
    if (!path || !/[/.]/u.test(path)) continue
    const start = match.index + match[1].length
    if (start > last) segments.push({ type: 'text', text: text.slice(last, start) })
    segments.push({ type: 'mention', path, raw })
    last = start + raw.length
  }
  if (last < text.length) segments.push({ type: 'text', text: text.slice(last) })
  return segments
}

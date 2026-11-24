/** 文件候选保留工作区排序；浏览器引用的展示文字不会参与目标解析。 */
import type { WorkspaceSearchEntry } from '@monkeyai/protocol'
import type { BrowserMention } from '@monkeyai/protocol/browser'
import type { MentionQuery } from './mention-query'

export type ComposerMention = WorkspaceSearchEntry | BrowserMention
export function browserName(entry: BrowserMention, builtin: string) { return entry.builtin ? builtin : entry.browser }
export function mentionRows(files: WorkspaceSearchEntry[], browsers: BrowserMention[], query: string, builtin: string): ComposerMention[] {
  const key = query.trim().toLowerCase()
  const score = (name: string) => name.toLowerCase() === key ? 0 : name.toLowerCase().startsWith(key) ? 1 : 2
  const matches = browsers.filter(entry => [browserName(entry, builtin), entry.builtin ? 'Browser' : '', entry.title, entry.site, entry.detail ?? ''].some(s => s.toLowerCase().includes(key)))
  return [...matches, ...files].sort((a, b) => {
    const rank = (entry: ComposerMention) => 'path' in entry ? score(entry.path.split('/').at(-1) ?? entry.path) : entry.kind === 'tab' ? score(entry.title || entry.site) : Math.min(score(browserName(entry, builtin)), score(entry.builtin ? 'Browser' : entry.browser.replace(/^(Google|Microsoft) /u, '')))
    return rank(a) - rank(b)
  })
}
export function insertBrowserMention(text: string, query: MentionQuery, entry: BrowserMention, builtin: string) {
  const clean = (s: string) => s.replace(/[【】｜\r\n\t]/gu, ' ').slice(0, 100)
  const browser = clean(browserName(entry, builtin))
  const label = entry.kind === 'tab' ? [clean(entry.title || entry.site), browser, entry.detail?.replace(/[【】｜\r\n\t]/gu, ' ')].filter(Boolean).join(' · ') : browser
  const before = text.slice(0, query.start) + '【' + label + '｜' + entry.reference + '】'
  const rest = text.slice(query.end)
  return { text: before + (/^\s/u.test(rest) ? rest : ' ' + rest), caret: before.length + 1 }
}
/** 编辑框显示名称；只保留编辑区间外的完整标记，重名的引用也不会互换。 */
const token = /【([^【】｜\r\n]+)｜((?:br|tab)_[a-zA-Z0-9_-]{22})】/gu
export function browserDisplay(text: string) { return text.replace(token, '【$1】') }
/** 选区按可见文字计数；只复制被完整选中的引用，截断的标签始终是普通文字。 */
export function browserRange(raw: string, from: number, to: number) {
  const visible = browserDisplay(raw)
  let shift = 0, pos = from, out = ''
  for (const m of raw.matchAll(token)) {
    const start = m.index - shift, end = start + m[1]!.length + 2
    shift += m[0].length - (end - start)
    if (start >= to) break
    if (start < from || end > to) continue
    out += visible.slice(pos, start) + m[0]; pos = end
  }
  return out + visible.slice(pos, to)
}
export function browserPlainText(raw: string) { return raw.replace(token, '$1') }
export function rawBrowserOffset(raw: string, visible: number) {
  let offset = visible
  for (const m of raw.matchAll(token)) {
    const end = m.index + m[1]!.length + 2
    if (offset < end) break
    offset += m[0].length - m[1]!.length - 2
  }
  return offset
}
export function editBrowserDisplay(raw: string, next: string, cursor: number) {
  const prev = browserDisplay(raw)
  if (prev === next) return raw
  let left = 0, right = 0
  while (left < cursor && left < prev.length && prev[left] === next[left]) left++
  while (right < prev.length - left && right < next.length - left && prev[prev.length - right - 1] === next[next.length - right - 1]) right++
  let shift = 0, output = '', pos = 0
  for (const m of raw.matchAll(token)) {
    const start = m.index - shift, end = start + m[1]!.length + 2
    shift += m[0].length - (end - start)
    if (end > left && start < prev.length - right) continue
    const at = end <= left ? start : start + next.length - prev.length
    output += next.slice(pos, at) + m[0]; pos = at + end - start
  }
  return output + next.slice(pos)
}
/** 浏览器管理原生撤销分组；这里只保存当前草稿的原文差量，包括不可见的页面身份。 */
export class BrowserMentionHistory {
  private changes: { start: number; removed: string; inserted: string }[] = []
  private index = 0

  reset() { this.changes.length = 0; this.index = 0 }

  record(before: string, after: string) {
    if (before === after) return
    this.changes.length = this.index // 从撤销位置输入会放弃重做分支。
    if (!this.index && !before.includes('｜') && !after.includes('｜')) return
    let start = 0, tail = 0
    const length = Math.min(before.length, after.length)
    while (start < length && before[start] === after[start]) start++
    while (tail < length - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
    this.changes.push({ start, removed: before.slice(start, before.length - tail), inserted: after.slice(start, after.length - tail) })
    this.index++
  }

  input(before: string, visible: string, caret: number, kind?: string) {
    if (kind === 'historyUndo' || kind === 'historyRedo') {
      const undo = kind === 'historyUndo'
      let raw = before, index = this.index
      // 一次原生撤销可能包含多个 input 事件。只沿当前分支回放，不从标签名称查找目标。
      while (undo ? index > 0 : index < this.changes.length) {
        const change = this.changes[undo ? index - 1 : index]!
        const from = undo ? change.inserted : change.removed, to = undo ? change.removed : change.inserted
        if (!raw.startsWith(from, change.start)) break
        raw = raw.slice(0, change.start) + to + raw.slice(change.start + from.length)
        index += undo ? -1 : 1
        if (browserDisplay(raw) === visible) { this.index = index; return raw }
      }
      this.reset()
      return editBrowserDisplay(before, visible, caret)
    }
    const raw = editBrowserDisplay(before, visible, caret)
    this.record(before, raw)
    return raw
  }
}
export function selectedBrowserMentions(text: string) {
  return Array.from(text.matchAll(token), m => ({ label: m[1]!, reference: m[2]! }))
}

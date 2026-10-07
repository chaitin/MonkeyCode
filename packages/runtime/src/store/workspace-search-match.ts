import { compareNames, type WorkspaceSearchEntry } from '@monkeyai/protocol'

/** 索引里的一条：path 是相对根的 POSIX 路径；lower 与 nameStart 建索引时算好，匹配时不重算 */
export interface IndexedEntry { path: string; kind: 'file' | 'directory'; lower: string; nameStart: number }

export const indexEntry = (path: string, kind: IndexedEntry['kind']): IndexedEntry => ({ path, kind, lower: path.toLowerCase(), nameStart: path.lastIndexOf('/') + 1 })

/** 查询规范化：去首尾空白，反斜杠当斜杠，去掉开头的 ./ 和 /；比较一律小写 */
export function normalizeQuery(query: string): string {
  let text = query.trim().replaceAll('\\', '/')
  while (text.startsWith('./')) text = text.slice(2)
  while (text.startsWith('/')) text = text.slice(1)
  return text.toLowerCase()
}

const isBoundary = (text: string, index: number) => index === 0 || '/._- '.includes(text[index - 1]!)

/**
 * 一条索引项对查询的得分；不匹配返回 null，分数越高越靠前。
 * 完整子串优先于子序列；文件名开头命中最好，分隔符之后其次；越深、越长的路径略扣分，目录让位给同名文件。
 */
export function scoreMatch(entry: IndexedEntry, needle: string): number | null {
  if (!needle) return 0
  const hay = entry.lower
  let score: number
  const inName = hay.indexOf(needle, entry.nameStart)
  const at = inName >= 0 ? inName : hay.indexOf(needle)
  if (at >= 0) {
    score = 100
    if (at === entry.nameStart) score += 60
    else if (at > entry.nameStart) score += 30
    if (isBoundary(hay, at)) score += 20
    if (at + needle.length === hay.length) score += 10
  } else {
    score = 0
    let position = 0, previous = -2
    for (const char of needle) {
      const found = hay.indexOf(char, position)
      if (found < 0) return null
      if (found === previous + 1) score += 8
      else if (isBoundary(hay, found)) score += 6
      else score += 1
      if (found >= entry.nameStart) score += 2
      score -= Math.min(found - position, 10) * 0.5
      previous = found
      position = found + 1
    }
  }
  score -= (entry.path.split('/').length - 1) * 1.5
  score -= Math.min(hay.length, 120) * 0.05
  if (entry.kind === 'directory') score -= 4
  return score
}

const byPath = (a: IndexedEntry, b: IndexedEntry) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
const toEntry = (entry: IndexedEntry): WorkspaceSearchEntry => ({ path: entry.path, kind: entry.kind })

/** 模糊排序：得分高在前，同分短路径在前，再按路径字典序 */
export function rankEntries(entries: Iterable<IndexedEntry>, needle: string, limit: number): WorkspaceSearchEntry[] {
  const scored: { entry: IndexedEntry; score: number }[] = []
  for (const entry of entries) {
    const score = scoreMatch(entry, needle)
    if (score !== null) scored.push({ entry, score })
  }
  scored.sort((a, b) => b.score - a.score || a.entry.path.length - b.entry.path.length || byPath(a.entry, b.entry))
  return scored.slice(0, limit).map(({ entry }) => toEntry(entry))
}

/** 某个目录的直接子项，目录在前、按名字排序；prefix 为 '' 表示顶层，否则以 / 结尾且已小写 */
export function childrenOf(entries: Iterable<IndexedEntry>, prefix: string): WorkspaceSearchEntry[] {
  const out: IndexedEntry[] = []
  for (const entry of entries) {
    if (prefix && !entry.lower.startsWith(prefix)) continue
    if (entry.path.indexOf('/', prefix.length) >= 0) continue
    out.push(entry)
  }
  out.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || compareNames(a.path, b.path))
  return out.map(toEntry)
}

/**
 * [INPUT]: 接收可见原文和字面查询，调用方负责折叠空白。
 * [OUTPUT]: 查找忽略大小写及 Unicode 等价写法的匹配，返回原文 UTF-16 起止偏移；可复核已保存的位置。
 * [POS]: 会话历史索引、消息 DOM 高亮及工具记录共用的位置契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
interface MatchRange { start: number; end: number }

const literal = (query: string) => new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')

/** NFC 与原文展开为 NFD 后长度相同。按码点累计长度，不为整段历史建立逐字符映射表。 */
function originalOffsets(text: string, normalized: string) {
  let sourceIndex = 0, sourceLength = 0
  let normalizedIndex = 0, normalizedLength = 0
  return (offset: number): number | undefined => {
    while (normalizedIndex < offset) {
      const char = String.fromCodePoint(normalized.codePointAt(normalizedIndex)!)
      normalizedIndex += char.length
      normalizedLength += char.normalize('NFD').length
    }
    while (sourceLength < normalizedLength) {
      const char = String.fromCodePoint(text.codePointAt(sourceIndex)!)
      sourceIndex += char.length
      sourceLength += char.normalize('NFD').length
    }
    return sourceLength === normalizedLength ? sourceIndex : undefined
  }
}

export function* textMatches(text: string, query: string): Generator<MatchRange> {
  if (!query) return
  const normalized = text.normalize('NFC')
  const pattern = literal(query.normalize('NFC'))
  if (normalized === text) {
    for (const match of text.matchAll(pattern)) yield { start: match.index, end: match.index + match[0].length }
    return
  }
  const ranges: MatchRange[] = []
  for (const match of text.matchAll(literal(query))) ranges.push({ start: match.index, end: match.index + match[0].length })
  const original = originalOffsets(text, normalized)
  for (const match of normalized.matchAll(pattern)) {
    const start = original(match.index)
    const end = original(match.index + match[0].length)
    if (start !== undefined && end !== undefined && text.slice(start, end).normalize('NFC') === match[0]) ranges.push({ start, end })
  }
  // 同一命中可能既满足原文匹配也满足 NFC 匹配。按原文顺序只计一次。
  ranges.sort((a, b) => a.start - b.start || b.end - a.end)
  let lastEnd = 0
  for (const range of ranges) {
    if (range.start < lastEnd) continue
    yield range
    lastEnd = range.end
  }
}

export function matchesAt(text: string, query: string, start: number, end: number): boolean {
  if (!query || start < 0 || end <= start || end > text.length) return false
  const match = textMatches(text.slice(start, end), query).next().value
  return match?.start === 0 && match.end === end - start
}

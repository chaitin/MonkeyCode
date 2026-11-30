/**
 * [INPUT]: 依赖共享 Unicode 匹配校验。 依赖引用选段、正文共享解析器、用户气泡解析器与已显示的正文节点。
 * [OUTPUT]: 已验证的工作区根目录可按当前界面语言投影。 提取保留段落的可读预览及一致的搜索文字，将规范化位置映射到逐文本节点范围及选中文字矩形；文件入口按已验证显示名索引，跨节点树匹配返回多段高亮；工具命中只映射目标记录的语义字段，翻译名称只在该卡片标题上高亮。
 * [POS]: 只解析文字，不为历史记录创建或渲染 DOM；行内格式不打断短语。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { matchesAt } from '@/shared/text-search'
import { getMarkdown, parseMarkdownToStructure, tokenizeHtml, type ParsedNode } from 'stream-markdown-parser'
import { renderToString } from 'katex'
import type { ToolSearchTarget } from '@/entities/tool-call/tool-search'
import { fileBlockCandidates, fileReferenceLabel, resolveCandidate } from '@/shared/markdown/file-reference'
import type { MarkdownFiles } from '@/shared/markdown/MarkdownFile'
import { configureParser } from '@/shared/markdown/parser'
import { parseUserMarkdown, type UserMarkdownInline } from './user-markdown'

const markdown = configureParser(getMarkdown('conversation-search'))
export const normalizeSearchText = (text: string) => text.replace(/\s+/gu, ' ').trim()


function nodeText(node: ParsedNode, fileText?: Map<ParsedNode, string>): string {
  if (fileText?.has(node)) return fileText.get(node)!
  const value = node as ParsedNode & { content?: string; text?: string; code?: string; children?: ParsedNode[]; items?: ParsedNode[]; header?: ParsedNode; rows?: ParsedNode[]; cells?: ParsedNode[]; term?: ParsedNode[]; definition?: ParsedNode[] }
  if (value.type === 'image' || value.type === 'thematic_break' || value.type === 'checkbox_input' || value.type === 'footnote_anchor') return ''
  if (value.type === 'html_inline' || value.type === 'html_block') return value.raw || value.content || ''
  if (value.type === 'text') return value.content ?? ''
  if (value.type === 'inline_code') return value.code ?? ''
  if (value.type === 'code_block') return (value.code ?? '').replace(/\n$/, '') + '\n'
  if (value.type === 'math_inline' || value.type === 'math_block') {
    // 与实际公式相同地提取可视 HTML 的文字，不把隐藏的 MathML/TeX 再算一遍。
    const html = renderToString(value.content ?? '', { output: 'html', displayMode: value.type === 'math_block', throwOnError: false, strict: 'ignore' })
    const entities: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'" }
    return tokenizeHtml(html).filter(token => token.type === 'text').map(token => token.content ?? '').join('').replace(/&(?:amp|lt|gt|quot|#x27);/g, entity => entities[entity]!)
  }
  if (value.type === 'hardbreak') return '\n'
  if (value.type === 'table') return [value.header, ...(value.rows ?? [])].filter((row): row is ParsedNode => Boolean(row)).map(node => nodeText(node, fileText)).join('\n') + '\n'
  if (value.type === 'table_row') return (value.cells ?? []).map(node => nodeText(node, fileText)).join('\t')
  if (value.type === 'definition_item') return [...(value.term ?? []), ...(value.definition ?? [])].map(node => nodeText(node, fileText)).join('\n')
  const children = value.children ?? value.items
  if (children) {
    const text = children.map(node => nodeText(node, fileText)).join('')
    return ['paragraph', 'heading', 'list_item', 'blockquote', 'list', 'definition_list', 'footnote'].includes(value.type) ? text + '\n' : text
  }
  return value.content ?? value.text ?? ''
}

const inlineText = (inline: UserMarkdownInline): string => inline.type === 'strong' ? inline.children.map(inlineText).join('') : inline.text

export function visibleMessageText(source: string, role: 'user' | 'assistant', userMarkdown = true): string {
  if (role === 'user') {
    if (!userMarkdown) return source
    return parseUserMarkdown(source).map(block => block.type === 'code' ? block.text
      : block.type === 'heading' ? block.children.map(inlineText).join('')
      : block.lines.map(line => line.map(inlineText).join('')).join('\n')).join('\n')
  }
  return parseMarkdownToStructure(source, markdown, { final: true }).map(node => nodeText(node)).join('\n').replace(/\n$/, '')
}

export function visibleSearchText(source: string, role: 'user' | 'assistant', userMarkdown = true): string {
  return normalizeSearchText(visibleMessageText(source, role, userMarkdown))
}

export type SearchFileText = string | ((workspace: string) => string)

/** 只验证纯路径代码块。整块成功才使用入口显示名，根目录按当前语言取词。 */
export function resolveSearchFileText(source: string, files: Pick<MarkdownFiles, 'resolve' | 'paths'>, final = true): Promise<SearchFileText> | undefined {
  if (!/`{3}|~{3}|^(?: {4}|\t)/m.test(source)) return
  const nodes = parseMarkdownToStructure(source, markdown, { final })
  const replacements = new Map<ParsedNode, string>()
  const rootLabels = new Map<ParsedNode, (workspace: string) => string>()
  const pending: Promise<void>[] = []
  const visit = (node: ParsedNode) => {
    const value = node as ParsedNode & { code?: string; language?: string; loading?: boolean; diff?: boolean }
    if (value.type === 'code_block' && !value.loading && !value.diff) {
      const rows = fileBlockCandidates((value.code ?? '').replace(/\n$/, ''), value.language, files.paths)
      const candidates = rows?.flatMap(row => row.candidate ? [row.candidate] : [])
      if (candidates?.length) pending.push(Promise.all(candidates.map(candidate => resolveCandidate(files, candidate))).then(values => {
        if (!values.every(value => value.status === 'resolved')) return
        const label = (workspace: string) => values.map((value, index) => fileReferenceLabel(candidates[index]!, value.path, workspace)).join('\n') + '\n'
        if (values.some(value => value.path === '.')) rootLabels.set(node, label)
        else replacements.set(node, label(''))
      }, () => {}))
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) for (const item of child) if (item && typeof item === 'object' && 'type' in item) visit(item as ParsedNode)
      if (child && typeof child === 'object' && !Array.isArray(child) && 'type' in child) visit(child as ParsedNode)
    }
  }
  nodes.forEach(visit)
  if (!pending.length) return
  return Promise.all(pending).then(() => {
    const render = (workspace: string) => {
      for (const [node, label] of rootLabels) replacements.set(node, label(workspace))
      return normalizeSearchText(nodes.map(node => nodeText(node, replacements)).join('\n'))
    }
    return rootLabels.size ? render : render('')
  })
}

/** 代码面板在开放的 Shadow DOM 中；同时观察正文和这些独立的节点树。 */
export function watchSearchText(row: HTMLElement, changed: () => void): () => void {
  const roots = new Set<Node>()
  const watch = (root: HTMLElement | ShadowRoot) => {
    if (!roots.has(root)) {
      roots.add(root)
      observer.observe(root, { childList: true, characterData: true, subtree: true })
    }
    for (const element of root.querySelectorAll('*')) if (element.shadowRoot) watch(element.shadowRoot)
  }
  const observer = new MutationObserver(() => { watch(row); changed() })
  watch(row)
  return () => observer.disconnect()
}

/** 只接受同一消息正文内的选段；忽略按钮、附件、思考和工具详情。 */
export function selectedSearchText(row: HTMLElement, selection: Selection): { text: string; start: number; end: number } | null {
  if (selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  const bodyOf = (node: Node) => {
    while (node) {
      if (node instanceof Element && node.matches('.conversation-search-text, .user-message-content')) return node
      const parent = node.parentNode ?? (node.getRootNode() instanceof ShadowRoot ? (node.getRootNode() as ShadowRoot).host : null)
      if (!parent) break
      node = parent
    }
    return null
  }
  const fromBody = bodyOf(range.startContainer), toBody = bodyOf(range.endContainer)
  if (!fromBody || !toBody || !row.contains(fromBody) || !row.contains(toBody)) return null
  const { text, spans } = renderedSearchText(row)
  let start: number | undefined, end: number | undefined
  for (const span of spans) {
    if (span.node.getRootNode() !== range.startContainer.getRootNode()) continue
    let from = span.offset, to = span.offset + span.end - span.start
    if (range.comparePoint(span.node, to) < 0 || range.comparePoint(span.node, from) > 0) continue
    if (span.node === range.startContainer) from = Math.max(from, range.startOffset)
    if (span.node === range.endContainer) to = Math.min(to, range.endOffset)
    if (from >= to) continue
    start ??= span.start + from - span.offset
    end = span.start + to - span.offset
  }
  if (start === undefined || end === undefined) return null
  const raw = text.slice(start, end), selected = raw.trim()
  start += raw.length - raw.trimStart().length
  return selected ? { text: selected, start, end: start + selected.length } : null
}

/** 逐文本节点测量，避免跨段范围把 li、p 的整行空白算进选区。 */
export function selectedSearchRanges(row: HTMLElement, location: { start: number; end: number }): Range[] {
  const { spans } = renderedSearchText(row)
  const ranges: Range[] = []
  let node: Text | undefined
  for (const span of spans) {
    const from = Math.max(location.start, span.start), to = Math.min(location.end, span.end)
    if (from >= to) continue
    if (span.node !== node) {
      node = span.node
      const range = row.ownerDocument.createRange()
      range.setStart(node, span.offset + from - span.start)
      ranges.push(range)
    }
    ranges.at(-1)!.setEnd(span.node, span.offset + to - span.start)
  }
  return ranges
}

export function selectedSearchRects(row: HTMLElement, location: { start: number; end: number }): DOMRect[] {
  return selectedSearchRanges(row, location).flatMap(range => Array.from(range.getClientRects?.() ?? []))
    .filter(rect => rect.width > 0 && rect.height > 0)
}

interface TextSpan { start: number; end: number; node: Text; offset: number }
export interface SearchLocation { query: string; start: number; end: number; tool?: ToolSearchTarget }

/** 引用与搜索共用显示节点及规范化偏移，不使用原始 Markdown 的字符位置。 */
function renderedSearchText(row: HTMLElement, label?: HTMLElement) {
  const spans: TextSpan[] = []
  let text = ''
  const space = () => { if (text && !text.endsWith(' ')) text += ' ' }
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      const content = node.textContent ?? ''
      for (const match of content.matchAll(/\s+|[^\s]+/gu)) {
        const start = text.length
        if (/^\s/u.test(match[0])) space()
        else text += match[0]
        if (text.length > start) spans.push({ start, end: text.length, node: node as Text, offset: match.index })
      }
      return
    }
    if (!(node instanceof Element)) return
    if (node.matches('button:not(.markdown-file-reference):not([data-mention]), svg, style, script, [hidden], .sr-only, .code-block-header, .katex-mathml, [data-gutter], [data-line-number-content], [data-search-ignore]')) return
    const block = node.matches('p, pre, li, h1, h2, h3, h4, h5, h6, blockquote, tr, td, th, [role="heading"], .user-message-content > div, [data-line], [data-slot="code-block-line"], .markdown-file-row')
    if (block || node.tagName === 'BR') space()
    for (const child of (node.shadowRoot ?? node).childNodes) visit(child)
    if (block) space()
  }
  for (const body of label ? [label] : row.querySelectorAll('.conversation-search-text, .user-message-content')) {
    space()
    for (const child of body.childNodes) visit(child)
  }
  return { text, spans }
}

/** 与文字提取一致地折叠空白；保留每一段文字对应的节点和偏移，不按命中次数猜位置。 */
export function searchRanges(row: HTMLElement, location: SearchLocation): Range[] {
  if (location.tool && location.tool.partKey !== 'label') {
    const element = [...row.querySelectorAll<HTMLElement>('[data-search-tool-call]')].find(element => element.dataset.searchToolCall === location.tool!.toolCallId)
    const node = element?.firstChild
    const start = Number(element?.dataset.searchStart), end = Number(element?.dataset.searchEnd)
    if (!node || node.nodeType !== 3 || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > (node.textContent?.length ?? 0)) return []
    const range = row.ownerDocument.createRange()
    range.setStart(node, start); range.setEnd(node, end)
    return [range]
  }
  const label = location.tool ? [...row.querySelectorAll<HTMLElement>('[data-search-tool-label]')].find(element => element.dataset.searchToolLabel === location.tool!.toolCallId) : undefined
  if (location.tool && !label) return []
  const { text, spans } = renderedSearchText(row, label)
  const query = normalizeSearchText(location.query)
  if (!matchesAt(text, query, location.start, location.end)) return []
  const ranges: Range[] = []
  let previousBoundary: Node | undefined
  for (const span of spans) {
    const from = Math.max(location.start, span.start), to = Math.min(location.end, span.end)
    if (from >= to) continue
    // 代码与正文可在同一 DOM 树内。跨过工具栏时另起选区，避免把复制按钮也标黄。
    const boundary = span.node.parentElement?.closest('pre') ?? span.node.getRootNode()
    if (boundary !== previousBoundary) {
      previousBoundary = boundary
      const range = row.ownerDocument.createRange()
      range.setStart(span.node, span.offset + from - span.start)
      ranges.push(range)
    }
    ranges.at(-1)!.setEnd(span.node, span.offset + to - span.start)
  }
  return ranges
}

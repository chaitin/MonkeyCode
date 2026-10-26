/**
 * [INPUT]: 依赖 markstream 表格节点、剪贴板与共享按钮。
 * [OUTPUT]: 导出 MarkdownTable 与 tableClipboard，提供表格及 HTML/Markdown 复制。
 * [POS]: Markdown 的表格适配器；复制解析结果，避免混入交互控件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ComponentProps } from 'react'
import { TableNode } from 'markstream-react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, Copy01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'

// 表格单独复制：一次写入两份，富文本粘进表格软件和文档是真表格，纯文本粘进聊天框、编辑器和终端是 Markdown。
// 内容从解析结果生成而不是复制页面 DOM：DOM 里有列宽拖拽手柄、公式加载占位，这些不该进剪贴板。

/** 单元格里的行内节点，只取复制要用的字段 */
interface InlineNode {
  type: string
  raw?: string
  content?: string
  code?: string
  alt?: string
  href?: string
  children?: InlineNode[]
}
interface TableCell {
  raw?: string
  align?: 'left' | 'right' | 'center'
  children?: InlineNode[]
}
interface TableData {
  header?: { cells?: TableCell[] }
  rows?: { cells?: TableCell[] }[]
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** 行内格式照搬成标签，粘进文档后粗体、删除线这些还在 */
const INLINE_TAGS: Record<string, string> = { strong: 'strong', emphasis: 'em', strikethrough: 's', highlight: 'mark', insert: 'ins', subscript: 'sub', superscript: 'sup' }
/** 链接只带网页和邮件地址，别的协议按文字放 */
const SAFE_HREF = /^(https?:|mailto:)/i

/** 叶子节点的文字：原始 HTML 和公式保留原文，图片用替代文字，其余按原文 */
function leafText(node: InlineNode): string {
  if (node.type === 'html_inline' || node.type === 'math_inline') return node.raw ?? node.content ?? ''
  if (node.type === 'image') return node.alt ?? ''
  return node.content ?? node.raw ?? ''
}

function inlineHtml(nodes: InlineNode[] = []): string {
  return nodes.map((node) => {
    if (node.type === 'hardbreak') return '<br>'
    if (node.type === 'inline_code') return `<code>${escapeHtml(node.code ?? '')}</code>`
    // 原始 HTML 在屏幕上按原文显示（Markdown.tsx 的 RawHtmlInline），复制也按原文，不展开它解析出的子节点
    const inner = node.type !== 'html_inline' && node.children?.length ? inlineHtml(node.children) : escapeHtml(leafText(node))
    const tag = INLINE_TAGS[node.type]
    if (tag) return `<${tag}>${inner}</${tag}>`
    if (node.type === 'link' && SAFE_HREF.test(node.href ?? '')) return `<a href="${escapeHtml(node.href!)}">${inner}</a>`
    return inner
  }).join('')
}

/** 左对齐是默认，分隔行只标右对齐和居中 */
const SEPARATOR = { left: '---', right: '--:', center: ':-:' } as const

export function tableClipboard(table: TableData): { html: string; text: string } {
  const header = table.header?.cells ?? []
  const rows = (table.rows ?? []).map((row) => row.cells ?? [])
  const htmlCell = (tag: 'th' | 'td', cell: TableCell) => `<${tag}${cell.align && cell.align !== 'left' ? ` style="text-align:${cell.align}"` : ''}>${inlineHtml(cell.children)}</${tag}>`
  // 带上边框，粘进 Word、邮件这类不自带网格的地方也是一张有格子的表
  const html = `<table border="1" style="border-collapse:collapse"><thead><tr>${header.map((cell) => htmlCell('th', cell)).join('')}</tr></thead><tbody>${rows.map((cells) => `<tr>${cells.map((cell) => htmlCell('td', cell)).join('')}</tr>`).join('')}</tbody></table>`
  // 单元格原文里的竖线解析时已经去掉了转义，写回 Markdown 要重新转义，否则会把一格拆成两格
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  const source = (cell: TableCell) => (cell.raw ?? '').replace(/\|/g, '\\|')
  const text = [line(header.map(source)), line(header.map((cell) => SEPARATOR[cell.align ?? 'left'])), ...rows.map((cells) => line(cells.map(source)))].join('\n')
  return { html, text }
}

export function MarkdownTable(props: ComponentProps<typeof TableNode>) {
  const { t } = useTranslation()
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2000)
    return () => clearTimeout(timer)
  }, [state])
  const copy = () => {
    const { html, text } = tableClipboard(props.node)
    // 每次复制都重新计时，连点时“已复制”不会被上一次的计时提前收回
    setState('idle')
    const attempt = (write: () => Promise<void>) => {
      try {
        return write()
      } catch (error) {
        return Promise.reject(error)
      }
    }
    const plain = () => attempt(() => navigator.clipboard.writeText(text))
    // 两份一起写；不支持多格式、或认得 ClipboardItem 却不收 HTML 的环境退回只写 Markdown。
    // 写入要在点击里同步发起，Safari 才认这是用户操作
    const written = typeof ClipboardItem === 'function'
      ? attempt(() => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })])).catch(plain)
      : plain()
    written.then(() => setState('copied'), () => setState('failed'))
  }
  const label = t(state === 'copied' ? 'table.copied' : state === 'failed' ? 'table.copyFailed' : 'table.copy')
  return (
    <div className="markdown-table">
      <TableNode {...props} />
      {/* 流式输出中还在往下长的表格由样式藏起复制，见 styles.css */}
      <Button type="button" variant="ghost" size="icon-xs" className="markdown-table-copy" data-state={state} aria-label={label} title={label} onClick={copy}>
        <HugeiconsIcon icon={state === 'copied' ? Tick02Icon : state === 'failed' ? Alert02Icon : Copy01Icon} size={14} className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
        <span className="sr-only" role="status">{state === 'idle' ? '' : label}</span>
      </Button>
    </div>
  )
}

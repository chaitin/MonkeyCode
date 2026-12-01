/**
 * [INPUT]: 封面接收原件扩展名。目录依赖知识库格式策略识别摘要，使用 Hugeicons 字形。
 * [OUTPUT]: 提供 KnowledgeFileMark 封面纸张与 KnowledgeNodeIcon 目录图标。
 * [POS]: 导入与原件阅读共用封面标记，目录树和文件夹列表共用同一套格式图标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Csv01Icon, Doc01Icon, File01Icon, FileImageIcon, FileSpreadsheetIcon, FileTextIcon, Folder01Icon,
  Image01Icon, Image02Icon, Pdf01Icon, Presentation01Icon, SourceCodeSquareIcon, VectorSquareIcon, Xls01Icon,
} from '@hugeicons/core-free-icons'
import type { KnowledgeDocumentSummary } from '@monkeyai/protocol'
import { knowledgeDocumentFormat } from '@/features/settings/knowledge-document-format'

// Markdown 的 M 与向下箭头，在窄目录中仍能辨认。
const markdownIcon: typeof File01Icon = [
  ['rect', { x: 2, y: 5, width: 20, height: 14, rx: 2, stroke: 'currentColor', key: 'frame' }],
  ['path', { d: 'M5 15V9l3 3 3-3v6m5-6v6m-2.5-2.5L16 15l2.5-2.5', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', key: 'mark' }],
]
const formatIcons = new Map(Object.entries({
  folder: Folder01Icon, txt: FileTextIcon, md: markdownIcon, html: SourceCodeSquareIcon, svg: VectorSquareIcon,
  csv: Csv01Icon, docx: Doc01Icon, xls: Xls01Icon, xlsx: FileSpreadsheetIcon, pptx: Presentation01Icon,
  pdf: Pdf01Icon, jpg: Image01Icon, png: FileImageIcon, webp: Image02Icon,
}))

export function KnowledgeNodeIcon({ node, size }: { node: KnowledgeDocumentSummary; size: number }) {
  const format = node.node_type === 'folder' ? 'folder' : knowledgeDocumentFormat(node)
  const icon = formatIcons.get(format ?? '') ?? File01Icon
  return <HugeiconsIcon icon={icon} size={size} strokeWidth={1.6} className="knowledge-node-icon"
    data-format={format} aria-hidden="true" />
}

export function KnowledgeFileMark({ format }: { format?: string }) {
  return <span className="knowledge-file-mark" data-format={format?.toLowerCase()} aria-hidden="true">
    <i /><b>{format ? (format.toLowerCase() === 'markdown' ? 'MD' : format.toUpperCase().slice(0, 5)) : '↑'}</b>
  </span>
}

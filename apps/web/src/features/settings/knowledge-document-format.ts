/**
 * [INPUT]: 读取服务端文件类型、文件名、来源与 MIME，复用协议支持的扩展名和位图 MIME。
 * [OUTPUT]: 为目录图标、阅读和编辑识别格式，共用 HTML、SVG 与 Markdown 自动预览上限，按原件格式还原下载文件名。
 * [POS]: 知识库格式策略。旧响应按扩展名和 MIME 识别，手写资料默认 Markdown。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { KNOWLEDGE_IMPORT_ACCEPT, knowledgeImageMime, type KnowledgeDocumentSummary } from '@monkeyai/protocol'

/** 超过此 UTF-16 长度的 Markdown、HTML 和 SVG 由用户选择何时预览。 */
export const AUTO_KNOWLEDGE_PREVIEW_LENGTH = 128 * 1024

type FormatMetadata = Pick<KnowledgeDocumentSummary, 'file_name' | 'source_type' | 'mime_type' | 'file_type'> & { title?: string }
const extensions = new Set(KNOWLEDGE_IMPORT_ACCEPT.split(',').map(ext => ext.slice(1)))
const mimeFormats = new Map(Object.entries({
  'text/plain': 'txt', 'text/markdown': 'md', 'text/html': 'html', 'text/csv': 'csv',
  'image/svg+xml': 'svg', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
}))

function canonicalFormat(ext: string) {
  switch (ext) {
    case 'markdown': return 'md'
    case 'jpeg': return 'jpg'
    case 'htm': return 'html'
    default: return ext
  }
}

function fileNameFormat(name?: string | null) {
  const ext = name?.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()
  return ext && canonicalFormat(ext)
}

export function knowledgeDocumentFormat(doc: FormatMetadata): string | undefined {
  if (doc.file_type) return canonicalFormat(doc.file_type.toLowerCase())
  const format = fileNameFormat(doc.file_name || (doc.source_type === 'file' ? doc.title : undefined))
  if (format && extensions.has(format)) return format
  if (doc.source_type === 'text') return 'md'
  if (doc.source_type === 'url') return undefined
  return mimeFormats.get(doc.mime_type?.split(';')[0].trim().toLowerCase() ?? '')
}

export function isPlainKnowledgeDocument(doc: FormatMetadata): boolean {
  return ['txt', 'html', 'svg', 'csv'].includes(knowledgeDocumentFormat(doc) ?? '')
}

export function isBinaryKnowledgeDocument(doc: KnowledgeDocumentSummary): boolean {
  return ['docx', 'xls', 'xlsx', 'pptx', 'pdf'].includes(doc.file_type ?? '') || Boolean(knowledgeImageMime(doc.file_type))
}

export function canEditKnowledgeDocument(doc: KnowledgeDocumentSummary): boolean {
  return doc.content_editable ?? (doc.file_type === undefined || ['md', 'txt', 'svg', 'html', 'csv'].includes(doc.file_type ?? ''))
}

/** 二进制资料的 file_name 可指向转换后的 Markdown，下载使用原件后缀。 */
export function knowledgeOriginalName(doc: KnowledgeDocumentSummary): string {
  const format = doc.file_type
  if (!format) return doc.file_name || doc.title
  const matches = (name: string) => fileNameFormat(name) === canonicalFormat(format.toLowerCase())
  if (doc.file_name && matches(doc.file_name)) return doc.file_name
  if (isBinaryKnowledgeDocument(doc) && doc.file_name?.toLowerCase().endsWith('.md')) {
    const stem = doc.file_name.slice(0, -3)
    // 标题仍是原名时，保留 JPEG 等后缀的拼写。
    if (matches(doc.title) && doc.title.slice(0, doc.title.lastIndexOf('.')) === stem) return doc.title
    return stem + '.' + format
  }
  return matches(doc.title) ? doc.title : doc.title + '.' + format
}

/**
 * [INPUT]: 依赖文档的来源、文件名与 MIME 元数据。
 * [OUTPUT]: 提供知识库阅读与编辑共用的纯文本判断。
 * [POS]: 知识库格式策略；扩展名优先于历史 MIME，手写资料默认 Markdown。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { KnowledgeDocumentSummary } from '@monkeyai/protocol'

export function isPlainKnowledgeDocument(doc: Pick<KnowledgeDocumentSummary, 'file_name' | 'source_type' | 'mime_type'>): boolean {
  if (/\.(md|markdown)$/i.test(doc.file_name ?? '')) return false
  if (/\.txt$/i.test(doc.file_name ?? '')) return true
  return doc.source_type === 'file' && doc.mime_type?.split(';')[0].trim() === 'text/plain'
}

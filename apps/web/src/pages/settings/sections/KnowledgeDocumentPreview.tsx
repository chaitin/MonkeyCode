/**
 * [INPUT]: 依赖选中文档摘要、账号正文读取、共享 Markdown 与文档来源与文件名。
 * [OUTPUT]: 提供文档阅读（文本资料默认 Markdown，TXT 保留原文）、学习状态、失败反馈及重试；正文仅在选择后读取。
 * [POS]: 知识库详情右栏；切文档隔离迟到结果，正文不继承本机文件访问能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import type { KnowledgeDocumentSummary } from '@monkeyai/protocol'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { Markdown } from '@/shared/markdown/Markdown'
import { KnowledgeError, KnowledgeLoading } from './KnowledgeBaseListControls'

export function KnowledgeDocumentStatus({ doc }: { doc: KnowledgeDocumentSummary }) {
  const { t } = useTranslation()
  return <span className="knowledge-status" data-status={doc.status}>{t('settings.knowledgeBases.' + doc.status, { defaultValue: doc.status })}</span>
}

export function KnowledgeDocumentPreview({ client, kbId, doc }: {
  client: KnowledgeClient; kbId: string; doc: KnowledgeDocumentSummary
}) {
  const { t } = useTranslation()
  const load = useCallback(() => client.document(kbId, doc.id), [client, kbId, doc.id, doc.revision])
  const state = useKnowledgeQuery(load)
  return <article className="knowledge-reader">
    <header className="knowledge-reader-header">
      <div className="knowledge-reader-meta"><KnowledgeDocumentStatus doc={doc} /><span>{doc.file_name || t('settings.knowledgeBases.textDocument')}</span></div>
      <h2>{doc.title}</h2>

    </header>
    {doc.error_message && <p className="knowledge-document-error" role="status">{doc.error_message}</p>}
    {state.loading && !state.data && <KnowledgeLoading documents />}
    {Boolean(state.error) && <KnowledgeError error={state.error} onRetry={state.refresh} />}
    {state.data && <div className="knowledge-reader-content">{isPlainKnowledgeDocument(state.data)
      ? <div className="whitespace-pre-wrap break-words select-text">{state.data.content}</div>
      : <Markdown text={state.data.content} />}</div>}
  </article>
}

// 文件扩展名优先于服务端历史 MIME；手写文本资料使用 Markdown。
export function isPlainKnowledgeDocument(doc: KnowledgeDocumentSummary): boolean {
  if (/\.(md|markdown)$/i.test(doc.file_name ?? '')) return false
  if (/\.txt$/i.test(doc.file_name ?? '')) return true
  return doc.source_type === 'file' && doc.mime_type?.split(';')[0].trim() === 'text/plain'
}

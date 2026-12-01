/**
 * [INPUT]: 依赖目录轮询的学习状态、按权限提供的重新学习按钮、账号正文与图片读取、共享浮层与 Markdown、KnowledgePlainText、知识库格式策略及可选的路径栏操作位置。
 * [OUTPUT]: 按格式选择阅读器。HTML 与 SVG 共用预览和源码入口，大文件先显示封面。长 Markdown 先展示源码，二进制原件按需展开。
 * [POS]: 知识库详情右栏。学习失败原因从状态展开，读取失败在正文区重试。切文档隔离迟到结果，正文不继承本机文件访问能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { KnowledgeDocumentSummary } from '@monkeyai/protocol'
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from '@monkeyai/ui/components/popover'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { AUTO_KNOWLEDGE_PREVIEW_LENGTH, isBinaryKnowledgeDocument, isPlainKnowledgeDocument, knowledgeDocumentFormat } from '@/features/settings/knowledge-document-format'
import { useKnowledgeImages } from '@/features/settings/KnowledgeDocumentImage'
import { Markdown, type MarkdownImages } from '@/shared/markdown/Markdown'
import { KnowledgeError, KnowledgeLoading } from './KnowledgeBaseListControls'
import { KnowledgeOriginal } from './KnowledgeOriginal'
import { KnowledgePlainText } from './KnowledgePlainText'
import { KnowledgeReadingFocus } from './KnowledgeFocusButton'
import { KnowledgeMarkupReader } from './KnowledgeMarkupReader'

function KnowledgeMarkdown({ text, images }: { text: string; images: MarkdownImages }) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState(false)
  if (text.length <= AUTO_KNOWLEDGE_PREVIEW_LENGTH) return <Markdown text={text} images={images} />
  return <>
    <div className="knowledge-reader-modes" role="group" aria-label={t('settings.knowledgeBases.editor.formatting')}>
      <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>{t('settings.knowledgeBases.editor.source')}</button>
      <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>{t('settings.knowledgeBases.editor.preview')}</button>
    </div>
    {preview ? <Markdown text={text} images={images} /> : <KnowledgePlainText text={text} />}
  </>
}

export function KnowledgeDocumentStatus({ doc, showReason = false }: { doc: KnowledgeDocumentSummary; showReason?: boolean }) {
  const { t } = useTranslation()
  const label = t('settings.knowledgeBases.' + doc.status, { defaultValue: doc.status })
  if (showReason && doc.status === 'failed' && doc.error_message?.trim()) {
    return <Popover>
      <PopoverTrigger className="knowledge-status" data-status={doc.status}>{label}</PopoverTrigger>
      <PopoverContent align="start" className="max-w-[calc(100vw-2rem)]">
        <PopoverTitle>{label}</PopoverTitle>
        <PopoverDescription dir="auto" className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{doc.error_message}</PopoverDescription>
      </PopoverContent>
    </Popover>
  }
  return <span className="knowledge-status" data-status={doc.status}>{label}</span>
}

export function KnowledgeDocumentPreview({ client, kbId, doc, toolbar, restudyAction }: {
  client: KnowledgeClient; kbId: string; doc: KnowledgeDocumentSummary; toolbar?: HTMLElement | null; restudyAction?: ReactNode
}) {
  const { t } = useTranslation()
  const load = useCallback(() => client.document(kbId, doc.id), [client, kbId, doc.id, doc.revision])
  const state = useKnowledgeQuery(load)
  const images = useKnowledgeImages(client, kbId)
  const current = state.data ?? doc
  const format = knowledgeDocumentFormat(current)
  const markup = format === 'html' || format === 'svg'
  const binary = isBinaryKnowledgeDocument(current)
  const status = <><KnowledgeDocumentStatus doc={doc} showReason />{restudyAction}</>
  return <article className="knowledge-reader" data-original={binary || undefined} data-markup={markup || undefined}>
    {toolbar && state.data && !binary && !markup && createPortal(<KnowledgeReadingFocus />, toolbar)}
    {!binary && !markup && <header className="knowledge-reader-header">
      <div className="knowledge-reader-meta">{status}<span>{doc.file_name || t('settings.knowledgeBases.textDocument')}</span></div>
      <h2>{doc.title}</h2>
    </header>}
    {state.loading && !state.data && <KnowledgeLoading documents />}
    {Boolean(state.error) && <KnowledgeError error={state.error} onRetry={state.refresh} />}
    {state.data && markup && <KnowledgeMarkupReader key={JSON.stringify([state.data.id, state.data.revision])}
      doc={state.data} format={format} client={client} toolbar={toolbar} status={status} />}
    {state.data && !markup && (state.data.has_original || isBinaryKnowledgeDocument(state.data)) &&
      <KnowledgeOriginal key={JSON.stringify([state.data.id, state.data.revision, state.data.url])} client={client} doc={state.data} toolbar={toolbar} status={binary ? status : undefined} />}
    {state.data && !markup && (!binary || state.data.content) && <div className="knowledge-reader-content">{isPlainKnowledgeDocument(state.data)
      ? <KnowledgePlainText text={state.data.content} />
      : <KnowledgeMarkdown key={JSON.stringify([state.data.id, state.data.revision])} text={state.data.content} images={images} />}</div>}
  </article>
}

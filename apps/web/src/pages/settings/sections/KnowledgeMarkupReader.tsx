/**
 * [INPUT]: 依赖账号正文、原件封面、HTML 沙箱和浏览器图片解码器。
 * [OUTPUT]: HTML 默认静态，显式授权才运行脚本。SVG 以图片展示。两者共用封面和源码切换。
 * [POS]: 知识库 HTML 与 SVG 阅读边界。预览读取已保存的正文，编辑及下载分别使用原有入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { KnowledgeDocument } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { HugeiconsIcon } from '@hugeicons/react'
import { CodeIcon, PlayIcon, StopIcon, ViewIcon } from '@hugeicons/core-free-icons'
import { AUTO_KNOWLEDGE_PREVIEW_LENGTH } from '@/features/settings/knowledge-document-format'
import { NativeHtmlPreview } from '@/features/workspace/HtmlPreview'
import { host } from '@/services/host'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { knowledgeHtmlDocument } from '@/shared/file-preview'
import { KnowledgeOriginal } from './KnowledgeOriginal'
import { KnowledgePlainText } from './KnowledgePlainText'

/** SVG 只交给 img 解码，data URL 不携带应用来源。 */
function KnowledgeSvgImage({ content, title }: { content: string; title: string }) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const reader = new window.FileReader()
    setFailed(false)
    setUrl(undefined)
    reader.onload = () => setUrl(reader.result as string)
    reader.onerror = () => setFailed(true)
    reader.readAsDataURL(new window.Blob([content], { type: 'image/svg+xml' }))
    return () => { reader.onload = null; reader.onerror = null; reader.abort() }
  }, [content])
  return <div className="knowledge-svg-image">
    {failed ? <p role="alert">{t('image.unavailable')}</p> : url && <img src={url} alt={title} draggable={false} onError={() => setFailed(true)} />}
  </div>
}

export function KnowledgeMarkupReader({ doc, format, client, toolbar, status }: {
  doc: KnowledgeDocument; format: 'html' | 'svg'; client: KnowledgeClient; toolbar?: HTMLElement | null; status: ReactNode
}) {
  const { t } = useTranslation()
  const coverFirst = doc.content.length > AUTO_KNOWLEDGE_PREVIEW_LENGTH
  const [view, setView] = useState<'preview' | 'source' | 'pending' | { content: string; client: KnowledgeClient }>(() =>
    coverFirst ? 'pending' : 'preview')
  const viewButton = useRef<HTMLButtonElement>(null)
  const focusAfterCover = useRef(false)
  const createKnowledge = host.kind === 'electron' && host.htmlPreview?.createKnowledge
  const interactive = typeof view === 'object' && view.client === client && view.content === doc.content
  const mode = typeof view === 'string' ? view : interactive ? 'interactive' : 'preview'
  const pending = mode === 'pending'
  const htmlPage = format === 'html' && (mode === 'preview' || interactive)
  useLayoutEffect(() => {
    if (!pending && focusAfterCover.current) viewButton.current?.focus({ preventScroll: true })
    focusAfterCover.current = false
  }, [pending])
  function chooseView(next: 'source' | 'preview', button: HTMLButtonElement) {
    focusAfterCover.current = pending && button.matches(':focus-visible')
    setView(next)
  }
  // ---- 静态阅读始终走无脚本沙箱，兼容尚未识别 runScripts 参数的旧宿主 ----
  const create = useMemo(() => interactive && createKnowledge ? () => createKnowledge(client.scope, doc.content, true) : undefined,
    [interactive, createKnowledge, client, doc.content])
  const srcDoc = useMemo(() => htmlPage && !create ? knowledgeHtmlDocument(doc.content, doc.title, interactive) : undefined,
    [htmlPage, create, doc.content, doc.title, interactive])
  const scriptLabel = t(interactive ? 'settings.knowledgeBases.stopScripts' : 'settings.knowledgeBases.runScripts')
  const scriptButton = useMemo(() => htmlPage && (host.kind !== 'electron' || Boolean(createKnowledge))
    && /<script[\s/>]|\son[\w-]+\s*=|javascript:/i.test(doc.content), [htmlPage, createKnowledge, doc.content])
  const previewLabel = t('settings.knowledgeBases.editor.preview')
  const label = mode === 'source' ? previewLabel : t('settings.knowledgeBases.editor.source')
  const controls = <>
    {scriptButton && <Button type="button" size="sm" variant="ghost" data-html-view="" aria-label={scriptLabel}
      title={interactive ? scriptLabel : t('settings.knowledgeBases.trustedScripts')} onClick={() => setView(interactive ? 'preview' : { content: doc.content, client })}>
      <HugeiconsIcon icon={interactive ? StopIcon : PlayIcon} size={16} aria-hidden="true" /><span>{scriptLabel}</span>
    </Button>}
    <Button ref={viewButton} type="button" size="sm" variant="ghost" data-html-view="" title={label} aria-label={label}
      onClick={event => chooseView(mode === 'source' ? 'preview' : 'source', event.currentTarget)}>
      <HugeiconsIcon icon={mode === 'source' ? ViewIcon : CodeIcon} size={16} aria-hidden="true" /><span>{label}</span>
    </Button>
  </>
  return <>
    <KnowledgeOriginal client={client} doc={doc} toolbar={toolbar} status={status} readingControls={controls}
      readingPreview={coverFirst ? { expanded: !pending, toggle: () => setView(pending ? 'preview' : 'pending') } : undefined} />
    {mode === 'source' && <div className="knowledge-markup-source"><KnowledgePlainText text={doc.content} /></div>}
    {format === 'svg' && mode === 'preview' && <KnowledgeSvgImage content={doc.content} title={doc.title} />}
    {htmlPage && <div className="knowledge-html-page">
      {create ? <NativeHtmlPreview create={create} /> :
        <iframe key={mode} title={doc.title} sandbox={interactive ? 'allow-scripts' : ''} allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'" referrerPolicy="no-referrer" srcDoc={srcDoc} />}
    </div>}
  </>
}

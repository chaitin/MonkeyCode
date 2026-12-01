/**
 * [INPUT]: 依赖宿主 htmlPreview、HTML 媒体转换与共享文档约束。
 * [OUTPUT]: 提供工作区 HtmlPreview 与原生视图 NativeHtmlPreview。创建方决定文档来源，视图负责回收地址。
 * [POS]: workspace HTML 资源生命周期；原生展示交给 HtmlPreviewViewport。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { host } from '@/services/host'
import { presentPrototypeMedia } from '@/entities/design-canvas/html-artifact'
import { htmlPreviewDocument } from '@/shared/file-preview'
import { HtmlPreviewViewport } from './HtmlPreviewViewport'

interface Props {
  scope: WorkspaceScope
  path: string
  content: string
  pageTurns?: boolean
}

export function HtmlPreview({ scope, path, content, pageTurns = false }: Props) {
  const previewContent = useMemo(() => presentPrototypeMedia(content), [content])
  const create = useCallback(async () => host.htmlPreview.create(scope, path, previewContent), [scope.accountId, scope.sessionId, path, previewContent])
  if (host.kind === 'electron') return <NativeHtmlPreview create={create} pageTurns={pageTurns} />
  const title = path.split(/[\\/]/).at(-1)
  return <iframe title={title} sandbox="allow-scripts" allow="autoplay" referrerPolicy="no-referrer" srcDoc={htmlPreviewDocument(previewContent)} />
}

export function NativeHtmlPreview({ create, pageTurns = false }: { create(): Promise<string>; pageTurns?: boolean }) {
  const { t } = useTranslation()
  const [page, setPage] = useState<{ create: typeof create; url?: string; error?: boolean } | null>(null)
  useEffect(() => {
    let current = true, url: string | undefined
    const revoke = (value: string) => { void host.htmlPreview.revoke(value).catch(() => {}) }
    void create().then(value => {
      if (!current) return revoke(value)
      url = value
      setPage({ create, url })
    }).catch(() => {
      if (current) setPage({ create, error: true })
    })
    return () => {
      current = false
      if (url) revoke(url)
    }
  }, [create])
  const current = page?.create === create ? page : null
  if (current?.error) return <div className="file-panel-empty" role="alert">{t('files.loadError')}</div>
  if (!current?.url) return <div className="file-panel-empty" role="status"><Spinner className="size-4" />{t('session.loading')}</div>
  return <HtmlPreviewViewport key={current.url} url={current.url} pageTurns={pageTurns} />
}

/**
 * [INPUT]: 依赖宿主 htmlPreview、HTML 媒体转换与共享文档约束。
 * [OUTPUT]: 提供HtmlPreview，创建和撤销桌面预览地址，浏览器端使用受限 iframe。
 * [POS]: workspace HTML 资源生命周期；原生展示交给 HtmlPreviewViewport。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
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
  const { t } = useTranslation()
  const [page, setPage] = useState<(Props & { url?: string; error?: boolean }) | null>(null)
  useEffect(() => {
    if (host.kind !== 'electron') return
    if (!host.htmlPreview) {
      setPage({ scope, path, content, error: true })
      return
    }
    let current = true, url: string | undefined
    const revoke = (value: string) => { void host.htmlPreview.revoke(value).catch(() => {}) }
    void host.htmlPreview.create(scope, path, previewContent).then(value => {
      if (!current) return revoke(value)
      url = value
      setPage({ scope, path, content, url })
    }).catch(() => {
      if (current) setPage({ scope, path, content, error: true })
    })
    return () => {
      current = false
      if (url) revoke(url)
    }
  }, [scope.accountId, scope.sessionId, path, previewContent])
  const title = path.split(/[\\/]/).at(-1)
  if (host.kind !== 'electron')
    return <iframe title={title} sandbox="allow-scripts" allow="autoplay" referrerPolicy="no-referrer" srcDoc={htmlPreviewDocument(previewContent)} />
  const current = page?.scope.accountId === scope.accountId && page?.scope.sessionId === scope.sessionId && page.path === path && page.content === content ? page : null
  if (current?.error) return <div className="file-panel-empty" role="alert">{t('files.loadError')}</div>
  if (!current?.url) return <div className="file-panel-empty" role="status"><Spinner className="size-4" />{t('session.loading')}</div>
  return <HtmlPreviewViewport key={current.url} url={current.url} pageTurns={pageTurns} />
}

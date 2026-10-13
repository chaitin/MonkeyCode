/**
 * [INPUT]: 依赖宿主 officePreview 与 OfficePreviewViewport。
 * [OUTPUT]: 提供OfficePreview，创建和撤销文档预览地址并提供失败重试。
 * [POS]: workspace Office 资源生命周期；原生展示交给 OfficePreviewViewport。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { host } from '@/services/host'
import { OfficePreviewViewport } from './OfficePreviewViewport'
import './office-preview.css'

export function OfficePreview({ scope, path }: { scope: WorkspaceScope; path: string }) {
  const { t } = useTranslation()
  const [state, setState] = useState<{ url?: string; error?: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (host.kind !== 'electron') {
      setState({ error: true })
      return
    }
    let current = true, url: string | undefined
    void host.officePreview.create(scope, path).then(value => {
      if (!current) {
        void host.officePreview.revoke(value.url).catch(() => {})
        return
      }
      url = value.url
      setState({ url: value.url })
    }).catch(() => {
      if (current) setState({ error: true })
    })
    return () => {
      current = false
      if (url) void host.officePreview.revoke(url).catch(() => {})
    }
  }, [scope.accountId, scope.sessionId, path, attempt])
  if (state?.error) return (
    <div className="file-panel-empty" role="alert">
      <p>{t('errors.codes.office_preview_unavailable')}</p>
      <Button variant="outline" size="sm" onClick={() => { setState(null); setAttempt(value => value + 1) }}>{t('session.retry')}</Button>
    </div>
  )
  if (!state?.url) return <div className="file-panel-empty" role="status"><Spinner className="size-4" /></div>
  return <OfficePreviewViewport url={state.url} />
}

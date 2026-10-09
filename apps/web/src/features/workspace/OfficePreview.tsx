import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { host } from '@/services/host'
import { OfficePreviewViewport } from './OfficePreviewViewport'
import './office-preview.css'

export function OfficePreview({ scope, path }: { scope: WorkspaceScope; path: string }) {
  const { t } = useTranslation()
  const [state, setState] = useState<{ url?: string; error?: boolean } | null>(null)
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
  }, [scope.accountId, scope.sessionId, path])
  if (state?.error) return <div className="file-panel-empty" role="alert">{t('errors.codes.office_preview_unavailable')}</div>
  if (!state?.url) return <div className="file-panel-empty" role="status"><Spinner className="size-4" /></div>
  return <OfficePreviewViewport url={state.url} />
}

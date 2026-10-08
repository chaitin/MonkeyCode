import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { host } from '@/services/host'
import { NativeViewport } from './NativeViewport'

export function HtmlPreviewViewport({ url, pageTurns = false }: { url: string; pageTurns?: boolean }) {
  const [error, setError] = useState(false)
  const { t } = useTranslation()
  return (
    <NativeViewport identity={JSON.stringify([url, pageTurns])} snapshotKey={url} className="html-preview-viewport"
      show={bounds => host.htmlPreview.show(url, bounds, pageTurns)} hide={() => host.htmlPreview.hide(url)}
      capture={() => host.htmlPreview.capture(url)} onError={() => setError(true)}>
      {error && <div className="file-panel-empty" role="alert">{t('files.loadError')}</div>}
    </NativeViewport>
  )
}

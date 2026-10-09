import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { host } from '@/services/host'
import { NativeViewport } from './NativeViewport'

export function OfficePreviewViewport({ url }: { url: string }) {
  const [error, setError] = useState(false)
  const { t } = useTranslation()
  return (
    <NativeViewport identity={url} snapshotKey={url} className="office-preview-viewport"
      show={bounds => host.officePreview.show(url, bounds)} hide={() => host.officePreview.hide(url)}
      capture={() => host.officePreview.capture(url)} onError={() => setError(true)}>
      {error && <div className="file-panel-empty" role="alert">{t('files.loadError')}</div>}
    </NativeViewport>
  )
}

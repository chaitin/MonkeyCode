/**
 * [INPUT]: 依赖宿主 officePreview 的展示、隐藏、截图接口与 NativeViewport。
 * [OUTPUT]: 提供OfficePreviewViewport，将文档预览地址接入原生视图。
 * [POS]: workspace Office 预览适配器；地址创建和撤销由 OfficePreview 负责。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { host } from '@/services/host'
import { NativeViewport } from './NativeViewport'

export function OfficePreviewViewport({ url }: { url: string }) {
  const [error, setError] = useState(false)
  const { t } = useTranslation()
  return (
    <NativeViewport surface="office" identity={url} snapshotKey={url} className="office-preview-viewport"
      show={bounds => host.officePreview.show(url, bounds)} hide={() => host.officePreview.hide(url)}
      capture={() => host.officePreview.capture(url)} onError={() => setError(true)}>
      {error && <div className="file-panel-empty" role="alert">{t('files.loadError')}</div>}
    </NativeViewport>
  )
}

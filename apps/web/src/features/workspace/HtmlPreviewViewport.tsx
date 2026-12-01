/**
 * [INPUT]: 依赖宿主 htmlPreview 的展示、隐藏、截图接口与 NativeViewport。
 * [OUTPUT]: 提供HtmlPreviewViewport，将预览地址和翻页选项接入原生视图。
 * [POS]: workspace HTML 预览适配器；NativeHtmlPreview 负责地址创建和撤销。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { host } from '@/services/host'
import { NativeViewport } from './NativeViewport'

export function HtmlPreviewViewport({ url, pageTurns = false }: { url: string; pageTurns?: boolean }) {
  const [error, setError] = useState(false)
  const { t } = useTranslation()
  return (
    <NativeViewport surface="html" identity={JSON.stringify([url, pageTurns])} snapshotKey={url} className="html-preview-viewport"
      show={bounds => host.htmlPreview.show(url, bounds, pageTurns)} hide={() => host.htmlPreview.hide(url)}
      capture={() => host.htmlPreview.capture(url)} onError={() => setError(true)}>
      {error && <div className="file-panel-empty" role="alert">{t('files.loadError')}</div>}
    </NativeViewport>
  )
}

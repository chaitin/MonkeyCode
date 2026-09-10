import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { host } from '@/services/host'

export function HtmlPreviewViewport({ url }: { url: string }) {
  const viewport = useRef<HTMLDivElement>(null)
  const [error, setError] = useState(false)
  const { t } = useTranslation()
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    let current = true, scheduled = 0, last = ''
    const update = () => {
      scheduled = 0
      if (!current) return
      const obscured = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="popover-content"]')].some(node => (node as HTMLElement).getClientRects().length > 0)
      const rect = element.getBoundingClientRect()
      const visible = !obscured && document.visibilityState !== 'hidden' && rect.width > 0 && rect.height > 0
      const bounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      const key = visible ? JSON.stringify(bounds) : 'hidden'
      if (key === last) return
      last = key
      void (visible ? host.htmlPreview.show(url, bounds) : host.htmlPreview.hide(url)).catch(() => {
        if (current) setError(true)
      })
    }
    const schedule = () => { if (!scheduled) scheduled = requestAnimationFrame(update) }
    const resize = new ResizeObserver(schedule), mutations = new MutationObserver(schedule)
    resize.observe(element)
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'data-open'] })
    window.addEventListener('resize', schedule)
    document.addEventListener('visibilitychange', schedule)
    schedule()
    return () => {
      current = false
      cancelAnimationFrame(scheduled)
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('visibilitychange', schedule)
      void host.htmlPreview.hide(url).catch(() => {})
    }
  }, [url])
  return <div className="html-preview-viewport" ref={viewport}>{error && <div className="file-panel-empty" role="alert">{t('files.loadError')}</div>}</div>
}

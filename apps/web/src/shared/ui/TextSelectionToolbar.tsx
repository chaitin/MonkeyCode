import { useLayoutEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import './text-selection-toolbar.css'

export function TextSelectionToolbar({ toolbar, bounds, selection, readText, onAdd }: {
  toolbar: RefObject<HTMLDivElement | null>
  bounds: Pick<DOMRect, 'left' | 'width' | 'top' | 'bottom'>
  selection: object
  readText(): string
  onAdd(): void
}) {
  const { t, i18n } = useTranslation()
  const [position, setPosition] = useState({ left: 0, top: 0 })
  const [copying, setCopying] = useState(false)
  const [copyResult, setCopyResult] = useState<{ selection: object; state: 'copied' | 'failed' } | null>(null)
  const copyState = copyResult?.selection === selection ? copyResult?.state : undefined
  useLayoutEffect(() => {
    if (!toolbar.current) return
    const { width, height } = toolbar.current.getBoundingClientRect()
    const left = Math.max(8, Math.min(bounds.left + bounds.width / 2 - width / 2, window.innerWidth - width - 8))
    const above = bounds.top - height - 8
    const top = Math.max(8, Math.min(above >= 8 ? above : bounds.bottom + 8, window.innerHeight - height - 8))
    setPosition(current => current.left === left && current.top === top ? current : { left, top })
  }, [bounds, toolbar, copyState, i18n.language])
  const copy = async () => {
    setCopying(true)
    try {
      await navigator.clipboard.writeText(readText())
      if (toolbar.current) setCopyResult({ selection, state: 'copied' })
    } catch {
      if (toolbar.current) setCopyResult({ selection, state: 'failed' })
    } finally {
      setCopying(false)
    }
  }
  return createPortal(<div ref={toolbar} className="message-quote-selection" style={position} role="group" aria-label={t('quote.selectionActions')} data-search-ignore="" onPointerDown={event => event.preventDefault()}>
    <Button type="button" variant="ghost" size="xs" disabled={copying} aria-label={t(copyState === 'copied' ? 'session.copied' : copyState === 'failed' ? 'session.copyFailed' : 'session.copy')} onClick={() => { void copy() }}>
      <svg className="size-3.5" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="8" y="8" width="12" height="13" rx="2.5" /><path d="M16 8V5.5A2.5 2.5 0 0 0 13.5 3h-8A2.5 2.5 0 0 0 3 5.5v9A2.5 2.5 0 0 0 5.5 17H8" />
      </svg>
      <span role="status">{t(copyState === 'copied' ? 'session.copied' : copyState === 'failed' ? 'session.copyFailed' : 'session.copy')}</span>
    </Button>
    <span className="message-quote-selection-divider" aria-hidden="true" />
    <Button type="button" variant="ghost" size="xs" onClick={onAdd}>
      <svg className="size-3.5" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 4H7a4 4 0 0 0-4 4v7a4 4 0 0 0 4 4h2l3 3v-3h5a4 4 0 0 0 4-4v-3M18 2v8m-4-4h8" />
      </svg>
      {t('quote.selection')}
    </Button>
  </div>, document.body)
}

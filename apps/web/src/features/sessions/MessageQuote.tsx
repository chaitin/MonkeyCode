/**
 * [INPUT]: 依赖引用快照、正文显示偏移、共享确认弹窗和页面动作。
 * [OUTPUT]: 输入区与消息共用等宽引用附件卡片及悬浮全文、历史引用卡片、替换确认与贴近实际选中文字的操作工具条；显示转换不修改引用快照或发送内容。
 * [POS]: 首版引用交互；选段、确认和来源导航由独立控件管理，草稿由输入框管理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { MessageQuote, StoredMessage } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from '@monkeyai/ui/components/popover'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@monkeyai/ui/components/alert-dialog'
import { selectedSearchRects, selectedSearchText, visibleMessageText } from './conversation-search-text'
import { userMessageBody } from './transcript'
import { useSessions } from './store'
import '@/shared/ui/attachment-card.css'
import './message-quote.css'

export function messageQuote(sessionId: string, message: StoredMessage): MessageQuote | undefined {
  const text = message.parts.flatMap(part => part.type === 'text' ? [message.role === 'user' ? userMessageBody(part.text) : part.text] : []).join('\n\n').trim()
  return text ? { sessionId, messageId: message.id, role: message.role, at: message.at, text } : undefined
}

export function MessageQuoteCard({ quote, onRemove, onViewSource, disabled, compact }: { quote: MessageQuote; onRemove?: () => void; onViewSource?: (quote: MessageQuote) => void; disabled?: boolean; compact?: boolean }) {
  const { t, i18n } = useTranslation()
  const date = new Date(quote.at)
  const validDate = Number.isFinite(date.getTime())
  // 选段已经是显示文字；再次解析会误删代码中的字面标记。
  const displayText = useMemo(() => compact && !quote.selection
    ? visibleMessageText(quote.text, quote.role) || quote.text
    : quote.text, [compact, quote.text, quote.role, quote.selection])
  if (compact) {
    const text = Array.from(displayText.replace(/\s+/gu, ' ').trim())
    const preview = text.slice(0, 100).join('') + (text.length > 100 ? '…' : '')
    return <Popover>
      <div className="message-quote-chip attachment-card" data-attachment-kind="quote" data-search-ignore="" role="group" aria-label={t('quote.label')}>
        <PopoverTrigger openOnHover delay={200} closeDelay={120} className="message-quote-chip-trigger attachment-card-content">
          <span className="attachment-card-preview"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="4" /><path d="M8 9h8M8 13h5" /></svg></span>
          <span className="message-quote-chip-label attachment-card-title">{preview}</span>
        </PopoverTrigger>
        {onRemove && <Button type="button" variant="ghost" size="icon-xs" className="message-quote-chip-remove attachment-card-action" disabled={disabled} aria-label={t('quote.remove')} onClick={onRemove}>×</Button>}
      </div>
      <PopoverContent side="top" align="start" sideOffset={8} className="message-quote-hover" aria-label={t('quote.label')}
        initialFocus={interaction => interaction === 'keyboard'} finalFocus={interaction => interaction === 'keyboard'}>
        <div className="message-quote-heading">
          <span>{t(quote.role === 'user' ? 'quote.user' : 'quote.assistant')}</span>
          {validDate && <time dateTime={date.toISOString()}>{date.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })}</time>}
          {quote.selection && <span>{t('quote.excerpt')}</span>}
        </div>
        <div className="message-quote-full-text" tabIndex={0}>{displayText}</div>
        {onViewSource && <PopoverClose render={<Button type="button" variant="ghost" size="xs" className="message-quote-hover-source" disabled={disabled} />} onClick={() => onViewSource(quote)}>{t('quote.viewSource')}</PopoverClose>}
      </PopoverContent>
    </Popover>
  }
  return <div className="message-quote-card" data-search-ignore="" role="group" aria-label={t('quote.label')}>
    <div className="message-quote-main">
      <div className="message-quote-heading"><span>{t(quote.role === 'user' ? 'quote.user' : 'quote.assistant')}</span>{validDate && <time dateTime={date.toISOString()}>{date.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })}</time>}{quote.selection && <span>{t('quote.excerpt')}</span>}</div>
      <div className="message-quote-preview" title={quote.text}>{quote.text}</div>
      {onViewSource && <Button type="button" variant="link" size="xs" className="message-quote-source" disabled={disabled} onClick={() => onViewSource(quote)}>{t('quote.viewSource')}</Button>}
    </div>
    {onRemove && <Button type="button" variant="ghost" size="icon-xs" disabled={disabled} aria-label={t('quote.remove')} onClick={onRemove}>×</Button>}
  </div>
}

export function useQuoteConfirmation(scope: string) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const resolve = useRef<((accepted: boolean) => void) | undefined>(undefined)
  useEffect(() => {
    setOpen(false)
    return () => { resolve.current?.(false); resolve.current = undefined }
  }, [scope])
  const finish = (accepted: boolean) => { resolve.current?.(accepted); resolve.current = undefined; setOpen(false) }
  return {
    confirm: () => new Promise<boolean>(done => { resolve.current?.(false); resolve.current = done; setOpen(true) }),
    dialog: <AlertDialog open={open} onOpenChange={next => { if (!next) finish(false) }}>
      <AlertDialogContent size="sm"><AlertDialogHeader><AlertDialogTitle>{t('quote.replaceTitle')}</AlertDialogTitle><AlertDialogDescription>{t('quote.replaceHint')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel onClick={() => finish(false)}>{t('common.cancel')}</AlertDialogCancel><AlertDialogAction onClick={() => finish(true)}>{t('quote.replace')}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>,
  }
}

export interface MessageQuoteControlsHandle {
  confirm(): Promise<boolean>
  viewSource(quote: MessageQuote): void
}

export function MessageQuoteControls({ ref, scope, sessionId, container, messages, onQuote }: {
  ref?: Ref<MessageQuoteControlsHandle>
  scope: string
  sessionId: string
  container: RefObject<HTMLElement | null>
  messages: readonly StoredMessage[]
  onQuote?: (quote: MessageQuote) => void
}) {
  const confirmation = useQuoteConfirmation(scope)
  const navigation = useQuoteNavigation(sessionId, container)
  useImperativeHandle(ref, () => ({ confirm: confirmation.confirm, viewSource: navigation.viewSource }))
  return <>{confirmation.dialog}{navigation.returnControl}<QuoteSelectionToolbar container={container} sessionId={sessionId} messages={messages} onQuote={onQuote} /></>
}

/** 返回点只保存消息身份与视口偏移，不保存可过期的分页游标。 */
export function useQuoteNavigation(sessionId: string, container: RefObject<HTMLElement | null>) {
  const { t } = useTranslation()
  const [returnPoint, setReturnPoint] = useState<{ messageId: string; offset: number } | null>(null)
  const revealMessage = useSessions(state => state.revealMessage)
  useEffect(() => setReturnPoint(null), [sessionId])
  const viewSource = useCallback((quote: MessageQuote) => {
    if (quote.sessionId !== sessionId) return
    const scroller = container.current?.querySelector<HTMLElement>('.chat-scroll')
    if (scroller) {
      const bounds = scroller.getBoundingClientRect()
      const row = [...scroller.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => row.getBoundingClientRect().bottom > bounds.top)
      if (row?.dataset.messageId) setReturnPoint(point => point ?? { messageId: row.dataset.messageId!, offset: row.getBoundingClientRect().top - bounds.top })
    }
    revealMessage(sessionId, quote.messageId, null, { byId: true, search: { query: quote.selection ? quote.text : '', occurrence: 0, start: quote.selection?.start ?? 0, end: quote.selection?.end ?? 0 } })
  }, [sessionId, container, revealMessage])
  return {
    viewSource,
    returnControl: returnPoint && <Button type="button" variant="outline" size="xs" className="message-quote-return" onClick={() => {
      revealMessage(sessionId, returnPoint.messageId, null, { byId: true, offset: returnPoint.offset })
      setReturnPoint(null)
    }}>{t('quote.return')}</Button>,
  }
}

function enclosingRow(node: Node | null): HTMLElement | null {
  while (node) {
    if (node instanceof HTMLElement && node.dataset.messageId) return node
    node = node.parentNode ?? (node.getRootNode() instanceof ShadowRoot ? (node.getRootNode() as ShadowRoot).host : null)
  }
  return null
}

export function QuoteSelectionToolbar({ container, sessionId, messages, onQuote }: { container: RefObject<HTMLElement | null>; sessionId: string; messages: readonly StoredMessage[]; onQuote?: (quote: MessageQuote) => void }) {
  const { t, i18n } = useTranslation()
  const toolbar = useRef<HTMLDivElement>(null)
  const selecting = useRef(false)
  const [selected, setSelected] = useState<{ quote: MessageQuote; bounds: Pick<DOMRect, 'left' | 'width' | 'top' | 'bottom'>; selection: Selection } | null>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  const [copying, setCopying] = useState(false)
  const [copyResult, setCopyResult] = useState<{ quote: MessageQuote; state: 'copied' | 'failed' } | null>(null)
  const copyState = copyResult?.quote === selected?.quote ? copyResult?.state : undefined
  useLayoutEffect(() => {
    if (!selected || !toolbar.current) return
    const { width, height } = toolbar.current.getBoundingClientRect()
    const { bounds } = selected
    const left = Math.max(8, Math.min(bounds.left + bounds.width / 2 - width / 2, window.innerWidth - width - 8))
    const above = bounds.top - height - 8
    const top = Math.max(8, Math.min(above >= 8 ? above : bounds.bottom + 8, window.innerHeight - height - 8))
    setPosition(current => current.left === left && current.top === top ? current : { left, top })
  }, [selected, copyState, i18n.language])
  useEffect(() => {
    if (!onQuote) return
    const update = (event: Event) => {
      if (selecting.current || event.target instanceof Node && toolbar.current?.contains(event.target)) return
      const root = container.current
      if (!root) return
      const selections = [document.getSelection()]
      for (const node of root.querySelectorAll('*')) {
        const shadow = node.shadowRoot as (ShadowRoot & { getSelection?(): Selection | null }) | null
        if (shadow?.getSelection) selections.push(shadow.getSelection())
      }
      for (const selection of selections) {
        if (!selection || selection.isCollapsed || !selection.rangeCount) continue
        const row = enclosingRow(selection.anchorNode)
        if (!row || row !== enclosingRow(selection.focusNode) || !root.contains(row)) continue
        const message = messages.find(message => message.id === row.dataset.messageId)
        if (!message) continue
        const range = selectedSearchText(row, selection)
        if (!range) continue
        const textBounds = selectedSearchRects(row, range).reduce<Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'> | null>((bounds, rect) => bounds ? {
          left: Math.min(bounds.left, rect.left), right: Math.max(bounds.right, rect.right),
          top: Math.min(bounds.top, rect.top), bottom: Math.max(bounds.bottom, rect.bottom),
        } : rect, null)
        const bounds = textBounds ? { ...textBounds, width: textBounds.right - textBounds.left } : selection.getRangeAt(0).getBoundingClientRect()
        setSelected({ quote: { sessionId, messageId: message.id, role: message.role, at: message.at, text: range.text, selection: { start: range.start, end: range.end } }, bounds, selection })
        return
      }
      setSelected(null)
    }
    const dismiss = () => setSelected(null)
    const beginSelection = (event: PointerEvent) => {
      if (event.button !== 0 || event.target instanceof Node && toolbar.current?.contains(event.target)) return
      selecting.current = true
      dismiss()
    }
    const finishSelection = (event: PointerEvent) => {
      if (event.button !== 0) return
      selecting.current = false
      update(event)
    }
    const cancelSelection = () => { selecting.current = false; dismiss() }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    document.addEventListener('selectionchange', update)
    document.addEventListener('pointerdown', beginSelection, true)
    document.addEventListener('pointerup', finishSelection, true)
    document.addEventListener('pointercancel', cancelSelection, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('blur', cancelSelection)
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('pointerdown', beginSelection, true)
      document.removeEventListener('pointerup', finishSelection, true)
      document.removeEventListener('pointercancel', cancelSelection, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('blur', cancelSelection)
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [container, sessionId, messages, onQuote])
  if (!selected || !onQuote) return null
  const copy = async () => {
    const quote = selected.quote
    setCopying(true)
    try {
      await navigator.clipboard.writeText(quote.text)
      if (toolbar.current) setCopyResult({ quote, state: 'copied' })
    } catch {
      if (toolbar.current) setCopyResult({ quote, state: 'failed' })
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
    <Button type="button" variant="ghost" size="xs" onClick={() => {
      onQuote(selected.quote)
      selected.selection.removeAllRanges()
      setSelected(null)
    }}>
      <svg className="size-3.5" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 4H7a4 4 0 0 0-4 4v7a4 4 0 0 0 4 4h2l3 3v-3h5a4 4 0 0 0 4-4v-3M18 2v8m-4-4h8" />
      </svg>
      {t('quote.selection')}
    </Button>
  </div>, document.body)
}

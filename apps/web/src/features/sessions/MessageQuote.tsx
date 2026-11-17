/**
 * [INPUT]: 依赖引用快照、正文显示偏移、共享确认弹窗和页面动作。
 * [OUTPUT]: 引用预览、替换确认与正文选段工具条；不修改正文或发送消息。
 * [POS]: 首版引用交互；选段、确认和来源导航由独立控件管理，草稿由输入框管理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { MessageQuote, StoredMessage } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@monkeyai/ui/components/alert-dialog'
import { selectedSearchText } from './conversation-search-text'
import { userMessageBody } from './transcript'
import { useSessions } from './store'
import './message-quote.css'

export function messageQuote(sessionId: string, message: StoredMessage): MessageQuote | undefined {
  const text = message.parts.flatMap(part => part.type === 'text' ? [message.role === 'user' ? userMessageBody(part.text) : part.text] : []).join('\n\n').trim()
  return text ? { sessionId, messageId: message.id, role: message.role, at: message.at, text } : undefined
}

export function MessageQuoteCard({ quote, onRemove, onViewSource, disabled }: { quote: MessageQuote; onRemove?: () => void; onViewSource?: (quote: MessageQuote) => void; disabled?: boolean }) {
  const { t, i18n } = useTranslation()
  const date = new Date(quote.at)
  const validDate = Number.isFinite(date.getTime())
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
  const { t } = useTranslation()
  const [selected, setSelected] = useState<{ quote: MessageQuote; left: number; top: number } | null>(null)
  useEffect(() => {
    if (!onQuote) return
    const update = () => {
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
        const bounds = selection.getRangeAt(0).getBoundingClientRect()
        setSelected({ quote: { sessionId, messageId: message.id, role: message.role, at: message.at, text: range.text, selection: { start: range.start, end: range.end } }, left: Math.max(8, Math.min(bounds.left, window.innerWidth - 150)), top: Math.max(8, Math.min(bounds.bottom + 6, window.innerHeight - 44)) })
        return
      }
      setSelected(null)
    }
    const dismiss = () => setSelected(null)
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    document.addEventListener('selectionchange', update)
    document.addEventListener('pointerup', update)
    document.addEventListener('keydown', escape)
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('pointerup', update)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [container, sessionId, messages, onQuote])
  if (!selected || !onQuote) return null
  return createPortal(<div className="message-quote-selection" style={{ left: selected.left, top: selected.top }} data-search-ignore="">
    <Button type="button" variant="secondary" size="sm" onPointerDown={event => event.preventDefault()} onClick={() => {
      onQuote(selected.quote)
      document.getSelection()?.removeAllRanges()
      setSelected(null)
    }}>{t('quote.selection')}</Button>
  </div>, document.body)
}

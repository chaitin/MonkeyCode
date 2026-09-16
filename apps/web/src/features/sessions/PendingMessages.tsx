import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, ArrowUpRight01Icon, Cancel01Icon, DragDropVerticalIcon, Edit02Icon, PlayIcon } from '@hugeicons/core-free-icons'
import type { QueuedMessage, SessionQueueRequest, SessionQueueSnapshot } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { notifyError } from '@/shared/notify-error'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import { submittingMessage } from './transcript'
import './pending-messages.css'

interface Props {
  sessionId: string
  queue?: SessionQueueSnapshot
  error?: string
  disabled: boolean
  onAction(request: SessionQueueRequest): Promise<void>
  onEdit(message: QueuedMessage): void
}

export function PendingMessages({ sessionId, queue, error, disabled, onAction, onEdit }: Props) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const [dragging, setDragging] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const submitting = submittingMessage(queue)
  const messages = (queue?.messages ?? []).filter(message => message !== submitting)
  const locked = disabled || pending
  const uncertain = Boolean(queue?.dispatchingId && queue.dispatchingId !== queue.submittingId || messages.some(message => message.steer?.state === 'unconfirmed'))
  const act = async (request: SessionQueueRequest) => {
    if (disabled || inFlight.current) return
    inFlight.current = true
    setPending(true)
    try { await onAction(request) }
    catch (error) {
      notifyError(error)
      void onAction({ sessionId, action: 'get' }).catch(() => {})
    } finally { inFlight.current = false; setPending(false) }
  }
  if (!messages.length && !error) return null
  return <section className="pending-messages" aria-label={t('session.queue.title')}>
    {messages.length > 0 && <div className="pending-header">
      <button type="button" className="pending-title" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
        {t('session.queue.title')}<span className="pending-count">{messages.length}</span><HugeiconsIcon icon={ArrowDown01Icon} size={11} className={collapsed ? '-rotate-90' : ''} />
      </button>
      {queue?.paused && <><span className="pending-state" role="status">{t('session.queue.paused')}</span><Button className="pending-resume" size="xs" variant="ghost" disabled={locked || Boolean(uncertain)} onClick={() => void act({ sessionId, action: 'resume' })}><HugeiconsIcon icon={PlayIcon} size={12} />{t('session.queue.resume')}</Button></>}
    </div>}
    {error && <div className="pending-warning" role="alert">{error}<Button size="xs" variant="ghost" disabled={locked} onClick={() => void act({ sessionId, action: 'get' })}>{t('session.retry')}</Button></div>}
    {uncertain && <p className="pending-warning" role="status">{t('session.queue.uncertainHint')}</p>}
    {!collapsed && messages.length > 0 && <ol className="pending-list" onDragOver={event => { if (dragging && !locked) event.preventDefault() }} onDrop={event => {
      if (!dragging || locked) return
      event.preventDefault()
      void act({ sessionId, action: 'move', id: dragging, beforeId: null })
      setDragging(null)
    }}>
      {messages.map((message, index) => {
        const submitting = queue?.submittingId === message.id
        const editing = queue?.editingIds?.includes(message.id)
        const steering = message.steer?.state === 'pending'
        const unknown = uncertain && (queue?.dispatchingId === message.id || message.steer?.state === 'unconfirmed')
        const rowLocked = locked || submitting || editing || steering
        return <li key={message.id} className="pending-item" tabIndex={0} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" data-dragging={dragging === message.id || undefined}
          onKeyDown={event => {
            if (!event.altKey || rowLocked || unknown) return
            if (event.key === 'ArrowUp' && index > 0) { event.preventDefault(); void act({ sessionId, action: 'move', id: message.id, beforeId: messages[index - 1].id }) }
            if (event.key === 'ArrowDown' && index < messages.length - 1) { event.preventDefault(); void act({ sessionId, action: 'move', id: message.id, beforeId: messages[index + 2]?.id ?? null }) }
          }}
          draggable={!rowLocked && !unknown} onDragStart={event => { setDragging(message.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', message.id) }} onDragEnd={() => setDragging(null)}
          onDragOver={event => { if (dragging && !locked) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move' } }}
          onDrop={event => { if (!dragging || locked) return; event.preventDefault(); event.stopPropagation(); void act({ sessionId, action: 'move', id: dragging, beforeId: message.id }); setDragging(null) }}>
          <span className="pending-grip" title={t('session.queue.reorderHint')} aria-hidden="true">{submitting || steering ? <Spinner className="size-3" /> : <HugeiconsIcon icon={DragDropVerticalIcon} size={13} />}</span>
          <div className="pending-content">
            {message.text && <p className="pending-text" title={message.text}>{message.text}</p>}
            {message.attachments.length > 0 && <div className="pending-files">{message.attachments.map(file => file.isImage
              ? <AttachmentImage key={file.path} variant="chip" source={{ kind: 'workspace', sessionId, path: file.path }} name={file.name}><span>{file.name}</span></AttachmentImage>
              : <span key={file.path} title={file.name}>{file.name}</span>)}</div>}
            {(submitting || unknown || steering) && <span className="pending-state" role="status">{t(submitting ? 'session.queue.submitting' : unknown ? 'session.queue.uncertain' : 'session.queue.steering')}</span>}
          </div>
          <div className="pending-actions">
            {steering ? null : editing ? <span className="pending-state" role="status">{t('session.queue.editing')}</span> : <>
            <Button className="pending-secondary-action" variant="ghost" size="icon-xs" disabled={rowLocked || Boolean(unknown)} aria-label={t('session.queue.edit')} title={t('session.queue.edit')} onClick={() => onEdit(message)}><HugeiconsIcon icon={Edit02Icon} size={13} /></Button>
            <Button className="pending-secondary-action" variant="ghost" size="icon-xs" disabled={rowLocked} aria-label={t('session.queue.remove')} title={t('session.queue.remove')} onClick={() => void act({ sessionId, action: 'remove', id: message.id })}><HugeiconsIcon icon={Cancel01Icon} size={13} /></Button>
            <Button className="pending-send-now" variant="ghost" size="icon-xs" disabled={locked || Boolean(queue?.submittingId)} aria-label={t(unknown ? 'session.queue.resend' : 'session.queue.sendNow')} title={t(unknown ? 'session.queue.resend' : 'session.queue.sendNow')} onClick={() => void act({ sessionId, action: 'sendNow', id: message.id })}><HugeiconsIcon icon={ArrowUpRight01Icon} size={14} /></Button>
            </>}
          </div>
        </li>
      })}
    </ol>}
  </section>
}

/**
 * [INPUT]: 依赖队列快照、附件预览、错误本地化与调用方的队列变更入口。
 * [OUTPUT]: 展示可复制的排队正文，引用、文件、图片和批注共用 180px × 28px 附件条与只读预览，提供手柄/键盘排序、编辑、删除和立即发送动作。
 * 队列正文和文件名保留原始方向；计数、上传进度和操作提示随窗口语言更新。
 * [POS]: 会话队列视图；附件预览沿用执行设备给出的文件身份。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readDesignPreferences } from './design-preference-history'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, ArrowUpRight01Icon, Cancel01Icon, DragDropVerticalIcon, Edit02Icon, PlayIcon } from '@hugeicons/core-free-icons'
import { messageQuotes } from '@monkeyai/protocol'
import type { MessageQuote, QueuedMessage, SessionQueueRequest, SessionQueueSnapshot } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { notifyError } from '@/shared/notify-error'
import { friendlyError } from '@/shared/errors'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import '@/shared/ui/attachment-card.css'
import { useListReorder } from '@/shared/ui/useListReorder'
import { ListDropIndicator } from '@/shared/ui/ListDropIndicator'
import { BrowserAnnotationAttachment } from '@/entities/image-preview/BrowserAnnotationAttachment'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import { browserDisplay } from './browser-mentions'
import { MessageQuoteCard } from './MessageQuote'
import { FileSelectionCard } from './FileSelectionCard'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import type { LocalSubmission } from './types'
import { formatBytes } from '@/shared/bytes'
import { submittingMessage, submissionUpload } from './transcript'
import './pending-messages.css'

interface Props {
  sessionId: string
  queue?: SessionQueueSnapshot
  local?: LocalSubmission
  creationPreview?: boolean
  directId?: string
  error?: string
  disabled: boolean
  /** 本轮进行中：立即发送会插入本轮，而不是开新一轮 */
  running?: boolean
  onAction(request: SessionQueueRequest): Promise<void>
  onEdit(message: QueuedMessage): void
  onViewQuoteSource?(quote: MessageQuote): void
  onOpenWorkspaceFile?: OpenWorkspaceFile
}

function PendingText({ text }: { text: string }) {
  const { body, tags } = readDesignPreferences(text)
  const display = browserDisplay(body)
  return <>
    {tags.map((tag, index) => <small key={index} className="truncate text-muted-foreground" title={tag} dir="auto">{tag}</small>)}
    {display && <p className="pending-text" dir="auto" title={display}>{display}</p>}
  </>
}

export function PendingMessages({ sessionId, queue, local, creationPreview, directId, error, disabled, running, onAction, onEdit, onViewQuoteSource, onOpenWorkspaceFile }: Props) {
  const { t, i18n } = useTranslation()
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const [collapsed, setCollapsed] = useState(false)
  const submitting = submittingMessage(queue, [], creationPreview, directId)
  // 引擎已接收的插入消息移到消息流末尾展示（见 TranscriptView 的 PendingSteer），不再占着待发送列表
  const messages = (queue?.messages ?? []).filter(message => message !== submitting && !(message.steer?.state === 'pending' && message.id !== queue?.submittingId))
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
  const reorder = useListReorder({
    ids: messages.map(message => message.id),
    disabled: locked,
    canMove: id => !messages.find(message => message.id === id)?.steer && !queue?.editingIds?.includes(id) && queue?.submittingId !== id && queue?.dispatchingId !== id,
    onMove: (id, beforeId) => { void act({ sessionId, action: 'move', id, beforeId }) },
  })
  if (!messages.length && !error && !local) return null
  const upload = local && submissionUpload(local)
  return <section className="pending-messages" aria-label={t('session.queue.title')}>
    {local && <div className="pending-item" role="status"><Spinner className="size-3" /><div className="pending-content">
      <PendingText text={local.text || local.attachments.map(file => file.name).join(' · ')} />
      {!!local.fileSelections?.length && <div className="pending-files composer-attachments attachment-grid">{local.fileSelections.map((s, i) => <FileSelectionCard key={i} selection={s} />)}</div>}
      <span className="pending-state">{upload ? t(upload.count > 1 ? 'session.queue.uploadingMany' : 'session.queue.uploading', { ...upload, sent: formatBytes(upload.sent, i18n.language), total: formatBytes(upload.total, i18n.language) }) : t('session.queue.submitting')}</span>
    </div></div>}
    {messages.length > 0 && <div className="pending-header">
      <button type="button" className="pending-title" aria-expanded={!collapsed} onClick={() => { reorder.reset(); setCollapsed(value => !value) }}>
        {t('session.queue.title')}<span className="pending-count">{messages.length.toLocaleString(i18n.language)}</span><HugeiconsIcon icon={ArrowDown01Icon} size={11} />
      </button>
      {queue?.paused && <><span className="pending-state" role="status">{t('session.queue.paused')}</span><Button className="pending-resume" size="xs" variant="ghost" disabled={locked || Boolean(uncertain)} onClick={() => void act({ sessionId, action: 'resume' })}><HugeiconsIcon icon={PlayIcon} size={12} />{t('session.queue.resume')}</Button></>}
    </div>}
    {error && <div className="pending-warning" role="alert">{friendlyError(error, t)}<Button size="xs" variant="ghost" disabled={locked} onClick={() => void act({ sessionId, action: 'get' })}>{t('session.retry')}</Button></div>}
    {uncertain && <p className="pending-warning" role="status">{t('session.queue.uncertainHint')}</p>}
    {!collapsed && messages.length > 0 && <ol className="pending-list" {...reorder.listProps}>
      {messages.map(message => {
        const submitting = queue?.submittingId === message.id
        const editing = queue?.editingIds?.includes(message.id)
        const unknown = uncertain && (queue?.dispatchingId === message.id || message.steer?.state === 'unconfirmed')
        const rowLocked = locked || submitting || editing
        const sendLabel = unknown ? 'session.queue.resend' : running ? 'session.queue.steerNow' : 'session.queue.sendNow'
        const handle = reorder.handleProps(message.id)
        const quotes = messageQuotes(message)
        // 只从手柄开始排序，避免整行 draggable 抢走正文选区；行仍负责落点和键盘排序。
        return <li key={message.id} className="pending-item" tabIndex={0} {...reorder.itemProps(message.id)} {...handle} draggable={false} onDragStart={event => {
          if (event.target instanceof Element && event.target.closest('.pending-grip')) handle.onDragStart(event)
        }}>
          <ListDropIndicator placement={reorder.placement(message.id)} />
          <span className="pending-grip" draggable={handle.draggable} title={t('session.queue.reorderHint')} aria-hidden="true">{submitting ? <Spinner className="size-3" /> : <HugeiconsIcon icon={DragDropVerticalIcon} size={13} />}</span>
          <div className="pending-content">
            <PendingText text={message.text} />
            {(quotes.length > 0 || message.attachments.length > 0) && <div className="pending-files composer-attachments attachment-grid">
              {quotes.map((quote, index) => <div key={'quote:' + index}><MessageQuoteCard compact quote={quote} onViewSource={onViewQuoteSource} /></div>)}
              {message.attachments.map(file => file.fileSelection
                ? <FileSelectionCard key={file.path} selection={file.fileSelection} onOpenSnapshot={onOpenWorkspaceFile && (() => onOpenWorkspaceFile(file.path, { label: file.name, fileRef: file.fileRef, mode: 'content' }))} />
                : <span key={file.path} className="attachment-card" data-attachment-kind={file.browserAnnotation ? 'annotation' : file.isImage ? 'image' : 'file'} title={file.name}>
                {file.browserAnnotation
                  ? <BrowserAnnotationAttachment annotation={file.browserAnnotation} source={{ kind: 'workspace', sessionId, path: file.path, fileRef: file.fileRef }} />
                  : <><span className="attachment-card-preview">{file.isImage
                    ? <AttachmentImage variant="chip" source={{ kind: 'workspace', sessionId, path: file.path, fileRef: file.fileRef }} name={file.name}><FileTypeIcon path={file.name} size={16} variant="attachment" /></AttachmentImage>
                    : <FileTypeIcon path={file.name} size={16} variant="attachment" />}</span>
                    <span className="pending-file-name attachment-card-title"><bdi>{file.name}</bdi></span></>}
              </span>)}
            </div>}
            {(submitting || unknown) && <span className="pending-state" role="status">{t(submitting ? 'session.queue.submitting' : 'session.queue.uncertain')}</span>}
          </div>
          <div className="pending-actions">
            {editing ? <span className="pending-state" role="status">{t('session.queue.editing')}</span> : <>
            <Button className="pending-secondary-action" variant="ghost" size="icon-xs" disabled={rowLocked || Boolean(unknown)} aria-label={t('session.queue.edit')} title={t('session.queue.edit')} onClick={() => onEdit(message)}><HugeiconsIcon icon={Edit02Icon} size={13} /></Button>
            <Button className="pending-secondary-action" variant="ghost" size="icon-xs" disabled={rowLocked} aria-label={t('session.queue.remove')} title={t('session.queue.remove')} onClick={() => void act({ sessionId, action: 'remove', id: message.id })}><HugeiconsIcon icon={Cancel01Icon} size={13} /></Button>
            <Button className="pending-send-now" variant="ghost" size="icon-xs" disabled={locked || Boolean(queue?.submittingId)} aria-label={t(sendLabel)} title={t(unknown ? 'session.queue.resend' : running ? 'session.queue.steerNowHint' : 'session.queue.sendNow')} onClick={() => void act({ sessionId, action: 'sendNow', id: message.id })}><HugeiconsIcon icon={ArrowUpRight01Icon} size={14} /></Button>
            </>}
          </div>
        </li>
      })}
    </ol>}
  </section>
}

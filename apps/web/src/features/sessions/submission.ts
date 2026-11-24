/**
 * [INPUT]: 依赖完整的单段/多段消息引用快照、注入的会话读写、历史加载与入队入口，以及附件、画布选区和持久操作服务与未确认引用输入恢复。
 * [OUTPUT]: 提供 createSessionSender；普通发送前确保区间已到最新，未协商的远程设计拒绝发送，获准设计使用明确选区，远程普通任务不查询本机画布；记录本地提交和上传进度，空闲直发在本地提交时即请求贴底和气泡入场。本轮运行中、上一条仍在提交或队列有积压时只进待发送列表，不创建对话气泡或改变阅读位置。
 * [POS]: 会话发送编排；store 注入状态边界。贴底请求由转录消费，不随入队完成清除。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { FileAttachment } from '@monkeyai/host-bridge'
import { messageQuotes, messageQuoteFields } from '@monkeyai/protocol'
import type { MessageQuote, SourceSelection, CanvasNodeReference, QueueInputAttachment, SessionQueueRequest } from '@monkeyai/protocol'
import { clientOperations } from '@/services/acp/operations'
import type { CreationRecovery } from '@/services/acp/operation-storage'
import { queueAttachments, type AttachmentUploadProgress } from '@/services/acp/uploads'
import { designCall, remoteDesignAvailable } from '@/services/design'
import { windowTarget } from '@/services/host'
import { ErrorCode } from '@monkeyai/protocol'
import { isDesignExecutor } from './session-status'
import type { LocalSubmission, SessionView } from './types'

interface Options {
  epoch(): number
  current(epoch: number): boolean
  view(id: string): SessionView | undefined
  patch(id: string, update: (view: SessionView) => SessionView): void
  latest(id: string): Promise<void>
  queue(request: SessionQueueRequest, options?: { onUpload?: (progress: AttachmentUploadProgress) => void; recovery?: CreationRecovery }): Promise<void>
}

function waitsForQueue(view: SessionView) {
  return view.status === 'running' || Boolean(view.queue?.submittingId || view.queue?.dispatchingId || view.queue?.messages.length)
}

/** 回显只接替已有气泡，不再触发动画或滚动；若实际排队则撤下直发预览。 */
export function reconcileSendArrival(view: SessionView): SessionView {
  const intent = view.pendingArrival
  if (!intent) return view
  const recorded = view.messages.find(m => m.role === 'user' && m.queueMessageId === intent.id)
  if (recorded && recorded.origin?.type !== 'steer' && view.newerCursor === null) return { ...view, pendingArrival: undefined }
  const item = view.queue?.messages.find(m => m.id === intent.id)
  if (recorded || view.newerCursor !== null || (item && (item.steer || view.queue?.submittingId !== intent.id))) return { ...view, pendingArrival: undefined, messageArrival: undefined }
  return view
}

export function createSessionSender(options: Options) {
  return async (id: string, text: string, attachments: FileAttachment[] = [], canvasNodes: CanvasNodeReference[] = [], messageId?: string, quote?: MessageQuote | MessageQuote[], fileSelections?: SourceSelection[]): Promise<void> => {
    const current = options.epoch()
    const view = options.view(id)
    if ((!view || !waitsForQueue(view)) && (view?.newerCursor !== null || view?.loading)) await options.latest(id)
    if (!options.current(current)) throw new Error('Account changed')
    const latest = options.view(id)
    if (!latest) throw new Error('Session not found')
    const remote = windowTarget()?.transport === 'relay'
    if (remote && !remoteDesignAvailable() && isDesignExecutor(latest)) throw new Error(ErrorCode.remoteHostUnsupported)
    if (latest.historyError) throw new Error(latest.historyError)
    const queueId = messageId ?? crypto.randomUUID()
    // 提交位可能比 running 通知先到；这时新输入也不是新一轮。
    const queued = waitsForQueue(latest)
    const quotes = Array.isArray(quote) ? quote : quote ? [quote] : []
    const quoteData = messageQuoteFields(quotes)
    const submission: LocalSubmission = { id: queueId, text, ...(fileSelections?.length ? { fileSelections } : {}), ...quoteData, attachments: attachments.map(file => ({ name: file.name, uri: file.uri, ...(file.fileRef ? { fileRef: file.fileRef } : {}), ...(file.browserAnnotation ? { browserAnnotation: file.browserAnnotation } : {}) })) }
    options.patch(id, v => {
      if (queued || v.initializing) return { ...v, sending: true, submission }
      const arrival = { id: queueId, first: v.olderCursor === null && !v.messages.some(message => message.role === 'user') }
      return { ...v, sending: true, submission, pendingArrival: arrival, messageArrival: arrival,
        scrollTarget: { messageId: null, token: (v.scrollTarget?.token ?? 0) + 1 } }
    })
    const onUpload = (upload: AttachmentUploadProgress) => { if (options.current(current)) options.patch(id, v => v.submission?.id === queueId ? { ...v, submission: { ...v.submission, upload } } : v) }
    try {
      // 画布图片沿用设计能力的文件引用，节点 ID 让消息里的画布节点对上附件。
      const selected = (!remote || remoteDesignAvailable()) && options.view(id)?.design && canvasNodes.length ? await designCall<QueueInputAttachment[]>('canvas_selected_sources', { sessionId: id, nodeIds: canvasNodes.map(node => node.id) }) : []
      await options.queue({ sessionId: id, action: 'add', id: queueId, text, ...(fileSelections?.length ? { fileSelections } : {}), attachments: [...queueAttachments(attachments), ...selected], ...(canvasNodes.length ? { canvasNodes } : {}), ...quoteData, sendIfIdle: true }, { onUpload, ...(messageQuotes(quoteData).length ? { recovery: { text, attachments, messageId: queueId, ...quoteData } } : {}) })
      if (options.current(current)) await clientOperations.acknowledgeCreation(id)
    } catch (error) {
      if (options.current(current)) options.patch(id, v => v.pendingArrival?.id === queueId ? { ...v, pendingArrival: undefined, messageArrival: undefined } : v)
      throw error
    } finally {
      if (options.current(current)) options.patch(id, v => ({ ...v, sending: false, submission: v.submission?.id === queueId ? undefined : v.submission }))
    }
  }
}

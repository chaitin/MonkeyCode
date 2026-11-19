/**
 * [INPUT]: 依赖完整的单段/多段消息引用快照、注入的会话读写、历史加载与入队入口，以及附件、画布选区和持久操作服务与未确认引用输入恢复。
 * [OUTPUT]: 提供 createSessionSender；普通发送前确保区间已到最新，未协商的远程设计拒绝发送，获准设计使用明确选区，远程普通任务不查询本机画布；记录本地提交、上传进度、一次贴底与气泡入场请求。本轮运行中只进待发送列表，不创建对话气泡或改变阅读位置。
 * [POS]: 会话发送编排；store 注入状态边界。贴底请求由转录消费，不随入队完成清除。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { FileAttachment } from '@monkeyai/host-bridge'
import { messageQuotes, messageQuoteFields } from '@monkeyai/protocol'
import type { MessageQuote, CanvasNodeReference, QueueInputAttachment, SessionQueueRequest } from '@monkeyai/protocol'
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

export function createSessionSender(options: Options) {
  return async (id: string, text: string, attachments: FileAttachment[] = [], canvasNodes: CanvasNodeReference[] = [], messageId?: string, quote?: MessageQuote | MessageQuote[]): Promise<void> => {
    const current = options.epoch()
    const view = options.view(id)
    if (view?.status !== 'running' && (view?.newerCursor !== null || view?.loading)) await options.latest(id)
    if (!options.current(current)) throw new Error('Account changed')
    const latest = options.view(id)
    if (!latest) throw new Error('Session not found')
    const remote = windowTarget()?.transport === 'relay'
    if (remote && !remoteDesignAvailable() && isDesignExecutor(latest)) throw new Error(ErrorCode.remoteHostUnsupported)
    if (latest.historyError) throw new Error(latest.historyError)
    const queueId = messageId ?? crypto.randomUUID()
    // 本轮运行中消息只入队；即使这是第一条排队消息，也不能先闪出对话气泡。
    const queued = latest.status === 'running'
    const quotes = Array.isArray(quote) ? quote : quote ? [quote] : []
    const quoteData = messageQuoteFields(quotes)
    const submission: LocalSubmission = { id: queueId, text, ...quoteData, attachments: attachments.map(file => ({ name: file.name, uri: file.uri, ...(file.fileRef ? { fileRef: file.fileRef } : {}), ...(file.browserAnnotation ? { browserAnnotation: file.browserAnnotation } : {}) })) }
    options.patch(id, v => ({ ...v, sending: true, ...(queued ? {} : {
      submission,
      scrollTarget: { messageId: null, token: (v.scrollTarget?.token ?? 0) + 1 },
      messageArrival: { id: queueId, first: v.olderCursor === null && !v.messages.some(message => message.role === 'user') },
    }) }))
    const onUpload = (upload: AttachmentUploadProgress) => { if (options.current(current)) options.patch(id, v => v.submission?.id === queueId ? { ...v, submission: { ...v.submission, upload } } : v) }
    try {
      // 画布图片沿用设计能力的文件引用，节点 ID 让消息里的画布节点对上附件。
      const selected = (!remote || remoteDesignAvailable()) && options.view(id)?.design && canvasNodes.length ? await designCall<QueueInputAttachment[]>('canvas_selected_sources', { sessionId: id, nodeIds: canvasNodes.map(node => node.id) }) : []
      await options.queue({ sessionId: id, action: 'add', id: queueId, text, attachments: [...queueAttachments(attachments), ...selected], ...(canvasNodes.length ? { canvasNodes } : {}), ...quoteData, sendIfIdle: true }, { onUpload, ...(messageQuotes(quoteData).length ? { recovery: { text, attachments, messageId: queueId, ...quoteData } } : {}) })
      if (options.current(current)) await clientOperations.acknowledgeCreation(id)
    } finally {
      if (options.current(current)) options.patch(id, v => ({ ...v, sending: false, submission: v.submission?.id === queueId ? undefined : v.submission }))
    }
  }
}

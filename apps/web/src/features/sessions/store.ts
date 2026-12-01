/**
 * [INPUT]: 依赖可确认的草稿写入口、稳定消息定位、按数量检查单段/多段引用能力门禁、宿主能力、窗口目标、ACP、会话列表同步、持久操作、有界历史回放、会话投影、发送编排和能力服务。
 * [OUTPUT]: 合并独立交付通知，历史与重连不补展示；创建回执先交给页面，首条消息确认前保留初始化门禁；提供独立于显示区间的历史搜索读取、正文、工具及带内容的小结变更订阅与按需定位、连接、会话视图、输入提交、配置操作与同任务专家切换，列表摘要保留已确认专家，远程设计按连接协商准入，设计状态按修订单调更新；未知切换结果只恢复身份，不重发用户输入；发送编排记录本地提交、贴底与一次性气泡入场请求，媒体选择仅采用确认回执和状态投影，审批返回持久提交状态。 通过真实引擎控制目标，失败后只读校准而不自动重放。 重连从列表恢复目标收尾等待，账号重置清理通知修订。
 * [POS]: 未缓存会话读取前沿用摘要身份，等待与失败保留画布布局。会话功能的编排层；远程输入先记录，远程断线保留执行状态，本机断线清除两类后台运行标记，界面消费确认后清理恢复记录；新建请求遵循宿主设计能力开关。
 * 搜索菜单仅递增本会话的唤起请求，不持久化或联动工具布局。
 * 历史、补读和实时通知共用任务修订；无修订的操作回执只更新发起时的任务记录。
 * 排队添加或更新批注前核对执行设备的能力，向界面返回稳定的失败原因。
 * 问答保存接收每题输入时的语言，回复沿用用户原文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import i18next from 'i18next'
import { toast } from 'sonner'
import { messageQuotes } from '@monkeyai/protocol'
import type { SessionGoalRequest, SessionGoalResult, DraftBook, SessionCompactResult, SessionHistoryPage, SessionToolSummaryNotification, SessionMessageNotification, SessionOutline, SessionStateNotification, SessionDeleteOptions, SessionsDeleteResult, SessionTaskResponse, SessionInfo, ModelThinking, NewSessionOptions, SessionQueueRequest, SessionQueueResponse, DesignTaskSelection, DesignTaskState, DesignCatalog, DesignCatalogItem, DesignCatalogRequest, DesignResourceRef } from '@monkeyai/protocol'
import type { FileAttachment, SessionNotificationScope } from '@monkeyai/host-bridge'
import type { SessionNotification, NewSessionResponse } from '@agentclientprotocol/sdk'
import { connect, methods, setHandlers, supportsBrowserAnnotations, supportsFileSelections, supportsMessageQuotes, type Answer } from '@/services/acp'
import { requestWithRecovery, confirmChatFork, acknowledgeOperation, recoverOperation, cancelWithRecovery, clientOperations } from '@/services/acp/operations'
import type { CreationRecovery } from '@/services/acp/operation-storage'
import { clientUploads, type AttachmentUploadProgress } from '@/services/acp/uploads'
import { clientSessionReads } from '@/services/acp/session-reads'
import { clientInteractionReads } from '@/services/acp/interaction-reads'
import type { SessionQueueReceipt } from '@monkeyai/protocol'
import { createQueueReader } from './queue-reader'
import { createStreamingUpdates } from './streaming-updates'
import { createHistoryRefresh } from './history-refresh'
import { deliveryPresentations } from './delivery-presentation'
import type { SessionDeliveryNotification } from '@monkeyai/protocol'
import { createStateReader } from './state-reader'
import { createStateEvents } from './state-events'
import { createSessionList } from './session-list'
import type { SessionStateDetails } from '@monkeyai/protocol'
import { HistoryBuffers, HISTORY_READ_ATTEMPTS } from './history-buffer'
import { latestGoal, ErrorCode } from '@monkeyai/protocol'
import { host, windowTarget } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { notifyError } from '@/shared/notify-error'
import { createSessionConfigurator } from './configuration'
import { createSessionSender, reconcileSendArrival } from './submission'
import { useSessionCreations } from './creation'
import { createAttention, hasRunningAgents } from './attention'
import { runningTaskCounts } from './session-status'
import { createConnection, RECONNECT_BASE_MS, RECONNECT_MAX_MS, reconnectDelay } from './connection'
import { sessionsHooks } from './hooks'
import { createInteractions } from './interactions'
import { applyDelivery, applyMessage, applyPage, applyState, applyToolProgress, applyToolSummary, applyUpdate, defaultIds, emptyView, replayable, summaryFromPage, summaryFromUpdate } from './transcript'
import { clearDrafts, flushDrafts, forgetSessionDrafts, hydrateDrafts, setDraftWriter } from './drafts'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { designCall, remoteDesignAvailable } from '@/services/design'
import { designFromPayload } from '@/entities/design-canvas/design-state'
import { publishGeneratedMedia } from './media-preview'
import type { HistoryLoad, SessionNotice, SessionStatus, SessionSummary, SessionView } from './types'

export type { SessionNotice, SessionStatus, SessionSummary, SessionView, ViewMessage, ViewToolCall, PermissionAsk, QuestionAsk } from './types'
export { RECONNECT_BASE_MS, RECONNECT_MAX_MS, reconnectDelay }

interface SessionsState {
  forkChat(source: string, answer: string, destination: 'shared' | 'worktree', operationId: string, onPrepared?: (id: string) => void): Promise<string>
  ready: boolean
  connectError: string | null
  /** 下一次自动重连的时间戳；没有排期时为 null */
  reconnectAt: number | null
  sessions: SessionSummary[]
  views: Record<string, SessionView>
  attention: Record<string, SessionNotice>
  notifications: SessionNotice[]
  notificationScope: SessionNotificationScope | null
  /** 弹窗里正在看的子会话；null 表示没打开 */
  subagent: string | null
  /** 页头的子代理列表是否展开 */
  subagentList: boolean
  takeNotifications(): SessionNotice[]
  /** 只看本窗口的未读标记：打开会话、点系统通知都走它，不通知别的端。 */
  acknowledge(id: string): void
  /**
   * 真的读完了这一轮：把「看过了」报给运行时，别的端据此不再标未读。
   *
   * 由会话正文在「已到最新一页 + 已滚到底 + 这一轮已结束」时调用，
   * 不用"打开了页面"当判据——停在历史中间、或任务还在跑，都不算读完。
   */
  markRead(id: string): void
  /** 其他端已读之后的本地收尾；列表合并与状态通知共用。 */
  applyReadAt(id: string, readAt: string | null | undefined): void
  init(scope?: SessionNotificationScope): Promise<void>
  /** 用户手动重试：清掉退避计时，立刻重连 */
  retryConnect(): Promise<void>
  reset(): void
  /** 关掉工具小结开关时收掉还挂在屏幕上的进度条；运行时那边已经不再下发了 */
  clearToolProgress(): void
  refresh(force?: boolean): Promise<void>
  open(id: string, enterLatest?: boolean): Promise<void>
  readSteps(id: string, messageId: string): Promise<void>
  /** 往前拼一页更早的消息；已到开头或正在加载时什么都不做 */
  loadOlder(id: string): Promise<void>
  /** 往后拼一页更新的消息；已到最新或正在加载时什么都不做 */
  loadNewer(id: string): Promise<void>
  /** 丢掉已加载区间，回到最新页 */
  showLatest(id: string): Promise<void>
  /** 跳到某一轮：从大纲条目的游标往后读一页作为新的区间；cursor 为 null 表示最新页 */
  showTurn(id: string, cursor: string | null): Promise<void>
  /** 让消息流滚到某条消息；不在已加载区间里就先按游标换区间，滚动由消息流完成后清掉目标 */
  revealMessage(id: string, messageId: string, cursor: string | null, options?: { byId?: boolean; offset?: number; direction?: 'older' | 'newer'; search?: Omit<NonNullable<SessionView['searchMatch']>, 'messageId'> }): void
  openSearch(id: string): void
  clearSearchMatch(id: string): void
  readSearchPage(id: string, cursor: string | null): Promise<SessionHistoryPage>
  /** 仅通知搜索缓存补读，不把新消息加载进当前阅读区间。 */
  watchSearch(id: string, changed: (eventSeq: number, summary?: SessionToolSummaryNotification) => void): () => void
  clearScrollTarget(id: string): void
  clearMessageArrival(id: string, queueId: string): void
  /** 加载整个会话的用户轮次；失败保留上一次的列表 */
  loadOutline(id: string): Promise<void>
  /** 宿主启用设计时，设计选择使用完整 profile，普通任务使用媒体 profile。 */
  create(cwd: string, text: string, options?: NewSessionOptions & { design?: DesignTaskSelection }, attachments?: FileAttachment[], onCreated?: (id: string) => void): Promise<string>
  send: ReturnType<typeof createSessionSender>
  queue(request: SessionQueueRequest, options?: { onUpload?: (progress: AttachmentUploadProgress) => void; recovery?: CreationRecovery }): Promise<void>
  goalAction(id: string, action: SessionGoalRequest['action'], objective?: string): Promise<void>
  cancel(id: string): Promise<void>
  answer(id: string, optionId: string): void | Promise<void>
  answerQuestion(id: string, answers: Answer[], inputLanguages?: readonly string[]): Promise<void>
  dismissQuestion(id: string): void
  setExpert(id: string, expertId: string): Promise<void>
  recoverExpert(id: string): Promise<void>
  setMode(id: string, mode: string): Promise<void>
  setModel(id: string, model: string, thinking?: ModelThinking | null): Promise<void>
  setThinking(id: string, thinking: ModelThinking | null): Promise<void>
  setMediaModels(id: string, models: { image?: string | null; video?: string | null }): Promise<void>
  /** 手动压缩上下文；会话运行中会被运行时拒绝。返回 undefined 表示连接已更换 */
  compact(id: string): Promise<SessionCompactResult | undefined>
  /** 空标题表示恢复自动标题 */
  rename(id: string, title: string): Promise<void>
  /** 置顶或取消置顶；先改列表再写回运行时，失败回滚 */
  setPinned(id: string, pinned: boolean): Promise<void>
  /** 归档或取消归档；归档同时取消置顶 */
  setArchived(id: string, archived: boolean): Promise<void>
  designStyleDecision(id: string, decision: 'selected' | 'skipped', styleRef?: DesignResourceRef): Promise<void>
  designSystemSet(id: string, designSystemRef?: DesignResourceRef): Promise<void>
  /** 设计能力推来的设计状态（别的窗口做了风格选择） */
  applyDesign(id: string, design: DesignTaskState): void
  /** 重新向设计能力要一次设计状态：通知流断过，断开期间的变化没推过来 */
  reloadDesign(id: string): void
  designCatalog(params?: DesignCatalogRequest): Promise<DesignCatalog>
  designCatalogDetail(id: string): Promise<DesignCatalogItem>
  /** 删除一个会话；普通对话的工作区默认保留，`deleteWorkspace` 为真时一起删 */
  remove(id: string, options?: SessionDeleteOptions): Promise<void>
  /** 批量删除；返回运行时的成功与失败清单，只移除成功的。连接已更换时为 undefined */
  removeMany(ids: string[], options?: SessionDeleteOptions): Promise<SessionsDeleteResult | undefined>
  /** 打开或关闭子会话弹窗 */
  showSubagent(id: string | null): void
  /** 展开或收起页头的子代理列表 */
  showSubagentList(open: boolean): void
  /** 后台命令：get 读实时输出，cancel 停止；答复里的任务状态并回视图。连接已更换时为 undefined */
  taskAction(id: string, taskId: string, action: 'get' | 'cancel'): Promise<SessionTaskResponse | undefined>
}

// 限制首次挂载的 Markdown 数量；完整历史仍通过游标向前、向后分页读取。
const HISTORY_PAGE_SIZE = 20
/** 除当前会话外最多保留这么多个投影，按最近打开顺序淘汰；淘汰的会话再次打开时重新分页加载 */
export const MAX_INACTIVE_VIEWS = 6

export const useSessions = create<SessionsState>((set, get) => {
  const historyBuffers = new HistoryBuffers()
  const historyLoads = new Map<string, { mode: HistoryLoad; promise: Promise<void> }>()
  const searchWatchers = new Map<string, Set<(eventSeq: number, summary?: SessionToolSummaryNotification) => void>>()
  const searchChanged = (id: string, eventSeq: number, summary?: SessionToolSummaryNotification) => { for (const changed of searchWatchers.get(id) ?? []) changed(eventSeq, summary) }
  // 立即发送的消息进入对话后定位过去。插入本轮的消息等待期间已固定在消息流末尾，读入时正值新一段输出，
  // 定位会解除贴底并把它顶到视口上沿，画面跳一下且不再跟随输出，所以不定位。
  const revealQueued = new Set<string>()
  const isSteer = (origin: unknown) => (origin as { type?: unknown } | undefined)?.type === 'steer'
  const streaming = createStreamingUpdates((id, updates) => {
    set(state => {
      const view = state.views[id]
      if (!view) return state
      const next = updates.reduce((current, update) => applyUpdate(current, update, defaultIds), view)
      return next === view ? state : { views: { ...state.views, [id]: next } }
    })
  })
  const flushStreaming = streaming.flush, clearStreaming = streaming.clear
  /** 最近打开的会话，越靠后越新 */
  const recentViews: string[] = []
  const patchView = (id: string, fn: (v: SessionView) => SessionView) => {
    // 工具、用户消息、状态和历史快照不能越过尚未显示的文本。
    flushStreaming(id)
    set((s) => {
      const v = s.views[id]
      if (!v) return s
      const next = reconcileSendArrival(fn(v))
      return next === v ? s : { views: { ...s.views, [id]: next } }
    })
  }
  const connection = createConnection({ setReconnectAt: (at) => set({ reconnectAt: at }), retry: () => void get().init() })
  /*
    列表每次合并都要再看一眼 readAt：别的端在我们开着的时候看过了，
    这里只有整份列表回来才会发现，因此必须在合入口顺手收掉提醒。
  */
  const list = createSessionList({
    get: () => get().sessions,
    set: sessions => {
      set({ sessions })
      for (const s of sessions) if (s.readAt) applyReadAt(s.id, s.readAt)
    },
    connection,
  })
  const patchSummary = list.patch
  const historyRefresh = createHistoryRefresh({
    visible: id => Boolean(get().views[id]), latest: id => get().views[id]?.newerCursor === null,
    revision: id => get().views[id]?.historySeq,
    mark: id => patchView(id, view => ({ ...view, newMessages: true })), wait: id => historyLoads.get(id)?.promise,
    load: async id => { await loadHistory(id, 'refresh', null); const view = get().views[id]; return view && !view.historyError ? view.historySeq ?? null : null },
  })
  const queueReader = createQueueReader({
    load: async sessionId => {
      const current = connection.epoch(), agent = await connect()
      if (!connection.current(current)) throw new Error('Account changed')
      return clientSessionReads.request<SessionQueueResponse>(agent, '_monkeyai/session/queue', { sessionId, action: 'get' })
    },
    apply: snapshot => onSessionState({ ...snapshot, state: {}, finish: false }),
    failed: (id, error) => patchView(id, view => ({ ...view, queueError: errorMessage(error) })),
  })
  const stateReader = createStateReader({
    enabled: id => Boolean(get().views[id]) && clientSessionReads.stateAvailable(),
    load: async id => {
      const current = connection.epoch(), agent = await connect()
      if (!connection.current(current)) throw new Error('Account changed')
      return clientSessionReads.request<SessionStateDetails>(agent, '_monkeyai/session/state/get', { sessionId: id })
    },
    apply: value => { onSessionState(value, true); patchView(value.sessionId, view => ({ ...view, stateError: undefined })) },
    failed: (id, error) => patchView(id, view => ({ ...view, stateError: errorMessage(error) })),
  })
  const attention = createAttention({ get, set, nextId: defaultIds.nextId, cancelInteractions: (id) => interactions.cancelAll(id) })
  const setStatus = (id: string, status: SessionStatus) => {
    patchView(id, (v) => ({ ...v, status }))
    patchSummary(id, { status, updatedAt: new Date().toISOString() })
    attention.trackStatus(id, status, { agentsRunning: hasRunningAgents(get().views[id]), goal: get().views[id]?.goal })
  }
  const ensureView = (id: string) => {
    if (get().views[id]) return
    const summary = get().sessions.find((session) => session.id === id)
    set((state) => ({ views: { ...state.views, [id]: { ...emptyView(id, summary?.cwd ?? ''), ...summary } } }))
  }
  const interactions = createInteractions({ views: () => get().views, patchView, ensureView, setStatus, syncRequest: attention.syncRequest, nextId: defaultIds.nextId,
    prepareQuestionAnswer: request => get().views[request.sessionId]?.design
      ? useDesignCanvas.getState().prepareProductionQuestion(request.sessionId, request.questions)
      : undefined,
    readInteraction: (reference, signal) => clientInteractionReads.read(reference, signal),
    submitAnswer: async request => {
      const agent = await connect()
      const result = await requestWithRecovery(agent, '_monkeyai/session/interaction/answer', { ...request })
      await acknowledgeOperation(result)
    },
    failed: error => notifyError(error),
  })

  const touchView = (id: string) => {
    const index = recentViews.indexOf(id)
    if (index >= 0) recentViews.splice(index, 1)
    recentViews.push(id)
  }
  const forgetView = (id: string) => {
    historyRefresh.forget(id)
    searchWatchers.delete(id)
    stateReader.forget(id)
    queueReader.forget(id)
    const index = recentViews.indexOf(id)
    if (index >= 0) recentViews.splice(index, 1)
  }
  /** 当前会话之外只保留最近的几个投影；等用户处理或正在加载的不动。子会话的投影跟着父会话走：父会话还在就留着，父会话被淘汰或不在就一起丢 */
  const pruneViews = (current: string) => {
    touchView(current)
    const keep = new Set(recentViews.slice(-(MAX_INACTIVE_VIEWS + 1)))
    const views = Object.values(get().views)
    const evicted = views.filter((v) => !v.parent && !keep.has(v.id) && !v.ask && !v.question && !v.loading).map((v) => v.id)
    const gone = new Set(evicted)
    for (const v of views) if (v.parent && !v.loading && (gone.has(v.parent.sessionId) || !get().views[v.parent.sessionId])) evicted.push(v.id)
    if (!evicted.length) return
    for (const id of evicted) forgetView(id)
    set((st) => {
      const views = { ...st.views }
      for (const id of evicted) delete views[id]
      return { views }
    })
  }

  const onUpdate = (notification: SessionNotification) => {
    const accepted = stateReader.update(notification)
    if (!accepted) return
    notification = accepted
    const { sessionId, update, _meta } = notification
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update' || (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'user_message_chunk') && update.content.type === 'text') searchChanged(sessionId, typeof _meta?.eventSeq === 'number' ? _meta.eventSeq : 0)
    if (update.sessionUpdate === 'tool_call_update' && (update.status === 'completed' || update.status === 'failed')) sessionsHooks.onActivitySettled()
    if (historyLoads.get(sessionId)?.mode !== 'older') historyBuffers.get(sessionId)?.push({ type: 'update', value: notification, seq: typeof _meta?.eventSeq === 'number' ? _meta.eventSeq : 0 })
    if ((update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') && update.content.type === 'text' && !_meta?.files && !_meta?.messageFiles) {
      if (!get().views[sessionId]) return
      streaming.push(notification)
      return
    }
    patchView(sessionId, (v) => applyUpdate(v, notification, defaultIds))
    publishGeneratedMedia(sessionId, update)
    const summary = summaryFromUpdate(notification)
    if (summary) patchSummary(sessionId, summary)
    if (notification.update.sessionUpdate === 'user_message_chunk' && typeof _meta?.queueMessageId === 'string' && typeof _meta.messageId === 'string' && revealQueued.delete(sessionId + ':' + _meta.queueMessageId) && !isSteer(_meta.messageOrigin)) get().revealMessage(sessionId, _meta.messageId, null)
  }

  const onDelivery = (notification: SessionDeliveryNotification, replay = false) => {
    const { sessionId, eventSeq } = notification
    if (!replay && historyLoads.get(sessionId)?.mode !== 'older') historyBuffers.get(sessionId)?.push({ type: 'delivery', value: notification, seq: eventSeq })
    patchView(sessionId, view => applyDelivery(view, notification))
    if (replay) return
    const epoch = connection.epoch()
    void deliveryPresentations.present(notification).then(async result => {
      if (!result || !connection.current(epoch)) return
      const agent = await connect()
      if (connection.current(epoch)) await agent.request('_monkeyai/session/delivery/result', { sessionId, deliveryId: notification.delivery.id, ...result })
    }).catch(() => {})
  }

  const onMessage = (notification: SessionMessageNotification) => {
    const { sessionId, message, eventSeq } = notification
    searchChanged(sessionId, eventSeq)
    if (historyLoads.get(sessionId)?.mode !== 'older') historyBuffers.get(sessionId)?.push({ type: 'message', value: notification, seq: eventSeq })
    patchView(sessionId, view => applyMessage(view, notification))
    if (message.queueMessageId && revealQueued.delete(sessionId + ':' + message.queueMessageId) && !isSteer(message.origin)) get().revealMessage(sessionId, message.id, null)
  }

  const stateEvents = createStateEvents({
    view: id => get().views[id], summary: id => get().sessions.find(item => item.id === id),
    add: list.ensure, patchView, patchSummary, attention, readDetails: stateReader.notice,
    buffer: value => historyBuffers.get(value.sessionId)?.push({ type: 'state', value, seq: value.eventSeq }),
    queue: (id, seq) => { void queueReader.read(id, seq).catch(() => {}) },
    refresh: id => { void loadHistory(id, 'refresh', null) },
  })
  /**
   * 其他端已经看过这一轮：把本窗口对应的未读提醒收掉。
   *
   * 判据是 readAt 不早于会话最后的活动时刻——只有"看过最新一轮"才算数，
   * 早些时候看过的旧轮次不该压掉之后新产生的完成提醒。
   * 正在等用户处理的请求不属于已读范围，不能被别的端顺手清掉。
   */
  const applyReadAt = (id: string, readAt: string | null | undefined) => {
    if (!readAt) return
    const at = Date.parse(readAt)
    if (!Number.isFinite(at)) return
    /*
      只在"这条已读确实覆盖了最新一轮"时收掉提醒。
      拿不到活动时间（列表还没刷到这条、刚点进去）时不拦——服务端盖章的 readAt
      本来就只前进，宁可少标一个未读，也不要留一颗假红点。
    */
    const summary = get().sessions.find((s) => s.id === id)
    const updated = Date.parse(summary?.updatedAt ?? '')
    if (Number.isFinite(updated) && at < updated) return
    if (get().attention[id]?.kind === 'request') return
    attention.clear(id)
  }

  /**
   * 本窗口已经上报过已读的「任务 + 那一轮」。
   *
   * 必须带上修订：同一条任务后面还有新的轮次，那时要再报一次，否则第二次以后
   * 的完成通知永远传不到别的端。
   */
  const reportedReads = new Set<string>()
  /**
   * 告诉运行时「这条任务我看过了」。
   *
   * 只表达"看过"这件事，时刻由服务端盖章——多设备时钟不一致时，谁的 now 更大
   * 会变成竞态。失败静默：已读只是提示，不该影响读消息本身。
   */
  const reportRead = (id: string, revision: string) => {
    const key = id + '\n' + revision
    if (reportedReads.has(key)) return
    reportedReads.add(key)
    const current = connection.epoch()
    void connect()
      .then((agent) => {
        if (!connection.current(current)) { reportedReads.delete(key); return }
        return agent.request('_monkeyai/session/flags', { sessionId: id, read: true })
      })
      .catch(() => { reportedReads.delete(key) })
  }

  const onSessionState = (notification: SessionStateNotification, replay = false) => {
    stateEvents(notification, replay)
    if (!replay && notification.finish) searchChanged(notification.sessionId, notification.eventSeq)
    if (!replay && notification.state.readAt !== undefined) applyReadAt(notification.sessionId, notification.state.readAt)
  }

  /** 置顶与归档：列表先按乐观值更新，运行时答复后以它为准，失败恢复原值 */
  const setFlags = async (id: string, request: { pinned?: boolean; archived?: boolean }, optimistic: Partial<SessionSummary>) => {
    const current = connection.epoch()
    const previous = get().sessions.find((s) => s.id === id)
    patchSummary(id, optimistic)
    try {
      const agent = await connect()
      if (!connection.current(current)) return
      const r = await agent.request<{ pinned: boolean; archivedAt: string | null }>('_monkeyai/session/flags', { sessionId: id, ...request })
      if (connection.current(current)) patchSummary(id, { pinned: r.pinned || undefined, archivedAt: r.archivedAt ?? undefined })
    } catch (error) {
      if (connection.current(current) && previous) patchSummary(id, { pinned: previous.pinned, archivedAt: previous.archivedAt })
      throw error
    }
  }

  /** 会话已从本机删除（本客户端或其它客户端删的）：清掉投影、提醒、草稿、缓冲和列表项 */
  const dropSessions = (ids: string[]) => {
    const gone = new Set(ids)
    if (!gone.size) return
    for (const id of gone) {
      interactions.cancelAll(id)
      attention.active.delete(id)
      stateEvents.forget(id)
      attention.clear(id)
      forgetView(id)
      forgetSessionDrafts(id)
      historyBuffers.delete(id)
      historyLoads.delete(id)
      streaming.forget(id)
    }
    list.remove(gone)
    set((st) => ({ views: Object.fromEntries(Object.entries(st.views).filter(([id]) => !gone.has(id))), ...(st.subagent && gone.has(st.subagent) ? { subagent: null } : {}) }))
  }

  const onDisconnect = () => {
    deliveryPresentations.clear()
    const remote = windowTarget()?.transport === 'relay'
    for (const id of Object.keys(get().views)) interactions.cancelAll(id, true)
    streaming.flushAll()
    clearStreaming()
    connection.lost()
    setDraftWriter(null)
    list.clear()
    queueReader.clear()
    historyRefresh.clear()
    searchWatchers.clear()
    stateReader.clear()
    revealQueued.clear()
    historyBuffers.clear()
    historyLoads.clear()
    // 远程断线只失去观察能力，保留最近确认的执行状态；横幅说明状态等待同步。
    // 本机 runtime 退出继续沿用中断投影。
    if (!remote) for (const id of attention.active.keys()) attention.mark(id, 'interrupted')
    attention.active.clear()
    stateEvents.clear()
    sessionsHooks.onReset()
    set((st) => ({
      ready: false,
      connectError: null,
      attention: Object.fromEntries(Object.entries(st.attention).filter(([, notice]) => notice.kind !== 'request')),
      notifications: [],
      views: Object.fromEntries(
        Object.entries(st.views).map(([id, v]) => {
          return [id, { ...v, loading: null, sending: false, submission: undefined, pendingArrival: undefined, messageArrival: undefined, configuring: false, initializing: false, ask: null, question: null, queueSeq: undefined, historySeq: undefined, toolProgress: undefined, tasksDeferred: remote ? v.tasksDeferred : undefined, status: !remote && v.status === 'running' ? 'interrupted' : v.status, tasks: !remote && v.tasks?.some(task => task.status === 'running') ? v.tasks.map(task => task.status === 'running' ? { ...task, status: 'stopped' as const } : task) : v.tasks }]
        }),
      ),
      sessions: remote ? st.sessions : st.sessions.map(session => {
        if (session.status !== 'running' && !session.agentsRunning && !session.processesRunning) return session
        const status = session.status === 'running' ? 'interrupted' : session.status
        return { ...session, status, agentsRunning: false, processesRunning: false }
      }),
    }))
  }

  setHandlers({
    onDelivery,
    onUpdate,
    onMessage,
    onHistoryChanged: change => {
      historyRefresh.changed(change)
      searchChanged(change.sessionId, change.eventSeq)
      if (change.messageId && change.queueMessageId && revealQueued.delete(change.sessionId + ':' + change.queueMessageId) && !change.steer) get().revealMessage(change.sessionId, change.messageId, null)
    },
    onSessionState,
    onSessionDeleted: (sessionId) => dropSessions([sessionId]),
    onPermission: interactions.onPermission,
    onQuestion: interactions.onQuestion,
    onInteractionRequest: interactions.onReference,
    onRequestCancelled: interactions.onRequestCancelled,
    onToolProgress: (progress) => patchView(progress.sessionId, (v) => applyToolProgress(v, progress)),
    onToolSummary: (summary) => { patchView(summary.sessionId, (v) => applyToolSummary(v, summary)); searchChanged(summary.sessionId, 0, summary) },
    onDisconnect,
    onConfigChanged: () => sessionsHooks.onConfigChanged(),
    onResourcesChanged: (value) => sessionsHooks.onResourcesChanged(value),
    onSkillPackagesChanged: value => sessionsHooks.onSkillPackagesChanged(value),
  })

  /** 设计会话的风格选择等状态在设计能力那边：打开会话时要一次。不管结果如何，等待标记都要清掉，页面才会按手头的状态继续 */
  const refreshDesign = (id: string) => {
    if (windowTarget()?.transport === 'relay' && !remoteDesignAvailable()) { patchView(id, view => ({ ...view, designPending: false })); return }
    const current = connection.epoch()
    void designCall<DesignTaskState>('design_state', { sessionId: id }).then(design => {
      // 等应答期间用户已经在这个页面选过风格：那份选择比刚回来的旧状态新；连接换过代的应答不用
      if (connection.current(current)) get().applyDesign(id, design)
    }).catch(() => {}).finally(() => { if (get().views[id]) patchView(id, view => ({ ...view, designPending: false })) })
  }

  const configure = createSessionConfigurator({ connect, epoch: connection.epoch, current: connection.current,
    view: id => get().views[id], patch: patchView, refresh: id => loadHistory(id, 'refresh', null),
  })

  /**
   * 读一页历史并落进 view。单个会话同一时间只有一个历史请求：滚动触发的拼接在忙时直接放弃（哨兵还会再触发），
   * 换页、刷新和回到最新等前一个结束再做。只有会替换尾部的加载需要缓冲实时事件：往前拼接时区间仍在最新，实时事件直接落进 view。
   */
  const loadHistory = async (id: string, mode: HistoryLoad, cursor: string | null, readDirection?: 'older' | 'newer', messageId?: string, byId = false): Promise<void> => {
    const current = connection.epoch()
    const pending = historyLoads.get(id)
    if (pending) {
      if (mode === 'older' || mode === 'newer') return
      await pending.promise
      if (!connection.current(current) || !get().views[id]) return
      return loadHistory(id, mode, cursor, readDirection, messageId, byId)
    }
    const loading = { mode, promise: Promise.resolve() }
    const quoteNavigation = byId ? get().views[id]?.scrollTarget : undefined
    historyLoads.set(id, loading)
    // 未缓存的会话也沿用摘要中的画布身份，等待或读取失败不能退回普通任务布局。
    ensureView(id)
    set((st) => ({
      views: { ...st.views, [id]: { ...st.views[id], loading: mode, ...(byId ? { quoteSourceError: undefined } : { historyError: undefined }) } },
    }))
    // 加载期间到达的实时事件先缓冲，页面落地后只回放序号在页面之后的那些
    const buffer = historyBuffers.begin(id)
    loading.promise = (async () => {
      try {
        const agent = await connect()
        const direction = readDirection ?? (mode === 'older' || mode === 'newer' ? mode : mode === 'jump' ? 'newer' : undefined)
        for (let attempt = 0; attempt < HISTORY_READ_ATTEMPTS; attempt++) {
          const compact = !messageId && mode !== 'jump' && !get().views[id]?.searchMatch
          const reading = !get().views[id]?.messages.length && mode === 'latest' ? 'open' : 'page'
          const memory = get().views[id]?.readingMemory
          const expanded = Array.from(new Set([...(memory?.expanded ?? []), ...(memory?.tool?.openByMessage.keys() ?? [])])).slice(-100)
          const result = await clientSessionReads.request<SessionHistoryPage | { readingPreview: NonNullable<SessionView['readingPreview']> }>(agent, '_monkeyai/session/messages', {
            sessionId: id,
            limit: HISTORY_PAGE_SIZE,
            ...(compact && (reading === 'open' || get().views[id]?.readingSupported) ? { _meta: { reading, ...(expanded.length ? { expanded } : {}) } } : {}),
            ...(byId && messageId ? { messageId } : { ...(cursor ? { cursor } : {}), ...(direction ? { direction } : {}) }),
          })
          if (!connection.current(current) || historyBuffers.get(id) !== buffer || !get().views[id]) return
          let page: SessionHistoryPage
          if ('readingPreview' in result) {
            patchView(id, v => ({ ...v, readingPreview: result.readingPreview }))
            page = await clientSessionReads.request<SessionHistoryPage>(agent, '_monkeyai/session/messages', { sessionId: id, limit: HISTORY_PAGE_SIZE, _meta: { reading: 'tail' } })
          } else page = result
          if (byId && messageId && !page.messages.some(message => message.id === messageId)) throw new Error('Source message not found')
          // 最新页可能因新消息而前移；选中旧结果时继续向前读，找到目标后才替换显示区间。
          const visited = new Set<string>()
          while (!byId && messageId && !page.messages.some(message => message.id === messageId)) {
            if (!connection.current(current) || !get().views[id] || historyBuffers.get(id) !== buffer) return
            if (page.olderCursor === null || visited.has(page.olderCursor)) throw new Error(i18next.t('session.search.unavailable'))
            visited.add(page.olderCursor)
            page = await clientSessionReads.request<SessionHistoryPage>(agent, '_monkeyai/session/messages', { sessionId: id, limit: HISTORY_PAGE_SIZE, cursor: page.olderCursor, direction: 'older' })
          }
          if (!connection.current(current) || !get().views[id] || historyBuffers.get(id) !== buffer) return
          if (!buffer.coveredBy(page.eventSeq)) { if (attempt + 1 < HISTORY_READ_ATTEMPTS) continue; throw new Error(ErrorCode.historySyncOverflow) }
          const buffered = buffer.events()
          const includeTasks = stateEvents.acceptTasks(id, page.eventSeq, true)
          patchView(id, (v) => applyPage(v, page, mode, buffered, includeTasks))
          stateReader.cover(id, page.eventSeq)
          patchSummary(id, summaryFromPage(page, includeTasks))
          historyBuffers.delete(id)
          historyLoads.delete(id)
          for (const event of replayable(buffered, page.eventSeq)) {
            if (event.type === 'update') onUpdate(event.value)
            else if (event.type === 'message') onMessage(event.value)
            else if (event.type === 'delivery') onDelivery(event.value, true)
            else onSessionState(event.value, true)
          }
          flushStreaming(id)
          // 会话页打开过大纲的，历史每变一次就同步刷新，新一轮的条目才会带上运行时的 id 和游标
          if (get().views[id]?.outline) void loadOutline(id)
          return
        }
      } catch (error) {
        if (connection.current(current)) patchView(id, (v) => ({ ...v, loading: null, ...(byId ? { quoteSourceError: v.scrollTarget === quoteNavigation ? i18next.t('quote.sourceUnavailable') : v.quoteSourceError } : { historyError: (error as Error).message }) }))
      } finally {
        if (historyBuffers.get(id) === buffer) historyBuffers.delete(id)
        if (historyLoads.get(id) === loading) historyLoads.delete(id)
      }
    })()
    await loading.promise
  }

  const loadOutline = async (id: string) => {
    const current = connection.epoch()
    try {
      const agent = await connect()
      if (!connection.current(current) || !get().views[id]) return
      const outline = await agent.request<SessionOutline>('_monkeyai/session/outline', { sessionId: id })
      if (!connection.current(current) || !Array.isArray(outline?.entries)) return
      patchView(id, (v) => ({ ...v, outline: outline.entries }))
    } catch {
      // 大纲是辅助导航：拿不到就保留上一次的列表，历史页照常可用
    }
  }

  return {
    ready: false,
    connectError: null,
    reconnectAt: null,
    sessions: [],
    views: {},
    attention: {},
    notifications: [],
    notificationScope: null,
    subagent: null,
    subagentList: false,
    takeNotifications: () => {
      const notifications = get().notifications
      if (notifications.length) set({ notifications: [] })
      return notifications
    },
    acknowledge: (id) => {
      if (get().attention[id]?.kind === 'request') return
      attention.clear(id)
    },
    markRead: (id) => {
      // 用最后活动时刻当修订：同一轮重复上报合并，新一轮结束后能再报一次
      reportRead(id, get().sessions.find((s) => s.id === id)?.updatedAt ?? '')
    },
    /** 别的端已读：同步消息摘要并收起本窗口提醒；由列表合并与状态通知共用。 */
    applyReadAt,

    init: async (scope) => {
      if (scope) set({ notificationScope: scope })
      const current = connection.epoch()
      try {
        const agent = await connect()
        if (!connection.current(current)) return
        connection.established()
        set({ ready: true, connectError: null, reconnectAt: null })
        // 设计资源媒体来自运行时才知道的来源：把 origin 交给宿主注入 CSP，页面本身不再写静态放行。
        void agent.request<{ respub: { base_url: string } | null; monkeyai: { base_url: string } }>('_monkeyai/design/resources/config', {})
          .then((config) => {
            const origins = [config.respub?.base_url, config.monkeyai.base_url]
              .flatMap((value) => { try { return value ? [new URL(value).origin] : [] } catch { return [] } })
            return window.monkeyai?.setDesignMediaOrigins?.(origins)
          })
          .catch(() => {})
        // 草稿存在运行时的 profile 里。写入口每次连上都要换成新连接的；
        // 只有挂载新账号（带 scope）时才读回来填缓存，重连时缓存里可能有更新的内容，不能被盘上的旧值盖掉。
        setDraftWriter((target, draft) => {
          if (draft?.fileSelections?.length && !supportsFileSelections()) return false
          if (draft?.files.some(file => file.browserAnnotation) && !supportsBrowserAnnotations()) return false
          const quotes = messageQuotes(draft)
          if (quotes.length && !supportsMessageQuotes(quotes.length, quotes.some(q => q.attachments?.length))) return false
          return agent.request('_monkeyai/draft/set', { target, draft })
        })
        flushDrafts()
        // 读失败不影响会话本身，最多这次看不到上次没发完的字
        if (scope) {
          await agent
            .request<DraftBook>('_monkeyai/drafts', {})
            .then((book) => { if (connection.current(current)) hydrateDrafts(scope.accountId, book) })
            .catch(() => {})
        }
        await get().refresh()
      } catch (err) {
        if (!connection.current(current)) return
        // 宿主在运行时反复崩溃后会以 runtime_failed 拒绝连接并在约一分钟后恢复，照常按退避重试即可
        set({ ready: false, connectError: errorMessage(err) })
        connection.failed()
      }
    },

    retryConnect: async () => {
      connection.resetBackoff()
      await get().init()
    },

    reset: () => {
      for (const id of Object.keys(get().views)) interactions.cancelAll(id, true)
      clearStreaming()
      // 断开之前先把没写完的草稿送出去：请求已经进了端口就会送达，之后再关不影响
      flushDrafts()
      connection.dispose()
      list.clear()
      queueReader.clear()
      historyRefresh.clear()
      searchWatchers.clear()
      stateReader.clear()
      setDraftWriter(null)
      revealQueued.clear()
      // 账号切换或删除：上一个账号的文字不能留在内存里。盘上的不动，切回来会重新读出来
      clearDrafts()
      useSessionCreations.setState({ entries: {} })
      historyBuffers.clear()
      historyLoads.clear()
      recentViews.length = 0
      attention.active.clear()
      stateEvents.clear()
      // 换账号或重连后要能重新上报：不清的话同一个 id 会被旧记录永久挡住
      reportedReads.clear()
      deliveryPresentations.clear()
      sessionsHooks.onReset()
      useDesignCanvas.getState().reset()
      set({ ready: false, connectError: null, reconnectAt: null, sessions: [], views: {}, attention: {}, notifications: [], notificationScope: null, subagent: null, subagentList: false })
    },

    clearToolProgress: () =>
      set((st) =>
        Object.values(st.views).some((v) => v.toolProgress)
          ? { views: Object.fromEntries(Object.entries(st.views).map(([id, v]) => [id, v.toolProgress ? { ...v, toolProgress: undefined } : v])) }
          : st,
      ),

    refresh: async (force = false) => {
      await list.refresh(force)
      for (const session of get().sessions) {
        if (session.parent) continue
        attention.restore(session.id, session.status, { agentsRunning: session.agentsRunning, goal: session.goalSummary })
      }
    },

    open: async (id, enterLatest = false) => {
      const view = get().views[id]
      // 切入主会话默认读最新页；原地重连和明确的消息定位仍保留历史区间。
      // 区间在最新的用最新页刷新尾部，没有区间的拉最新页
      const pending = Boolean(view?.ask || view?.question)
      if (view && view.newerCursor !== null && view.messages.length && !pending && (!enterLatest || view.scrollTarget?.messageId != null)) {
        if (!view.parent) pruneViews(id)
        return
      }
      await loadHistory(id, view?.messages.length && view.newerCursor === null ? 'refresh' : 'latest', null)
      // 子会话不算“最近打开”，不参与淘汰顺序；它的投影跟着父会话走
      const loaded = get().views[id]
      if (loaded?.design) refreshDesign(id)
      if (loaded && !loaded.parent) pruneViews(id)
    },
    readSteps: async (id, messageId) => {
      const epoch = connection.epoch(), original = get().views[id]?.messages.find(m => m.id === messageId)
      if (!original?.deferredSteps) return
      const agent = await connect()
      if (!connection.current(epoch)) return
      const page = await clientSessionReads.request<SessionHistoryPage>(agent, '_monkeyai/session/messages', { sessionId: id, messageId, limit: 2, _meta: { reading: 'steps' } })
      if (!connection.current(epoch)) return
      const message = page.messages.find(m => m.id === messageId)
      if (!message || message.deferredSteps) throw new Error(ErrorCode.sessionReadFailed)
      patchView(id, v => !v.messages.some(m => m.id === messageId && m.deferredSteps && (m.lastUpdate?.eventSeq ?? 0) <= page.eventSeq) ? v : ({ ...v,
        messages: v.messages.map(m => m.id === messageId ? { ...m, parts: message.parts, deferredSteps: undefined } : m),
        toolCalls: { ...page.toolCalls, ...v.toolCalls },
      }))
    },
    loadOlder: async (id) => {
      const view = get().views[id]
      if (view && view.olderCursor !== null && !view.loading) await loadHistory(id, 'older', view.olderCursor)
    },
    loadNewer: async (id) => {
      const view = get().views[id]
      if (view && view.newerCursor !== null && !view.loading) await loadHistory(id, 'newer', view.newerCursor)
    },
    showLatest: (id) => loadHistory(id, 'latest', null),
    showTurn: (id, cursor) => loadHistory(id, cursor === null ? 'latest' : 'jump', cursor),
    revealMessage: (id, messageId, cursor, options) => {
      const view = get().views[id]
      if (!view) return
      patchView(id, (v) => ({ ...v, ...(options?.byId ? { quoteSourceError: undefined } : {}), searchMatch: options?.search ? { messageId, ...options.search } : undefined, scrollTarget: { messageId, token: (v.scrollTarget?.token ?? 0) + 1, ...(options?.offset !== undefined ? { offset: options.offset } : {}) } }))
      if (!view.messages.some((m) => m.id === messageId && !m.deferredSteps && !(options?.search?.tool && view.toolCalls[options.search.tool.toolCallId]?.deferredDetail))) void loadHistory(id, options?.byId || options?.search ? 'jump' : cursor === null ? 'latest' : 'jump', cursor, options?.direction, options?.byId || options?.search ? messageId : undefined, options?.byId)
    },
    openSearch: id => patchView(id, view => ({ ...view, searchRequest: (view.searchRequest ?? 0) + 1 })),
    clearSearchMatch: id => patchView(id, view => view.searchMatch ? { ...view, searchMatch: undefined } : view),
    watchSearch: (id, changed) => {
      let watchers = searchWatchers.get(id)
      if (!watchers) { watchers = new Set(); searchWatchers.set(id, watchers) }
      watchers.add(changed)
      return () => { watchers.delete(changed); if (!watchers.size && searchWatchers.get(id) === watchers) searchWatchers.delete(id) }
    },
    readSearchPage: async (id, cursor) => {
      const current = connection.epoch()
      const agent = await connect()
      const page = await clientSessionReads.request<SessionHistoryPage>(agent, '_monkeyai/session/messages', { sessionId: id, limit: HISTORY_PAGE_SIZE, direction: 'older', ...(cursor ? { cursor } : {}) })
      if (!connection.current(current)) throw new Error(ErrorCode.deviceTargetChanged)
      return page
    },
    clearScrollTarget: (id) => patchView(id, (v) => (v.scrollTarget ? { ...v, scrollTarget: undefined } : v)),
    clearMessageArrival: (id, queueId) => patchView(id, view => view.messageArrival?.id === queueId ? { ...view, messageArrival: undefined } : view),
    loadOutline,

    designStyleDecision: async (id, decision, styleRef) => {
      const design = await designCall<DesignTaskState>('design_style_decision', { sessionId: id, decision, expectedStateRevision: get().views[id]?.design?.revision, ...(styleRef ? { styleRef } : {}) })
      get().applyDesign(id, design)
    },
    designSystemSet: async (id, designSystemRef) => {
      const design = await designCall<DesignTaskState>('design_system_set', { sessionId: id, expectedStateRevision: get().views[id]?.design?.revision, ...(designSystemRef ? { designSystemRef } : {}) })
      get().applyDesign(id, design)
    },
    applyDesign: (id, design) => {
      if (get().views[id]) patchView(id, view => {
        if (view.design?.revision !== undefined && (design.revision ?? 0) < view.design.revision) return view
        const selected = design.revision === undefined && view.design?.styleDecision && !design.styleDecision ? { ...design, styleDecision: view.design.styleDecision, styleRef: view.design.styleRef } : design
        return { ...view, design: selected, designPending: false }
      })
    },
    reloadDesign: (id) => { if (get().views[id]?.design) refreshDesign(id) },
    designCatalog: (params = {}) => designCall<DesignCatalog>('design_catalog', { ...params }),
    designCatalogDetail: id => designCall<DesignCatalogItem>('design_catalog_detail', { id }),

    forkChat: async (source, answer, destination, operationId, onPrepared) => {
      const epoch = connection.epoch()
      const agent = await connect()
      if (!connection.current(epoch)) throw new Error('Account changed')
      const result = onPrepared ? await requestWithRecovery<NewSessionResponse>(agent, methods.agent.session.new, { cwd: '', mcpServers: [], _meta: { operationId, chatFork: { source, answer, destination } } }, undefined, onPrepared) : await confirmChatFork<NewSessionResponse>(agent, operationId)
      if (!connection.current(epoch)) throw new Error('Account changed')
      const meta = result._meta as { cwd?: string; projectId?: string; title?: string; createdAt?: string; updatedAt?: string; isDefaultWorkspace?: boolean; expertId?: string } | undefined
      const original = destination === 'shared' ? get().sessions.find(s => s.id === source) : undefined
      const now = new Date().toISOString()
      list.ensure({ id: result.sessionId, cwd: meta?.cwd ?? original?.cwd ?? '', projectId: meta?.projectId ?? original?.projectId,
        title: meta?.title ?? '', status: 'idle', createdAt: meta?.createdAt ?? now, updatedAt: meta?.updatedAt ?? now,
        isDefaultWorkspace: meta?.isDefaultWorkspace, expertId: meta?.expertId })
      await acknowledgeOperation(result)
      if (!connection.current(epoch)) throw new Error('Account changed')
      return result.sessionId
    },
    create: async (cwd, text, options = {}, attachments = [], onCreated) => {
      if ((options.design || options.profile === 'monkeyai-design') && windowTarget()?.transport === 'relay' && !remoteDesignAvailable()) throw new Error(ErrorCode.remoteHostUnsupported)
      const current = connection.epoch()
      const agent = await connect()
      if (!connection.current(current)) throw new Error('Account changed')
      // 关闭设计的宿主不点名该能力；普通任务只点名媒体 profile，使生图可用但不加载画布和设计专家。
      // 普通任务标 required:false：设计能力不在线时照常建会话，只是没有生图工具。
      const { design: selection, goal: startGoal, ...rest } = options
      if (startGoal && attachments.length) throw new Error(i18next.t('goal.noAttachments'))
      const designPayload = selection ? { ...selection } : { profile: 'media', required: false }
      const capabilities = host.features?.design === false ? undefined : { design: designPayload }
      const recovery = { text: startGoal ? '/goal ' + text : text, attachments, messageId: crypto.randomUUID() }
      const r = await requestWithRecovery<NewSessionResponse>(agent, methods.agent.session.new, { cwd, mcpServers: [], _meta: { ...rest, capabilities } }, recovery)
      if (!connection.current(current)) throw new Error('Account changed')
      const id = r.sessionId
      const meta = (r._meta ?? {}) as { goal?: SessionGoalResult['goal']; goalModeAvailable?: boolean; cwd?: string; isDefaultWorkspace?: boolean; model?: string; expertId?: string; thinking?: ModelThinking | null; projectId?: string; mediaImageModelId?: string; mediaVideoModelId?: string; capabilities?: Record<string, Record<string, unknown>>; skippedCapabilities?: string[] }
      // 可选能力（普通任务点名 design 只为生图）不在线时运行时会如实回报，别让用户以为生图能用
      if (meta.skippedCapabilities?.includes('design')) toast.warning(i18next.t('capabilities.designSkipped'))
      const workspace = meta.cwd ?? cwd
      const design = designFromPayload(meta.capabilities?.design, id)
      set((st) => ({
        views: {
          ...st.views,
          [id]: st.views[id] ?? {
            ...emptyView(id, workspace),
            initializing: true,
            goal: meta.goal, goalModeAvailable: meta.goalModeAvailable,
            isDefaultWorkspace: meta.isDefaultWorkspace,
            projectId: meta.projectId,
            model: meta.model,
            mediaImageModelId: meta.mediaImageModelId, mediaVideoModelId: meta.mediaVideoModelId,
            expertId: meta.expertId,
            thinking: meta.thinking ?? null,
            design,
            mode: r.modes?.currentModeId ?? 'auto',
          },
        },
      }))
      list.ensure({
        id, cwd: workspace, isDefaultWorkspace: meta.isDefaultWorkspace, projectId: meta.projectId, expertId: meta.expertId,
        title: (text || attachments[0]?.name || '').slice(0, 60), status: 'created',
        // 先填建立时间，按创建时间排序的项目才不会把新任务放到最后。
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        ...(design ? { design } : {}),
      })
      pruneViews(id)
      try {
        const submission = startGoal ? get().goalAction(id, 'create', text) : get().send(id, text, attachments, [], recovery.messageId)
        onCreated?.(id)
        await submission
        if (!connection.current(current)) throw new Error('Account changed')
        await acknowledgeOperation(r)
        return id
      } catch (error) { await recoverOperation(r); throw error }
      finally { if (connection.current(current)) patchView(id, view => ({ ...view, initializing: false })) }
    },

    send: createSessionSender({
      epoch: connection.epoch, current: connection.current, view: id => get().views[id], patch: patchView,
      latest: id => loadHistory(id, 'latest', null), queue: (request, options) => get().queue(request, options),
    }),

    queue: async (request, options) => {
      const current = connection.epoch()
      ensureView(request.sessionId)
      const revealKey = request.action === 'sendNow' ? request.sessionId + ':' + request.id : undefined
      if (revealKey) revealQueued.add(revealKey)
      try {
        const agent = await connect()
        if (!connection.current(current)) throw new Error('Account changed')
        if (request.action === 'add' || request.action === 'update') {
          if (request.attachments?.some(file => file.browserAnnotation) && !supportsBrowserAnnotations()) throw new Error('annotation_runtime_unsupported')
          if (request.action === 'add' && request.fileSelections?.length && !supportsFileSelections()) throw new Error(i18next.t('fileSelection.unavailable'))
          const count = 'quotes' in request ? Math.max(2, request.quotes?.length ?? 0) : messageQuotes(request).length
          if (messageQuotes(request).some(q => q.attachments?.length) && !supportsMessageQuotes(1, true)) throw new Error(i18next.t('quote.filesUnavailable'))
          if (('quote' in request || 'quotes' in request) && !supportsMessageQuotes(count)) throw new Error(i18next.t(count > 1 ? 'quote.multipleUnavailable' : 'quote.unavailable'))
        } else if (request.action === 'sendNow' || request.action === 'resume') {
          const messages = get().views[request.sessionId]?.queue?.messages ?? []
          if (messages.some(message => messageQuotes(message).length && !supportsMessageQuotes(messageQuotes(message).length, messageQuotes(message).some(q => q.attachments?.length)) && (request.action === 'resume' || message.id === request.id))) throw new Error(i18next.t('quote.unavailable'))
        }
        const prepared = await clientUploads.prepare(agent, request, options?.onUpload)
        if (!connection.current(current)) throw new Error('Account changed')
        const response = await requestWithRecovery<SessionQueueResponse | SessionQueueReceipt>(agent, '_monkeyai/session/queue', prepared, options?.recovery)
        if (!connection.current(current)) {
          if ('editId' in request) throw new Error('Connection changed')
          return
        }
        if (response && 'queueChanged' in response) {
          // 写入已经确认；后续只读失败不能让用户误以为发送失败而重发。
          try { await queueReader.read(request.sessionId, response.eventSeq) } catch (error) { if (request.action === 'get') throw error }
        } else if (response?.queue) patchView(request.sessionId, view => applyState(view, { ...response, state: {}, finish: false }))
        if (!connection.current(current)) return
        await acknowledgeOperation(response)
        void clientUploads.acknowledge(prepared)
      } catch (error) {
        if (revealKey) revealQueued.delete(revealKey)
        if (connection.current(current) && request.action === 'get') patchView(request.sessionId, view => ({ ...view, queueError: errorMessage(error) }))
        throw error
      }
    },

    goalAction: async (id, action, objective) => {
      const epoch = connection.epoch()
      const view = get().views[id]
      const goal = view?.goal
      const agent = await connect()
      if (!connection.current(epoch)) throw new Error('Account changed')
      const request: SessionGoalRequest = { sessionId: id, action, ...(objective !== undefined ? { objective } : {}),
        ...(action !== 'get' ? { requestId: crypto.randomUUID() } : {}),
        ...(action !== 'create' && action !== 'get' && goal ? { expectedGoalId: goal.goal_id, expectedGeneration: goal.generation } : {}),
      }
      const apply = (result: SessionGoalResult) => {
        if (connection.current(epoch)) patchView(id, current => {
          if (!result.goal && current.goal !== goal) return current
          return { ...current, goal: latestGoal(current.goal, result.goal) }
        })
      }
      try {
        apply(await agent.request('_monkeyai/session/goal', request) as SessionGoalResult)
      } catch (error) {
        // 失败可能只是回执丢失；读回实际状态，不重复执行创建或修改。
        if (action !== 'get' && connection.current(epoch)) {
          try { apply(await agent.request('_monkeyai/session/goal', { sessionId: id, action: 'get' }) as SessionGoalResult) } catch { /* 原错误仍交给界面。 */ }
        }
        throw error
      }
    },

    cancel: async (id) => {
      const current = connection.epoch(), view = get().views[id]
      const target = view?.executionId ? { executionId: view.executionId } : view?.queue?.preparationId ? { preparationId: view.queue.preparationId } : undefined
      const agent = await connect()
      if (!connection.current(current)) throw new Error('Account changed')
      await cancelWithRecovery(agent, id, target)
    },

    answer: interactions.answer,
    answerQuestion: interactions.answerQuestion,
    dismissQuestion: interactions.dismissQuestion,

    recoverExpert: async id => {
      const current = connection.epoch()
      patchView(id, view => ({ ...view, configuring: true }))
      try {
        const agent = await connect()
        if (!connection.current(current)) return
        await agent.request(methods.agent.session.load, { sessionId: id, cwd: get().views[id]?.cwd ?? '', mcpServers: [] })
        if (connection.current(current)) await loadHistory(id, 'refresh', null)
      } finally {
        if (connection.current(current)) patchView(id, view => ({ ...view, configuring: false }))
      }
    },

    setExpert: async (id, expertId) => {
      if (expertId === 'monkeyai-design' && windowTarget()?.transport === 'relay' && !remoteDesignAvailable()) throw new Error(ErrorCode.remoteHostUnsupported)
      const result = await configure<{ expertId: string }>(id, '_monkeyai/session/expert/set', { sessionId: id, expertId })
      if (result) {
        patchView(id, view => ({ ...view, expertId: result.expertId }))
        patchSummary(id, { expertId: result.expertId, configurationRevision: get().views[id]?.configurationRevision })
      }
    },

    setMode: async (id, mode) => {
      const result = await configure(id, methods.agent.session.setMode, { sessionId: id, modeId: mode })
      if (result) patchView(id, (v) => ({ ...v, mode }))
    },

    setModel: async (id, model, thinking) => {
      const r = await configure<{ model: string; thinking: ModelThinking | null; contextWindow: number | null }>(id, '_monkeyai/session/model/set', {
        sessionId: id,
        model,
        ...(thinking === undefined ? {} : { thinking }),
      })
      if (!r) return
      patchView(id, (v) => ({ ...v, model: r.model, thinking: r.thinking, context: r.contextWindow ? { used: v.context?.used ?? 0, size: r.contextWindow } : v.context }))
    },

    setThinking: async (id, thinking) => {
      const r = await configure<{ thinking: ModelThinking | null }>(id, '_monkeyai/session/thinking/set', { sessionId: id, thinking })
      if (r) patchView(id, (v) => ({ ...v, thinking: r.thinking }))
    },

    setMediaModels: async (id, models) => {
      const result = await configure<Pick<SessionInfo, 'mediaImageModelId' | 'mediaVideoModelId'>>(id, '_monkeyai/session/media-models/set', { sessionId: id, ...models })
      if (result) patchView(id, v => ({ ...v, mediaImageModelId: result.mediaImageModelId, mediaVideoModelId: result.mediaVideoModelId }))
    },

    compact: async (id) => {
      const current = connection.epoch()
      patchView(id, (v) => ({ ...v, compacting: true }))
      try {
        const r = await configure<SessionCompactResult>(id, '_monkeyai/session/compact', { sessionId: id })
        if (r?.context) patchView(id, (v) => ({ ...v, context: { used: r.context!.used, size: r.context!.window } }))
        return r
      } finally {
        if (connection.current(current)) { patchView(id, (v) => ({ ...v, compacting: false })); sessionsHooks.onActivitySettled() }
      }
    },

    rename: async (id, title) => {
      const agent = await connect()
      const r = await agent.request<{ title: string; titleSource?: SessionSummary['titleSource'] }>('_monkeyai/session/rename', { sessionId: id, title })
      patchView(id, (v) => ({ ...v, title: r.title }))
      patchSummary(id, { title: r.title, titleSource: r.titleSource })
    },

    setPinned: (id, pinned) => setFlags(id, { pinned }, { pinned }),

    setArchived: (id, archived) => setFlags(id, { archived }, archived ? { archivedAt: new Date().toISOString(), pinned: undefined } : { archivedAt: undefined }),

    remove: async (id, options) => {
      const current = connection.epoch()
      const agent = await connect()
      if (!connection.current(current)) return
      // 工作区是否一起删是扩展字段，只在勾选时带上，走标准方法的 _meta
      const receipt = await requestWithRecovery(agent, methods.agent.session.delete, { sessionId: id, ...(options?.deleteWorkspace ? { _meta: { deleteWorkspace: true } } : {}) })
      if (connection.current(current)) { dropSessions([id]); await acknowledgeOperation(receipt) }
    },

    showSubagent: (id) => set({ subagent: id, ...(id ? { subagentList: false } : {}) }),
    showSubagentList: (open) => set({ subagentList: open }),

    taskAction: async (id, taskId, action) => {
      const current = connection.epoch()
      const agent = await connect()
      if (!connection.current(current)) return undefined
      const original = get().views[id]?.tasks.find(task => task.id === taskId)
      const r = await agent.request<SessionTaskResponse>('_monkeyai/session/task', { sessionId: id, taskId, action })
      const view = get().views[id]
      // 操作回执没有修订号。只合并到发请求时那条记录，较新的任务通知优先。
      if (connection.current(current) && r?.task?.id === taskId && original && view && !view.tasksDeferred && view.tasks.includes(original)) {
        const tasks = view.tasks.map(task => task === original ? { ...task, ...r.task } : task)
        patchView(id, v => ({ ...v, tasks }))
        if (original.status !== r.task.status) {
          const counts = runningTaskCounts(tasks)
          patchSummary(id, { agentsRunning: counts.agent > 0, processesRunning: counts.process > 0 })
        }
      }
      return r
    },

    removeMany: async (ids, options) => {
      const sessionIds = [...new Set(ids)]
      if (!sessionIds.length) return { deleted: [], failed: [] }
      const current = connection.epoch()
      const agent = await connect()
      if (!connection.current(current)) return undefined
      const result = await requestWithRecovery<SessionsDeleteResult>(agent, '_monkeyai/sessions/delete', { sessionIds, ...(options?.deleteWorkspace ? { deleteWorkspace: true } : {}) })
      if (!connection.current(current)) return undefined
      dropSessions(result.deleted)
      await acknowledgeOperation(result)
      return result
    },
  }
})

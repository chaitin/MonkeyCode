/**
 * [INPUT]: 依赖显式交付记录、单段/多段消息引用快照、会话协议、宿主通知、交互和工具视图类型。
 * [OUTPUT]: 定义仅供本机新发送播放的一次性气泡入场请求、新会话首条消息初始化状态、含命令与子代理独立运行标记及专家身份的前端会话摘要、专家切换未决状态、配置与媒体投影、本地提交、消息定位、含准确文字范围、工具字段位置与引用临时提示来源的搜索匹配或贴底请求及交互状态，区分回答已保存和回执待完成。 会话视图独立保存文件清单修订，防止旧状态与历史页回退文件记录。会话视图及创建选项包含目标状态。 列表保存独立于正文缓存的精简目标状态。
 * [POS]: 保留全会话任务名称与独立修订；会话功能的共享类型；执行标识来自目标运行时。
 * 搜索唤起请求与选中匹配分离，不保存面板打开状态。
 * SessionView 在任务清单补读期间保存运行摘要。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserAnnotation, MessageQuote, SessionGoalSummary, SessionGoal, StoredMessage, ModelThinking, SessionAgent, SessionFileChange, SessionInfo, SessionOutlineEntry, SessionParent, SessionQueueSnapshot, SessionTask, SessionUpdatePosition, DesignTaskState, DeviceFileRef } from '@monkeyai/protocol'
import type { SessionNotificationScope } from '@monkeyai/host-bridge'
import type { PermissionOption, PlanEntry, RequestPermissionResponse, ToolCallUpdate } from '@agentclientprotocol/sdk'
import type { QuestionCardAsk } from '@/shared/ui/QuestionCard'
import type { ToolSearchTarget } from '@/entities/tool-call/tool-search'
import type { ToolCallView } from '@/entities/tool-call/types'

// 会话数据的前端投影类型：store、reducer、页面共用。

export type SessionStatus = 'created' | 'running' | 'idle' | 'interrupted' | 'error'

export interface SessionNotice {
  id: string
  sessionId: string
  /** interrupted 保留临时记录供已读清理，不显示侧栏提醒或弹窗 */
  kind: 'success' | 'request' | 'error' | 'interrupted'
  request?: 'approval' | 'input'
  requestId?: string
  scope: SessionNotificationScope | null
  message?: string
}

export interface SessionSummary {
  scheduledSession?: boolean
  schedulePlanId?: string
  scheduleRunId?: string
  previousScheduleSession?: boolean
  /** 通知判断所需的目标状态；不依赖会话正文缓存。 */
  goalSummary?: SessionGoalSummary | null
  id: string
  projectId?: string
  cwd: string
  isDefaultWorkspace?: boolean
  title: string
  /** 标题来源；user 表示手动命名过，可恢复为自动标题 */
  titleSource?: SessionInfo['titleSource']
  status: SessionStatus
  /** 主轮次结束后仍在运行的后台子代理；未打开任务时也能展示运行标记。 */
  agentsRunning?: boolean
  /** 后台命令仍在运行；仅供展示。 */
  processesRunning?: boolean
  /** 建立时间；项目可以按它排任务。旧运行时不带这个字段，排序时按 0 处理 */
  createdAt?: string
  updatedAt: string
  /**
   * 最近一次有任意客户端看过这个任务最新一轮的时刻。
   *
   * 跨端共享：别处看过后侧栏的完成/出错提醒就该消除。旧运行时不给这个字段。
   */
  readAt?: string
  /** 置顶：侧栏排在最前 */
  pinned?: boolean
  /** 归档时间；有值表示收在侧栏底部的归档组里 */
  archivedAt?: string
  /** 子会话：由父会话的一次 Agent 调用发起，侧栏不列，父会话的任务面板和工具卡引用 */
  parent?: SessionParent
  agent?: SessionAgent
  /** 当前执行专家及其配置版本，供未打开的会话行展示。 */
  expertId?: string
  configurationRevision?: number
  /** 设计任务元数据；不代表当前执行专家。 */
  design?: DesignTaskState
  /** 侧栏卡片使用的首条用户输入；没有正文和附件时省略。 */
  card?: SessionInfo['card']
}

export type ViewToolCall = ToolCallView

export type ViewMessage = StoredMessage & {
  /** 已应用的正文位置；完整快照覆盖所在事件的全部更新。 */
  lastUpdate?: SessionUpdatePosition
  /** 来源状态独立更新，不能把同一事件里的正文增量也当作已处理。 */
  originSeq?: number
}

/** 正在进行的历史加载：latest/jump 替换整段区间，refresh 用最新页刷新尾部，older/newer 在两端拼接 */
export type HistoryLoad = 'latest' | 'refresh' | 'jump' | 'older' | 'newer'

/** 已加载的一页：两端的记录边界游标，以及第一条消息的 id（区间超长时按它整页丢弃） */
export interface LoadedPage {
  older: string | null
  newer: string | null
  firstId?: string
}

export interface PermissionAsk {
  id: string
  toolCall: ToolCallUpdate
  options: PermissionOption[]
  resolve: (r: RequestPermissionResponse) => void
  loading?: boolean
  error?: string
  retry?: () => void
}

export type QuestionAsk = QuestionCardAsk

/** 入队确认前的本地消息：正文与附件照用户所选显示，upload 只在远程目标上传附件时出现 */
export interface LocalSubmission {
  fileSelections?: import('@monkeyai/protocol').SourceSelection[]
  quote?: MessageQuote
  quotes?: MessageQuote[]
  id: string
  text: string
  attachments: { name: string; uri: string; fileRef?: DeviceFileRef; browserAnnotation?: BrowserAnnotation }[]
  upload?: { index: number; count: number; sent: number; total: number }
}

export interface ToolReadingPosition {
  openByMessage: Map<string, string[]>
  anchor?: { messageId: string; callId: string; offset: number; innerScroll: number }
}

export interface SessionView {
  // 只复用本会话的发送留白和正在看的调用，普通历史滚动仍从最新页打开。
  readingMemory?: { sessionId: string; expanded: Set<string>; sendSpaceId?: string; tool?: ToolReadingPosition; fullRecords?: Set<string> }
  readingSupported?: boolean
  readingPreview?: { id?: string; role: string; text: string }[]
  deliveries?: import('@monkeyai/protocol').SessionDelivery[]
  goal?: SessionGoal | null
  goalModeAvailable?: boolean
  id: string
  configurationRevision?: number
  /** 最新历史页的修订；用于合并控制通道的正文刷新通知。 */
  historySeq?: number
  stateError?: string
  executionId?: string | null
  projectId?: string
  cwd: string
  isDefaultWorkspace?: boolean
  title: string
  model?: string
  modelSwitches?: SessionInfo['modelSwitches']
  mediaImageModelId?: string
  mediaVideoModelId?: string
  expertId?: string
  pendingExpertSwitch?: boolean
  thinking: ModelThinking | null
  configuring: boolean
  /** 新会话的首条消息尚未提交完成；页面暂不开放第二次发送及配置变更。 */
  initializing?: boolean
  /** 正在手动压缩上下文；期间输入框显示进度并暂停发送 */
  compacting?: boolean
  mode: string
  status: SessionStatus
  parent?: SessionParent
  agent?: SessionAgent
  /** 本会话发起的后台命令和子代理 */
  tasks: SessionTask[]
  /** 最新任务清单需补读；此时旧清单不提供运行数量或操作入口。 */
  tasksDeferred?: Pick<SessionSummary, 'agentsRunning' | 'processesRunning'>
  /** 全会话名称独立于已加载消息；修订防止旧历史页覆盖新名称。 */
  taskSubjects?: Record<string, string>
  taskSubjectsSeq?: number
  messages: ViewMessage[]
  toolCalls: Record<string, ViewToolCall>
  plan: PlanEntry[]
  files: SessionFileChange[]
  filesSeq?: number
  context?: { used: number; size: number }
  ask: PermissionAsk | null
  question: QuestionAsk | null
  error?: string
  /** error 是否已作为 ErrorPart 出现在转录里；为真时不再另出横幅 */
  errorInTranscript?: boolean
  queue?: SessionQueueSnapshot
  queueSeq?: number
  queueError?: string
  /** 已加载区间往更早方向的游标；null 表示已到会话开头 */
  olderCursor: string | null
  /** 已加载区间往更新方向的游标；null 表示区间已到最新，实时增量直接进入 messages */
  newerCursor: string | null
  /** 已加载的页，从早到晚连续排列 */
  pages: LoadedPage[]
  loading: HistoryLoad | null
  quoteSourceError?: string
  historyError?: string
  /** 区间不在最新时，实时正文到达只记这个标记 */
  newMessages: boolean
  /** messageId 为 null 时恢复贴底，否则定位消息；视图消费后清除，token 区分连续请求。独立于短暂的发送状态。 */
  scrollTarget?: { messageId: string | null; token: number; offset?: number }
  /** 菜单唤起搜索的递增请求，仅在客户端内存中保留。 */
  searchRequest?: number
  /** 搜索结果保留命中，引用来源只作短暂定位提示；不把后台搜索的历史写入显示区间。 */
  searchMatch?: { messageId: string; query: string; occurrence: number; start: number; end: number; tool?: ToolSearchTarget; source?: 'quote' }
  /** 本客户端正在等待入队确认。 */
  sending: boolean
  /** 入队确认前本客户端正在发送的消息；远程目标先上传附件再入队，上传期间靠它在消息流里占位并显示进度 */
  submission?: LocalSubmission
  /** 本机空闲直发的预览身份，与一次性动画分开，直到队列改判或正式记录接手。 */
  pendingArrival?: { id: string; first: boolean }
  /** 本机新发送的气泡入场请求；按队列 ID 跨占位与历史交接，播放结束或离开页面后清除，不进持久历史。 */
  messageArrival?: { id: string; first: boolean }
  /** 本轮工具执行的进度快照：按更大的 sequence 原地替换，轮次结束即清除。瞬态，不进历史 */
  toolProgress?: { summary: string; sequence: number }
  /** 整个会话的用户轮次，供对话大纲使用；会话页打开后加载，之后每次历史页更新都刷新。未加载时为 undefined */
  outline?: SessionOutlineEntry[]
  design?: DesignTaskState
  /** 重新打开的设计会话：风格选择等状态还在向设计能力要，拿到之前别按负载里的旧状态问用户选风格 */
  designPending?: boolean
}

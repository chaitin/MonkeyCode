/**
 * [INPUT]: 依赖单段/多段消息引用快照、模型思考选项、会话资源偏好与完整设备文件身份。
 * [OUTPUT]: 历史携带可选交付列表，消息携带可选真实轮次；会话、消息、队列及 ACP 类型；文件通知的 fileChanges 只携带本次成功操作，历史与状态仍提供完整清单；携带可恢复的专家切换意图；文件引用验证保留状态、规范路径和设备身份；任务携带已确认的用户停止时间；压缩记录保留展示状态、触发阈值、目标用量及是否达标。 会话状态包含目标快照与目标能力。 错误记录通过可选 rawError 保留原始报错，兼容旧运行时。 未订阅正文的窗口通过 goalSummary 判断目标终态。 history_notice 独立保留非阻塞历史兼容提醒，不算正文或错误。
 * [POS]: 历史和状态通知携带可选的全会话任务名称映射；客户端与 runtime 共用的会话领域契约；执行状态由目标设备提供。
 * 任务摘要分别同步后台命令与子代理的运行状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserAnnotation } from './browser-annotations'

import type { ModelThinking } from './models'
import type { MessageQuote } from './message-quotes'
import type { SourceSelection } from './file-selection'
import type { DeviceFileRef } from './devices'
import type { ResourcePreferences, ResourcePreferenceChange } from './runtime-resources'
import type { ReferencedAttachment, UploadedAttachment } from './uploads'

import type { SessionGoal, SessionGoalSummary } from './goal'

export interface NewSessionOptions {
  /** 首条输入创建持续目标，而不是再发送一条普通消息。 */
  goal?: boolean
  projectId?: string
  profile?: string
  model?: string
  thinking?: ModelThinking | null
  mode?: SessionPermissionMode
  /** Choices made before the first message, applied to this session's defaults. */
  resourceChanges?: ResourcePreferenceChange[]
  /** 点名装进这个会话的能力及各自的负载（例如设计能力：{ design: { designType, templateRef, … } }）；普通对话省略 */
  capabilities?: Record<string, Record<string, unknown>>
  /** 建会话时就点名媒体模型；省略则该会话按目录第一个回落，之后可在输入框里改 */
  mediaModels?: { image?: string; video?: string }
}

export type SessionPermissionMode = 'auto' | 'default' | 'plan' | 'bypassPermissions'

export type SessionStatus = 'created' | 'running' | 'idle' | 'interrupted' | 'error'
export type ToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

/** 发送消息时固定下来的画布节点引用；标题是快照，不随画布后续修改而变化。 */
export interface CanvasNodeReference { id: string; title: string; nodeType: 'image' | 'html' | 'video' | 'audio' | 'text' | 'media-project' }

/** 已复制到会话工作区的附件；path 是工作区内的相对路径。 */
export interface QueuedAttachment { fileSelection?: SourceSelection; browserAnnotation?: BrowserAnnotation; name: string; path: string; isImage: boolean; canvasNodeId?: string; fileRef?: DeviceFileRef }
export interface QueuedMessage {
  id: string
  text: string
  attachments: QueuedAttachment[]
  canvasNodes?: CanvasNodeReference[]
  quote?: MessageQuote
  quotes?: MessageQuote[]
  /** 原生 steer 已提交，收到引擎的 user_message 后才移出；order 保留相同内容的提交顺序。 */
  steer?: { state: 'pending' | 'unconfirmed'; order: number }
}
export interface SessionQueue {
  paused: boolean
  messages: QueuedMessage[]
  /** 发往引擎之前落盘；没有对应在途操作时，表示发送结果待确认。 */
  dispatchingId?: string
}
export interface SessionQueueSnapshot extends SessionQueue {
  /** 仅用于展示当前正在准备或提交的条目，不落盘。 */
  submittingId?: string
  /** 本次普通输入准备的独立标识；发送确认后仍只定位该次执行。 */
  preparationId?: string
  /** 本次提交确实需要恢复会话或准备资源；普通续聊不显示准备状态，不落盘。 */
  preparing?: boolean
  /** 客户端正在做的准备步骤，不落盘。交出去之后不再填写。 */
  inputStage?: 'session' | 'skill' | 'files' | 'resources'
  /** 本次普通发送已记录的用户消息 ID；准备阶段为空，重试不复用上次的消息。 */
  submittingMessageId?: string
  /** 正在编辑的条目；到达队首后等待保存或取消，不写入队列文件。 */
  editingIds?: string[]
}
/** canvasNodeId：附件来自画布选区的哪个节点（界面经设计能力的 canvas_selected_sources 拿到） */
export interface QueueInputAttachment { browserAnnotation?: BrowserAnnotation; uri: string; name: string; canvasNodeId?: string; fileRef?: never; uploadId?: never }
export type SessionQueueRequest = { sessionId: string; _meta?: { operationId?: string } } & (
  | { action: 'get' }
  | { action: 'resume' }
  | { action: 'add'; id: string; text: string; fileSelections?: SourceSelection[]; attachments?: (QueueInputAttachment | UploadedAttachment | ReferencedAttachment)[]; canvasNodes?: CanvasNodeReference[]; quote?: MessageQuote; quotes?: MessageQuote[]; sendIfIdle?: boolean }
  | { action: 'beginEdit' | 'endEdit'; id: string; editId: string }
  | { action: 'update'; id: string; text: string; keepAttachments?: string[]; attachments?: (QueueInputAttachment | UploadedAttachment | ReferencedAttachment)[]; quote?: MessageQuote | null; quotes?: MessageQuote[]; editId?: string }
  | { action: 'move'; id: string; beforeId: string | null }
  | { action: 'remove' | 'sendNow'; id: string }
)
export interface SessionQueueResponse { sessionId: string; queue: SessionQueueSnapshot; eventSeq: number }
/** 协商 queueHTTP 后 ACP 只返回修订；完整队列使用数据通道只读查询。 */
export interface SessionQueueReceipt { sessionId: string; eventSeq: number; queueChanged: true }

/**
 * 成功的文件操作摘要，正文和修改内容仍保存在 replay 的工具记录里。
 * session/update 的 _meta.fileChanges 按路径合并到会话及 messageId 对应的回复，不替换完整清单。
 */
export interface SessionFileChange {
  path: string
  /** 远程响应由执行设备补充；路径只作展示，读取优先使用完整引用。 */
  fileRef?: DeviceFileRef
  operation: 'created' | 'updated' | 'deleted'
  toolCallId: string
  messageId: string
}

export interface SessionFilePreview {
  path: string
  kind: 'text' | 'html' | 'markdown' | 'image' | 'unavailable'
  content?: string
  imageUrl?: string
  reason?: 'missing' | 'too_large' | 'binary' | 'not_file'
  tool?: StoredToolCall
}

export interface WorkspaceFileEntry { name: string; path: string; kind: 'directory' | 'file' | 'symlink' }
export interface WorkspaceDirectory { path: string; entries: WorkspaceFileEntry[]; nextOffset: number | null }
export interface WorkspaceChange { path: string; previousPath?: string; operation: 'created' | 'updated' | 'deleted' | 'renamed' | 'conflict'; staged: boolean }
export interface WorkspaceChanges { git: boolean; files: WorkspaceChange[] }
export interface WorkspaceDiff { path: string; diff: string; truncated: boolean; untracked: boolean }

/** Bounded metadata lookup for chat references; all paths are resolved by the execution device. */
export interface WorkspaceResolveRequest { sessionId: string; paths: string[] }
export type WorkspaceReference = { input: string } & (
  | { status: 'resolved'; path: string; kind: 'file' | 'directory'; fileRef?: DeviceFileRef }
  | { status: 'missing' | 'outside' | 'denied' | 'invalid' | 'unsupported' | 'unavailable' }
)
export interface WorkspaceResolveResult { sessionId: string; items: WorkspaceReference[] }
export const WORKSPACE_REFERENCE_BATCH_MAX = 32
export const WORKSPACE_REFERENCE_PATH_MAX = 4096

/** `_monkeyai/workspace/search` 的参数：会话 id 或首页选好的文件夹二选一 */
export interface WorkspaceSearchRequest { sessionId?: string; cwd?: string; query: string; limit?: number }
/** path 是工作区相对的 POSIX 路径；目录不带末尾斜杠，由前端在补全时加 */
export interface WorkspaceSearchEntry { path: string; kind: 'file' | 'directory' }
/** indexed 是索引里的条目数；truncated 表示工作区太大，索引只覆盖了前一部分 */
export interface WorkspaceSearchResult { entries: WorkspaceSearchEntry[]; indexed: number; truncated: boolean }
export const WORKSPACE_SEARCH_QUERY_MAX = 256
export const WORKSPACE_SEARCH_LIMIT_DEFAULT = 50
export const WORKSPACE_SEARCH_LIMIT_MAX = 200

/** 附件与预览按扩展名判断是否为图片；运行时和界面共用一份 */
export const IMAGE_FILE_PATTERN = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i
export const isImageFile = (name: string): boolean => IMAGE_FILE_PATTERN.test(name)

/** 工具输出随会话更新与历史分页下发的上限；超出的部分按需经 `_monkeyai/session/tool_output` 读取 */
export const TOOL_OUTPUT_PREVIEW_CHARS = 64_000

export interface StoredToolCall {
  /** 成功的网页搜索实际返回的标题与地址，不代表回答逐项引用了它们。 */
  searchSources?: { title: string; url: string; favicon?: string }[]
  scheduleList?: { titles: string[]; total: number }
  schedulePreview?: string
  scheduleEmpty?: boolean
  deferredDetail?: boolean
  id: string
  name: string
  /** 代码模式里发起这次内层调用的 ExecuteCode；普通工具调用为空 */
  parentToolCallId?: string
  title: string
  kind: string
  status: ToolStatus
  input?: unknown
  /** 客户端拿到的可能是前 TOOL_OUTPUT_PREVIEW_CHARS 个码点；完整内容见 outputLength（码点数）与 tool_output 请求 */
  output?: string
  outputTruncated?: boolean
  outputLength?: number
  isError?: boolean
  startedAt: number
  endedAt?: number
  /** 引擎为这一批工具生成的展示小结；同批每个工具卡都带同一句，界面用最新的那句当执行过程的标题 */
  summary?: string
}

/** `_monkeyai/session/tool_output`：读取某次工具调用的完整输出 */
export interface ToolOutputRequest { sessionId: string; toolCallId: string }
export interface ToolOutputResponse { output: string; length: number }

/** 引擎压缩上下文的一次记录：手动、自动或溢出触发；tokens 为引擎估算值 */
export interface CompactionPart {
  type: 'compaction'
  /** 引擎的压缩种类：manual、auto、context_overflow、local_fallback 等 */
  kind: string
  /** 缺省表示旧版的成功记录。 */
  status?: 'in_progress' | 'failed' | 'cancelled' | 'skipped'
  tokensSaved?: number
  beforeTokens?: number
  afterTokens?: number
  triggerTokens?: number
  targetTokens?: number
  targetReached?: boolean
}

/**
 * 引擎报错在消息流里的位置。reason 尽量是原因码（界面按码翻译），归一不到就是引擎原文。
 * rawError 独立保留原始报错，供详情与复制使用；旧运行时可以省略。
 * 它自成一段，不并进正文：错误不该混在模型的话里，也不该被当成正文复制走。
 */
export interface ErrorPart {
  type: 'error'
  reason: string
  rawError?: string
}

/** 按首次出现的事件顺序排列；工具后续更新只修改工具数据，不改变块的位置。 */
export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'history_notice'; text: string }
  | { type: 'tool_call'; toolCallId: string }
  | { type: 'file'; fileSelection?: SourceSelection; browserAnnotation?: BrowserAnnotation; name: string; uri: string; canvasNodeId?: string; fileRef?: DeviceFileRef }
  | CompactionPart
  | ErrorPart
  | ({ type: 'canvas_node' } & CanvasNodeReference)

/**
 * 输入框里打了字、挑了附件但还没发送的内容。附件只记名字和路径，文件本身不进草稿。
 * 草稿是本机的：跟着 profile 落盘，不上传，也不参与会话历史。
 */
export interface ComposerDraft {
  fileSelections?: SourceSelection[]
  quote?: MessageQuote
  quotes?: MessageQuote[]
  text: string
  files: { name: string; uri: string; size?: number; fileRef?: DeviceFileRef; browserAnnotation?: BrowserAnnotation }[]
}

/** 草稿的归属：已有会话，或首页那个还没创建会话的输入框（按项目分，不属于任何项目时是 'general'） */
export type DraftTarget = { sessionId: string } | { newSession: string }

/** `_monkeyai/drafts` 的结果：本 profile 下所有未发送的草稿 */
export interface DraftBook {
  sessions: Record<string, ComposerDraft>
  newSessions: Record<string, ComposerDraft>
}

/** 删除会话的选项：单删放在 `session/delete` 的 `_meta` 里，批删是 `_monkeyai/sessions/delete` 参数的一部分 */
export interface SessionDeleteOptions {
  /** 连普通对话的工作区（runtime 建的 `workspaces/chat-*`）和里面的产物一起删；默认保留。项目和文件夹会话的目录从不删除 */
  deleteWorkspace?: boolean
}

/** `_monkeyai/sessions/delete` 的参数 */
export interface SessionsDeleteRequest extends SessionDeleteOptions {
  sessionIds: string[]
  _meta?: { operationId: string }
}

/** `_monkeyai/sessions/delete` 的结果：失败的会话仍在本机，原因是运行时的错误文本 */
export interface SessionsDeleteResult {
  deleted: string[]
  failed: { sessionId: string; reason: string }[]
}

/** `_monkeyai/session/compact` 的结果 */
export interface SessionCompactResult {
  /** 压缩后的上下文用量；引擎没有报告时沿用会话已有的值 */
  context: { used: number; window: number } | null
  /** 上下文低于压缩目标，引擎没有改动历史 */
  skipped: boolean
  tokensSaved?: number
}

export interface StoredMessage {
  forkBlocked?: boolean
  forkable?: boolean
  /** 仅在最终回答上记录本轮搜索来源，不需要同时加载搜索步骤。 */
  searchSources?: StoredToolCall['searchSources']
  deferredSteps?: number
  /** runtime 确定的真实执行轮次；插话产生的消息仍属于同一轮。 */
  turnId?: string
  quote?: MessageQuote
  quotes?: MessageQuote[]
  id: string
  /** 发起这条输入的队列条目 ID，关联发送占位、实时确认和历史记录。 */
  queueMessageId?: string
  role: 'user' | 'assistant'
  /** 用户消息是发送时间；助手消息跟着最后一段内容走 */
  at: number
  /** 只有助手消息有：建立到停止接收内容的区间，界面据此显示一轮用时；旧记录没有 */
  startedAt?: number
  endedAt?: number
  parts: MessagePart[]
  files?: SessionFileChange[]
  origin?:
    | { type: 'notification'; tasks?: NotificationTask[] }
    | { type: 'steer'; state: 'received' | 'applied' | 'deferred'; appliedAt?: number }
}

/** 唤醒这一轮的后台任务回报；status 是引擎原值（completed / error / stopped / matched） */
export interface NotificationTask { type: 'agent' | 'process'; subject: string; status: string }

/** 子会话与父会话的关系：子代理由父会话的一次 Agent 工具调用发起 */
export interface SessionParent { sessionId: string; toolCallId: string }
/** 子代理会话的身份：引擎在子代理事件上标注的类型、名字和任务描述 */
export interface SessionAgent { type?: string; name?: string; description?: string }
export type SessionTaskStatus = 'running' | 'completed' | 'error' | 'stopped'
/**
 * 会话发起的后台工作：后台命令（run_in_background 的进程）和子代理（Agent 工具，前台或后台）。
 * 随父会话 meta 持久化；子代理的过程记录在它自己的子会话里，这里只有身份、状态和到子会话的链接。
 */
export interface SessionTask {
  /** 进程用引擎的 task_id；子代理用发起它的工具调用 id */
  id: string
  type: 'process' | 'agent'
  status: SessionTaskStatus
  /** 进程输出匹配到 ready_pattern：仍在运行，但已可用 */
  ready?: boolean
  subject: string
  command?: string
  /** 子代理：引擎的 agent id（后台启动或结果里给出）和它的子会话 id（第一条子代理事件到达时建立） */
  agentId?: string
  agentType?: string
  sessionId?: string
  /** 后台运行：轮次结束后仍继续，结果经任务通知送达 */
  background: boolean
  toolCallId: string
  /** 最近一次成功续跑的 SendMessage 调用；toolCallId 保留最初的 Agent 调用关联。 */
  lastToolCallId?: string
  startedAt: number
  finishedAt?: number
  /** 已确认的用户手动停止时间；保留子代理续跑前的停止记录。 */
  userStops?: number[]
  exitCode?: number
}
/** `_monkeyai/session/task`：后台命令的实时输出与停止；子代理用标准 session/cancel 停止 */
export interface SessionTaskRequest { sessionId: string; taskId: string; action: 'get' | 'cancel' }
export interface SessionTaskResponse { task: SessionTask; output?: string; stopped?: boolean }

export interface SessionInfo {
  /** 首条输入的短正文与附件展示名，不含附件路径。 */
  card?: { text?: string; attachments?: string[] }
  scheduledSession?: boolean
  goal?: SessionGoal | null
  goalModeAvailable?: boolean
  id: string
  /** 对话与媒体模型、模式、思考和资源选择的共同版本；旧会话初值为 0。 */
  configurationRevision?: number
  /** 当前执行标识；条件取消使用，结束通知清空。 */
  executionId?: string | null
  projectId?: string
  cwd: string
  /** 未选择项目或文件夹时，由应用为此会话建立独立工作区。 */
  isDefaultWorkspace?: boolean
  title?: string
  /** 首条输入仅作占位；手动命名后不再被引擎的自动摘要覆盖。 */
  titleSource?: 'prompt' | 'agent' | 'user'
  /** 置顶：列表里排在最前。meta 里只在为真时有这个键；状态通知用 false 表示取消 */
  pinned?: boolean
  /** 归档时间：归档的会话收进侧栏底部，收到新输入自动取消。meta 里只在归档时有这个键；状态通知用 null 表示取消 */
  archivedAt?: string | null
  /** 服务端模型资源 ID */
  model?: string
  /** 已确认的对话模型切换，保留当时显示名和运行时毫秒时间，不属于模型回复。 */
  modelSwitches?: { at: number; from: string; to: string }[]
  /** 本会话选定的媒体模型；空串或缺失表示目录默认值。 */
  mediaImageModelId?: string
  mediaVideoModelId?: string
  /** 当前会话的思考设置；null 表示使用模型默认值。 */
  thinking?: ModelThinking | null
  expertId?: string
  /** 专家切换提交尚未确认；身份以引擎持久记录恢复，不重放用户输入。 */
  pendingExpertSwitch?: { previousId: string; targetId: string; resourceRevision: number } | null
  resourceRevision?: number
  resourceIds?: string[]
  resourcePreferences?: ResourcePreferences
  resourcePreferencesRevision?: number
  skillSelectionVersion?: 2
  skillSelectionNeedsReview?: boolean
  mode: string
  status: SessionStatus
  createdAt: string
  updatedAt: string
  /**
   * 最近一次有客户端看过这个会话最新一轮的时刻。跨端共享：任何一端看过，
   * 其它端就不再把它标成未读。只向前推进，服务端盖章；不参与活动时间排序。
   */
  readAt?: string | null
  context?: { used: number; window: number }
  lastError?: string
  /**
   * lastError 是否已经作为 ErrorPart 出现在转录里。为真时界面不再另出横幅——
   * 同一条错误画两遍。发送失败、子代理失败这类转录里没有痕迹的错误不带这个标记。
   */
  lastErrorInTranscript?: boolean
  plan?: { content: string; status: string; priority: string }[]
  files?: SessionFileChange[]
  /** 子会话：由哪个会话的哪次 Agent 调用发起。侧栏不列子会话，父会话的任务面板和工具卡引用它 */
  parent?: SessionParent
  agent?: SessionAgent
  tasks?: SessionTask[]
  /** 全会话任务 ID 到真实名称的展示投影，不随消息分页裁剪。 */
  taskSubjects?: Record<string, string>
  /** session/new 的 _meta.capabilities：点名装进这个会话的能力及各自的负载，runtime 原样保存、不解释 */
  capabilities?: Record<string, Record<string, unknown>>
  /**
   * session/new 建会话时因为不在线而被跳过的可选能力（负载里 required:false）。
   * 会话照常建出来，只是少了这些能力的工具；界面据此提示降级。只在创建响应里出现。
   */
  skippedCapabilities?: string[]
}

/** 引擎在线路上传输的 JSON-RPC 消息；保留未知字段。 */
export interface EngineMessage {
  jsonrpc: '2.0'
  id?: number | string | null
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
  [key: string]: unknown
}

/** 日志信封添加接收顺序、时间、方向和本机提交关联，message 保持引擎原始字段。 */
export interface SessionEvent {
  version: 1
  seq: number
  at: string
  /** 相对 runtime：in 来自引擎，out 发往引擎。 */
  direction: 'in' | 'out'
  message: EngineMessage
  /** JSON-RPC 响应不带 method，用它关联实际请求的方法。 */
  requestMethod?: string
  /** 本机提交关联，放在日志信封中，不改动引擎原始 JSON-RPC。 */
  queueMessageId?: string
}

/** session/update 的增量位置。同一引擎事件可拆出多条更新，不能只用 eventSeq 去重。 */
export interface SessionUpdatePosition { eventSeq: number; updateIndex: number }

/**
 * `_monkeyai/session/message`：截至 eventSeq 的完整消息，按 ID 替换，不能拼接正文。
 * 用户输入确认与 session/load 回放使用此通知；助手实时输出继续使用带位置的 ACP 增量。
 * 客户端通过 initialize.clientCapabilities._meta.messageSnapshots 声明支持。
 */
export interface SessionMessageNotification {
  sessionId: string
  message: StoredMessage
  toolCalls?: Record<string, StoredToolCall>
  eventSeq: number
}

/** 超大实时正文已保存；协商 historyRefresh 后由客户端通过 HTTP 刷新原历史。 */
export interface SessionHistoryChangedNotification {
  sessionId: string
  eventSeq: number
  /** 大用户消息保留提交关联，立即发送仍可定位；steer 保持当前阅读位置。 */
  messageId?: string
  queueMessageId?: string
  steer?: boolean
}

/**
 * `_monkeyai/session/messages` 的一页。游标是 replay 里的记录边界：older 从边界往回读，newer 从边界往后读。
 * 不带游标的 older 是最新页；newer 读到文件尾也算到最新。到最新的页包含进行中的轮次，newerCursor 为 null。
 */
export interface SessionHistoryPage {
  readingPage?: boolean
  deliveries?: import('./deliverables').SessionDelivery[]
  session: SessionInfo
  messages: StoredMessage[]
  toolCalls: Record<string, StoredToolCall>
  /** 往更早方向继续读的游标；null 表示已到会话开头 */
  olderCursor: string | null
  /** 往更新方向继续读的游标；null 表示这一页已到最新 */
  newerCursor: string | null
  /** UI 视图修订号，包含原始消息和本机元信息更新。 */
  eventSeq: number
}
export type HistoryDirection = 'older' | 'newer'

/** 大纲条目保留的正文开头长度 */
export const OUTLINE_TEXT_CHARS = 200

/** `_monkeyai/session/outline`：整个会话的用户轮次，供对话大纲列出并定位到某一轮 */
export interface SessionOutlineEntry {
  /** 用户消息 id，与历史页里的消息一致 */
  id: string
  at: number
  /** 正文开头，空白折叠后最多 OUTLINE_TEXT_CHARS 个码点 */
  text: string
  attachments: number
  /** 这一轮用户消息记录的起点游标：从它往后读得到这一轮及其后续。进行中的轮次还没写进 replay，为 null，用最新页 */
  cursor: string | null
}
export interface SessionOutline {
  eventSeq: number
  entries: SessionOutlineEntry[]
}

/**
 * 引擎在一批工具执行途中给出的进度快照。瞬态：不写会话消息、不进历史分页，
 * 客户端按更大的 sequence 原地替换当前进度条，轮次结束（状态不再是 running）即清除。
 * sequence 只在单轮内单调，跨轮会从头计数。
 */
export interface SessionToolProgressNotification {
  sessionId: string
  summary: string
  sequence: number
}

/**
 * 一批工具全部完成后的展示小结。历史里随 StoredToolCall 一起持久化，
 * 这条通知只负责把它实时补到已经发出去的工具卡上。
 */
export interface SessionToolSummaryNotification {
  sessionId: string
  summary: string
  toolCallIds: string[]
}

export interface SessionStateNotification {
  sessionId: string
  state: Partial<SessionInfo>
  finish: boolean
  eventSeq: number
  /** 未订阅正文的窗口也区分目标的中间轮次与最终完成；null 表示没有目标。 */
  goalSummary?: SessionGoalSummary | null
  queue?: SessionQueueSnapshot
  /** 协商 queueHTTP 的远程连接只收到版本变化，不携带队列正文。 */
  queueChanged?: boolean
  /** 这些字段只给出修订，完整值通过 state/get 读取。 */
  stateDeferred?: SessionStateDetailField[]
  /** 控制通道按类型报告运行状态；旧 runtime 省略 processesRunning。 */
  taskSummary?: { agentsRunning: boolean; processesRunning?: boolean; settled?: boolean }
  /** 结束通知的队列摘要，供未缓存会话的客户端决定是否提示完成。 */
  queueContinues?: boolean
  /** 本轮提醒由计划的通知偏好决定，普通会话不重复弹窗。 */
  scheduleFinished?: boolean
  /** 已有消息的来源状态变化，正文仍通过 session/update 传输。 */
  messageOrigins?: { id: string; origin: NonNullable<StoredMessage['origin']> }[]
  /** 消息结束时补用时和最终回答的搜索来源，正文不重发。 */
  messageTimings?: { id: string; startedAt: number; endedAt: number; forkable?: boolean; forkBlocked?: boolean; searchSources?: StoredMessage['searchSources'] }[]
}

export const SESSION_STATE_DETAIL_FIELDS = ['files', 'tasks', 'taskSubjects', 'modelSwitches', 'plan', 'resourceIds', 'resourcePreferences'] as const
export type SessionStateDetailField = (typeof SESSION_STATE_DETAIL_FIELDS)[number]
export interface SessionStateDetails { sessionId: string; eventSeq: number; state: Pick<SessionInfo, SessionStateDetailField> }

/**
 * [INPUT]: 依赖 src/lib/contract 的归一结果与 ACP 通知形状。
 * [OUTPUT]: 提供全应用共享的领域类型与 store 契约，供界面与传输层共同引用。
 * [POS]: 跨模块类型契约的唯一来源；不含实现，避免循环依赖。
 * [PROTOCOL]: 字段语义见 docs/IMPLEMENTATION-NOTES.md 与调研文档第 8 节。
 */

import type { RemoteDeviceView } from './lib/contract';

/* ---------------- 身份与会话 ---------------- */

/** 一次登录的全部持久化内容。accessToken / refreshToken 只进系统密钥库。 */
export interface AuthSession {
  serverUrl: string;
  userId: string;
  userName: string;
  userEmail?: string;
  /**
   * 头像地址。
   *
   * 由服务端 /api/v1/me 的 avatar_url 下发，但**不是每个账号都有**：
   * 实测走茶亭 SSO 的账号有，自建服务器上的本地账号没有。
   * 缺失时界面用姓名首字当头像。
   */
  avatarUrl?: string;
  accessToken: string;
  refreshToken: string;
  /** access token 到期时刻（毫秒） */
  expiresAt: number;
  grantId: string;
  scopes: string[];
}

/** 从服务端 `/api/v1/me` 归一出的用户。 */
export interface AuthUser {
  id: string;
  name: string;
  email?: string;
  /** 头像地址；服务端没给时省略，界面回落到姓名首字 */
  avatarUrl?: string;
}

/* ---------------- 设备 ---------------- */

export type DeviceAvailability =
  | 'available'
  | 'offline'
  | 'revoked'
  | 'remote_disabled'
  | 'no_execution'
  | 'incompatible';

/** 设备 + 派生出的可用性原因，界面直接用。 */
export interface DeviceEntry extends RemoteDeviceView {
  availability: DeviceAvailability;
  /** 服务端云电脑环境映射到这台设备；界面据此换云图标与「云电脑」系统名。 */
  cloud?: boolean;
}

/* ---------------- ACP 连接状态 ---------------- */

export type ConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'reconnecting'
  | 'failed';

export interface DeviceConnectionState {
  machineId: string;
  phase: ConnectionPhase;
  /** phase 为 failed 时的错误码，界面按码映射文案 */
  reason?: string;
  /** initialize 返回的 agentCapabilities._meta */
  capabilities?: Record<string, unknown>;
}

/* ---------------- 会话 ---------------- */

export type { SessionStatus } from '@monkeyai/protocol';
import type { SessionStatus } from '@monkeyai/protocol';

/**
 * 子会话的来源：由哪个会话的哪次 Agent 调用发起。
 * 与桌面端同一形状（packages/protocol 的 SessionParent），用于把子代理会话
 * 从任务列表里排掉——它们属于父会话的任务面板，不是独立任务。
 */
export interface SessionParent {
  sessionId: string;
  toolCallId: string;
}

export interface SessionSummary {
  sessionId: string;
  title: string | null;
  cwd: string;
  updatedAt: string;
  status: SessionStatus;
  isDefaultWorkspace: boolean;
  /**
   * 最近一次有任意客户端看过这个会话最新一轮的时刻（ISO 串）。
   *
   * 由 runtime 记录并随列表/状态通知下发；旧运行时没有这个字段。
   * 用它抑制本机未读：别的端看过了，这里就不再标。
   */
  readAt?: string;
  /**
   * 待回答的交互：'permission' 表示等你确认，'question' 表示等你回答。
   *
   * 由 runtime 在列表摘要里给出，所以**没打开过这条会话也能知道**——
   * 客户端自己的 pendingInteraction 只在订阅过之后才有，冷启动时是空的。
   * 旧运行时没有这个字段。
   */
  pendingInteraction?: 'permission' | 'question';
  /**
   * 主轮次结束了但派出去的子代理还在跑。
   *
   * 这种任务仍可能弹审批，所以列表页也要给它登记观察者。
   * 旧运行时没有这个字段。
   */
  agentsRunning?: boolean;
  /**
   * 所属项目 id；App 早期建的任务没有这个字段。
   *
   * 项目视图按它过滤，缺失时用 cwd 落在项目目录里兜底
   * （见 src/lib/project-tasks.ts）。不要假设它一定存在。
   */
  projectId?: string;
  titleSource?: string;
  pinned?: boolean;
  archivedAt?: string;
  /**
   * 子会话：由父会话的一次 Agent 调用发起。
   *
   * 有值就不是独立任务——列表、分组、项目计数、首页最近任务都要跳过它，
   * 入口在父会话的子任务面板和工具卡里。旧运行时没有这个字段，
   * 缺失时按「独立任务」处理。
   */
  parent?: SessionParent;
}

/** 权限模式：session/load 与 session/new 都返回 availableModes。 */
export interface SessionMode {
  id: string;
  name: string;
  description?: string;
}

export interface SessionModes {
  currentModeId: string;
  availableModes: SessionMode[];
}

/* ---------------- 消息 ---------------- */

export type MessageRole = 'user' | 'assistant';

/** 消息分段。渲染层按 type 分派。 */
/**
 * 执行设备上的一份文件引用。
 *
 * 远端消息的 file part 不带本地路径——手机上根本没有那个文件。
 * 它带的是这个引用，要拿它去 `_monkeyai/files/link` 换一个有时效的下载 URL。
 * 直接复用上游协议；path 是工作区相对路径，不能解释为手机上的本地路径。
 */
export type { DeviceFileRef } from '@monkeyai/protocol';
import type { DeviceFileRef } from '@monkeyai/protocol';

export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'tool_call'; toolCallId: string }
  | { type: 'file'; name: string; uri: string; fileRef?: DeviceFileRef }
  | { type: 'compaction'; kind: string; tokensSaved?: number }
  | {
      type: 'error';
      /** 归一后的原因码（engine_cancelled / upstream_rate_limited …） */
      reason: string;
      /** 引擎原文；界面在「详情」里给，报障时可以直接复制 */
      rawError?: string;
    };

export interface ChatMessage {
  id: string;
  /**
   * 服务端为这条助手消息分配的 id（`_meta.messageId`）。
   *
   * 本地流式副本还没有服务端 id 时用 `local-assistant-N` 占位，靠这个字段认领。
   * 同一轮里插话（steer）会把回复切成两条，id 变了就必须开新气泡。
   */
  serverMessageId?: string;
  /** 服务端轮次 id；交付回执按轮次归属到该轮最后一条助手消息。 */
  turnId?: string;
  role: MessageRole;
  /** 毫秒时间戳 */
  at: number;
  startedAt?: number;
  endedAt?: number;
  parts: MessagePart[];
  /** 流式进行中 */
  streaming?: boolean;
  /**
   * 本地已发出、还没等到服务端回显的用户消息。
   *
   * 点「立即发送」时先把正文放进对话列表，等真实的 user message 到达后再认领：
   * 认领成功就清掉这个标记，服务端确认失败就把这条拿掉。
   */
  pending?: boolean;
  /** 本地占位对应的队列项 id；服务端回显用它认领，避免出现两条一样的消息 */
  queueMessageId?: string;
}

/** 工具调用详情，按 toolCallId 索引；与 ChatMessage 分开存放。 */
export interface ToolCallDetail {
  deferredDetail?: boolean;
  id: string;
  name: string;
  title: string;
  kind: string;
  /** 代码模式里发起这次内层调用的 ExecuteCode；普通调用没有 */
  parentToolCallId?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  input?: unknown;
  /** Runtime-provided human description and completed-call summary. */
  description?: string;
  summary?: string;
  /** Per-call runtime timestamps; absent in legacy records. */
  startedAt?: number;
  endedAt?: number;
  output?: string;
  isError?: boolean;
}

/* ---------------- 服务端请求（审批 / 提问） ---------------- */

/** 任务清单条目（session/update 的 plan）。status 是 ACP 的原值。 */
export interface PlanEntry {
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled' | string;
  priority?: 'high' | 'medium' | 'low' | string;
}

/** 本轮 token 用量（usage_update）。 */
export interface TurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** 当前上下文实际占用；与本轮累计 token 用量分开。 */
  contextUsed?: number;
  /** 上下文窗口大小；服务端给了才有 */
  contextWindow?: number;
}

/** 上下文压缩记录（compaction_update）。 */
export interface CompactionInfo {
  /** Only explicit live in_progress notifications are visible. Legacy events represent completed work. */
  status?: 'in_progress' | 'completed';
  /** 引擎的压缩种类：manual / auto / context_overflow … */
  kind: string;
  tokensSaved?: number;
  beforeTokens?: number;
  afterTokens?: number;
}

/** 界面上待回答的交互；一次只有一条，新的会替换旧的。 */
export type PendingInteraction =
  | { kind: 'permission'; request: PermissionRequest }
  | { kind: 'question'; request: QuestionRequest };

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
}

export interface PermissionRequest {
  /** JSON-RPC 请求 id，应答时用它 */
  rpcId: number | string;
  sessionId: string;
  requestId: string;
  interactionVersion: string;
  /**
   * 服务端在 _meta.answerMethod 里指定的提交方法名。
   *
   * 缺省时用 _monkeyai/session/interaction/answer：这是实测里最稳的一条，
   * 但新版本可能改方法名，所以按服务端说的走，不写死。
   */
  answerMethod?: string;
  toolCall: { toolCallId: string; title?: string };
  options: PermissionOption[];
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionItem {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

export interface QuestionRequest {
  rpcId: number | string;
  sessionId: string;
  requestId: string;
  interactionVersion: string;
  /** 同 PermissionRequest.answerMethod：服务端指定提交方法 */
  answerMethod?: string;
  questions: QuestionItem[];
}

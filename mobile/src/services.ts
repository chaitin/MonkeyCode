/**
 * [INPUT]: 依赖 src/api/* 与 src/auth/session 的登录态。
 * [OUTPUT]: 声明各子模块必须实现的接口，供并行开发时对齐。
 * [POS]: 并行开发的契约边界；本文件只声明，不含实现。
 * [PROTOCOL]: 实现须与 docs/IMPLEMENTATION-PLAN.md 的里程碑对应。
 */

import type {
  AuthSession,
  DeviceEntry,
  DeviceFileRef,
  SessionModes,
  SessionSummary,
  ToolCallDetail,
  ChatMessage,
} from './types';
import type { SessionDetails } from './session/normalize';
import type { QueueSnapshotView } from './session/queue';
import type { FileTarget } from './api/file-target';

/* ---------------- M2：登录态 ---------------- */

/**
 * 凭据存储。token 只能进系统密钥库；鸿蒙等无密钥库的平台必须抛错，
 * 不允许降级成明文落盘。
 */
export interface CredentialStore {
  load(): Promise<AuthSession | null>;
  save(session: AuthSession): Promise<void>;
  clear(): Promise<void>;
  /**
   * 只清凭据、保留账号索引条目。
   *
   * 服务端判 refresh token 失效时用：账号还在，只需要重新登录。
   * 未实现时调用方退回 clear()（会连索引一起删）。
   */
  clearCredential?(): Promise<void>;
  /** 平台是否具备可用密钥库 */
  available(): Promise<boolean>;
}

/** 登录编排：打开浏览器 → 收回调 → 换票 → 落盘。 */
/** 本机已登录过的一个账号（不含任何 token）。 */
export interface AccountSummary {
  accountKey: string;
  serverUrl: string;
  userId: string;
  userName: string;
  userEmail?: string;
  /** 头像地址；SSO 账号才有 */
  avatarUrl?: string;
  lastUsedAt: number;
  /** 凭据还在密钥库里；false 表示退出过，点它要重新登录 */
  loggedIn: boolean;
  isCurrent: boolean;
}

/**
 * 账号的登录还能不能用。
 *
 * 三态而不是布尔：网络不通时既不能说「有效」也不能说「失效」，
 * 误报失效会让用户以为账号丢了，反而更糟。
 */
export type AccountHealth = 'ok' | 'expired' | 'unreachable';

export interface AuthService {
  /**
   * 发起授权，返回后等待回调；成功后 resolve 登录结果。
   * serverUrl 由登录页填写，可以是任意可达地址。
   *
   * `openAuthorization` 决定用户在哪完成授权：不传就打开系统浏览器；
   * 传入时由调用方加载该 URL（内嵌 WebView），本方法继续等回调。
   */
  signIn(
    serverUrl: string,
    openAuthorization?: (url: string) => void | Promise<void>,
  ): Promise<AuthSession>;
  /** 处理系统唤起的回调 URL；返回是否属于本次登录 */
  handleCallback(url: string): Promise<boolean>;
  /**
   * 处理任意深链：OAuth 回调、配对链接或未知链接。
   * 配对链接交给通过 setPairingHandler 注册的界面处理。
   */
  handleDeepLink?(url: string): Promise<boolean>;
  /** 注册配对链接的处理者；传 null 取消注册。 */
  setPairingHandler?(
    handler: ((payload: import('./lib/qr-payload').PairPayload) => void) | null,
  ): void;
  /**
   * 用配对换到的 token 完成登录：查询身份、落盘、切到该账号。
   * 配对流程不走 signIn，但落盘与恢复必须和浏览器登录完全一致。
   */
  completePairingLogin?(input: {
    serverUrl: string;
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    grantId?: string;
    scopes?: string[];
    signal?: AbortSignal;
  }): Promise<AuthSession>;
  /**
   * 放弃正在等待的那次登录（用户关掉授权页）。
   *
   * 可选：驱动没有中途取消能力时省略，signIn 的 Promise 会等超时。
   * 有实现时 ui 关掉授权页要调它，否则按钮会一直禁用。
   */
  cancelSignIn?(): void;
  /** 取可用 access token，必要时刷新 */
  accessToken(): Promise<string>;
  current(): AuthSession | null;
  signOut(): Promise<void>;
  /** 启动时恢复登录态；backgroundRefresh 让首屏不等待令牌刷新网络请求。 */
  restore(options?: {
    backgroundRefresh?: boolean;
  }): Promise<AuthSession | null>;
  onChange(listener: (session: AuthSession | null) => void): () => void;

  /** 本机已有账号，按最近使用排序。只读本地凭据，不发网络请求。 */
  listAccounts(): Promise<AccountSummary[]>;
  /**
   * 探测某个账号的登录是否仍然有效。
   *
   * 与 listAccounts 分开是为了不拖慢首屏：列表先用本地信息渲染，
   * 再由界面并发探测、逐个补标注。
   *
   * 成功时会顺手保存续期后的凭据；`unreachable` 表示网络/服务端问题，
   * 不代表失效，界面不该据此清凭据或改标。
   */
  probeAccount(accountKey: string): Promise<AccountHealth>;
  /**
   * 切到已有账号。
   *
   * 凭据还在就直接用；已被退出登录则返回 null，由调用方引导重新登录。
   */
  switchTo(accountKey: string): Promise<AuthSession | null>;
  /** 移除一个账号：撤销凭据并从索引摘掉 */
  removeAccount(accountKey: string): Promise<void>;
  /** 上次用过的服务地址，登录页预填 */
  lastServerUrl(): Promise<string | null>;
}

/* ---------------- M3：设备目录 ---------------- */

export interface DeviceService {
  list(): Promise<DeviceEntry[]>;
  /** 直接取某设备的票据；内部做串行与续期 */
  ticket(machineId: string): Promise<import('./lib/contract').TicketView>;
  /** 放弃该设备票据 */
  release(machineId: string): void;
}

/* ---------------- M4：ACP ---------------- */

export type AcpNotifyHandler = (method: string, params: unknown) => void;

export interface AcpClient {
  connect(machineId: string): Promise<void>;
  disconnect(): Promise<void>;
  phase(): import('./types').ConnectionPhase;
  /** phase 为 failed 时的原因码，界面按码映射文案 */
  reason(): string | undefined;
  /** 当前连接快照；等价于 { machineId, phase, reason, capabilities } */
  state(): import('./types').DeviceConnectionState;
  /** initialize 返回的 _meta 子能力 */
  capabilities(): Record<string, unknown>;
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  on(method: string, handler: AcpNotifyHandler): () => void;
  /** 服务端发起的请求回调 */
  onServerRequest(
    handler: (method: string, params: unknown, rpcId: number | string) => void,
  ): () => void;
  /** 应答服务端请求 */
  respond(rpcId: number | string, result: unknown): void;
  /** 以 cancelled 兜底应答，避免整轮挂死 */
  cancelServerRequest(rpcId: number | string): void;
}

/* ---------------- M5：会话 ---------------- */

export interface SessionService {
  list(): Promise<SessionSummary[]>;
  load(sessionId: string, cwd: string): Promise<SessionModes>;
  /**
   * 读会话当前生效的模型与配置版本（只读、可失败）。
   *
   * 状态通知只在配置变化时推，冷启动重开老会话拿不到 —— 界面要靠它把
   * 模型名补上。可选：没有这个通道的旧服务端/测试实现交给调用方跳过。
   */
  activity?(sessionId: string): Promise<{
    modelId: string | null;
    configurationRevision: number | null;
    details?: SessionDetails;
    cwd?: string;
    branch?: string | null;
    git?: boolean;
  }>;
  /** 切换权限模式；返回服务端确认后的模式，未返回时为 null */
  setMode(
    sessionId: string,
    modeId: string,
    expectedRevision?: number,
  ): Promise<string | null>;
  /**
   * 读会话的待发送队列（`_monkeyai/session/queue` 的 get）。
   *
   * 队列由执行设备持有并落盘，客户端只能镜像。远程连接协商了 queueHTTP 后，
   * 状态通知只带 `queueChanged`，正文必须到这里取一次。
   *
   * 可选：旧服务端没有这条读取通道时缺席，调用方按「不刷新」处理。
   */
  queue?(sessionId: string): Promise<QueueSnapshotView>;
  /**
   * 把设备文件引用换成有时效的下载目标（`_monkeyai/files/link`）。
   *
   * 远端消息的附件在手机上没有实体，只能让设备签一个 URL。链接默认 5 分钟
   * 过期，**不要缓存**，每次展示前重签。可选：旧服务端/测试实现可缺省。
   *
   * 返回的是已校验并归一的请求目标（含远程模式需要的 Authorization），
   * 不是签发地址本身 —— 见 src/api/file-target.ts。
   */
  fileLink?(ref: DeviceFileRef): Promise<FileTarget>;
  /**
   * 工作区文件 → 下载目标（`_monkeyai/workspace/link`）。
   *
   * 与 fileLink 的区别只在协议方法：远程模式返回 filegrant，本地模式返回
   * 带签名的 /files/ 地址；两者都由同一个校验器归一。
   */
  downloadTarget?(
    sessionId: string,
    path: string,
    purpose?: 'download' | 'resource',
  ): Promise<FileTarget>;
  history(
    sessionId: string,
    limit?: number,
    level?: 'body' | 'steps',
  ): Promise<{
    messages: ChatMessage[];
    toolCalls: Record<string, ToolCallDetail>;
    deliveries?: import('@monkeyai/protocol').SessionDelivery[];
    olderCursor: string | null;
    /** 缓存末尾在服务端的游标；之后打开会话用它做增量 */
    newerCursor: string | null;
    eventSeq: number;
    details?: SessionDetails;
  }>;
  older(
    sessionId: string,
    cursor: string,
  ): Promise<{
    messages: ChatMessage[];
    toolCalls: Record<string, ToolCallDetail>;
    deliveries?: import('@monkeyai/protocol').SessionDelivery[];
    olderCursor: string | null;
  }>;
  /**
   * 拉取游标之后的新消息（增量）。
   *
   * `newerCursor` 为 null 表示已经到最新，调用方据此停止翻页。
   */
  newer(
    sessionId: string,
    cursor: string,
  ): Promise<{
    messages: ChatMessage[];
    toolCalls: Record<string, ToolCallDetail>;
    deliveries?: import('@monkeyai/protocol').SessionDelivery[];
    newerCursor: string | null;
    details?: SessionDetails;
  }>;
  /**
   * 读一条交互请求的正文（`_monkeyai/session/interaction/request` 只带引用）。
   *
   * 返回 `params`：提问含 questions，审批含 toolCall 与 options。
   * 可选：老服务端没有这个通道时缺席，调用方按「正文已随请求下发」处理。
   */
  interaction?(reference: {
    sessionId: string;
    requestId: string;
    interactionVersion: string;
    deliveryId: string;
    kind: 'permission' | 'question';
  }): Promise<Record<string, unknown>>;
}

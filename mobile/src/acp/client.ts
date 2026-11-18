/**
 * [INPUT]: 依赖注入的 ticketProvider、src/acp/transport 的 WebSocket 传输与 src/acp/frame 的预算检查。
 * [OUTPUT]: 提供实现 AcpClient 的连接管理器：JSON-RPC 2.0 配对、通知分发、服务端请求应答、重连状态机。
 * [POS]: M4 的对外入口；M5 会话层只拿 request/on/onServerRequest，不感知 WebSocket。
 * [PROTOCOL]: 帧形状见 docs/IMPLEMENTATION-NOTES.md 4.3/4.7/4.8；历史走 HTTP，本层不做回放。
 */

import { createLogger, describeError } from '../lib/log';
import { logEvent } from '../log';
import { shouldRetryConnection } from '../lib/link-failure';
import type { TicketView } from '../lib/contract';
import type { AcpClient } from '../services';
import type { ConnectionPhase, DeviceConnectionState } from '../types';
import { assertFrameSize, assertPayloadSize, REMOTE_REQUEST_TOO_LARGE } from './frame';
import {
  openTransport,
  TransportError,
  TransportErrorCode,
  type Transport,
  type TransportCloseInfo,
} from './transport';

/* ---------------- 常量 ---------------- */

/** 普通请求超时。session/prompt 这类长请求单独放宽。 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** 发消息一轮可能几分钟，实测 10 秒级，按 30 分钟兜底。 */
export const LONG_REQUEST_TIMEOUT_MS = 30 * 60_000;

/** 批量操作：逐个收尾可能很慢，桌面端也给了 3 分钟。 */
export const SLOW_REQUEST_TIMEOUT_MS = 3 * 60_000;

/** 长请求方法名：只有它们用 30 分钟超时。 */
const log = createLogger('acp');

const LONG_METHODS = new Set(['session/prompt']);

/** 慢请求：默认 60 秒不够，但远不到一轮对话的 30 分钟。 */
const SLOW_METHODS = new Set(['_monkeyai/sessions/delete']);

/**
 * 没有订阅者时最多压住多少个服务端请求。
 *
 * 正常运行时同时待决的审批/提问只有个位数；这个上限只用来防止订阅者
 * 永远不出现时的无界增长，超出的按"最老的先取消"处理。
 */
const MAX_BUFFERED_SERVER_REQUESTS = 16;

/** 重连退避：起始 1 秒，每次翻倍，上限 30 秒。 */
export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;

/** 连续失败到这个次数就停下来，等手动 connect。 */
export const MAX_CONSECUTIVE_FAILURES = 5;

/** initialize 必须声明的客户端能力；少一项服务端就不回对应子能力。 */
export const INITIALIZE_PARAMS = {
  protocolVersion: 1,
  clientCapabilities: {
    _meta: {
      messageSnapshots: true,
      interactionReplies: true,
      historyHTTP: true,
      queueHTTP: true,
      historyRefresh: true,
      configHTTP: true,
      stateHTTP: true,
      interactionHTTP: true,
    },
  },
} as const;

/* ---------------- 错误 ---------------- */

/** 本层错误码（服务端 code 会放在 AcpError.code 里透传）。 */
export const AcpClientErrorCode = {
  notConnected: 'acp_not_connected',
  closed: 'acp_connection_closed',
  timeout: 'acp_request_timeout',
  protocol: 'acp_protocol_error',
  noTicket: 'acp_no_ticket',
} as const;

export class AcpError extends Error {
  constructor(
    readonly code: string,
    message?: string,
    readonly data?: unknown,
  ) {
    super(message ?? code);
    this.name = 'AcpError';
  }
}

/* ---------------- 注入与选项 ---------------- */

export interface AcpClientOptions {
  /** 取票函数；内部串行与续期由 src/api/tickets 负责，本层不 import 它 */
  ticketProvider: (machineId: string) => Promise<TicketView>;
  /**
   * 放弃建连时回调一次（不再重试，或重试用尽）。
   *
   * 这一层是纯逻辑，不 import 界面：提示由注入方决定怎么显示。
   * 只在上面的两个「真的要停了」的时刻调用，重连途中不打扰用户。
   */
  onFault?: (fault: AcpFault) => void;
  /** 测试可缩短退避；生产不传 */
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  maxFailures?: number;
  /** 抖动源，测试可注入固定值 */
  random?: () => number;
}

/** 放弃建连时的失败描述；字段足以让界面说清「哪一层、什么码」。 */
export interface AcpFault {
  machineId: string;
  /** 失败原因码，与 src/lib/link-failure.ts 的码表同一套 */
  code: string;
  /** 握手被服务端按 HTTP 拒掉时的状态码 */
  status?: number;
  /** 原始错误文案，排查用；不给用户看 */
  message?: string;
}

interface PendingCall {
  method: string;
  /** 发出时刻；失败时用来记耗时，区分「立刻被拒」与「等到超时」 */
  startedAt: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface PendingServerRequest {
  method: string;
  params: unknown;
}

/* ---------------- 实现 ---------------- */

export class WebSocketAcpClient implements AcpClient {
  private readonly ticketProvider: (machineId: string) => Promise<TicketView>;
  private readonly onFault: ((fault: AcpFault) => void) | undefined;
  private readonly baseDelay: number;
  private readonly maxDelay: number;
  private readonly maxFailures: number;
  private readonly random: () => number;

  private machineId: string | null = null;
  private currentPhase: ConnectionPhase = 'idle';
  private currentReason: string | undefined;
  private agentCapabilities: Record<string, unknown> = {};

  private transport: Transport | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private readonly notifications = new Map<string, Set<(method: string, params: unknown) => void>>();
  private readonly serverHandlers = new Set<
    (method: string, params: unknown, rpcId: number | string) => void
  >();
  private readonly serverRequests = new Map<number | string, PendingServerRequest>();
  /**
   * 没有订阅者时先压住的请求。
   *
   * 以前这里直接回 cancelled：列表页卸载聊天页后 bridge 就停了，但连接还在，
   * 于是"切出去一会儿"期间到达的审批会被自动拒绝——用户回来发现任务被拒了
   * 一步，而且不可恢复。改成压住，等 bridge 起来再派发；真的一直没人接，
   * 由运行时那头等待（引擎本来就会一直等）。
   */
  private readonly bufferedRequests: {
    method: string;
    params: unknown;
    rpcId: number | string;
  }[] = [];

  private failures = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** 每次 connect / disconnect 递增，旧异步任务据此丢弃结果 */
  private generation = 0;

  constructor(options: AcpClientOptions) {
    this.ticketProvider = options.ticketProvider;
    this.onFault = options.onFault;
    this.baseDelay = options.reconnectBaseMs ?? RECONNECT_BASE_MS;
    this.maxDelay = options.reconnectMaxMs ?? RECONNECT_MAX_MS;
    this.maxFailures = options.maxFailures ?? MAX_CONSECUTIVE_FAILURES;
    this.random = options.random ?? Math.random;
  }

  /* ---------- 只读状态 ---------- */

  phase(): ConnectionPhase {
    return this.currentPhase;
  }

  /** 最近一次失败的原因码；界面按码映射文案。 */
  reason(): string | undefined {
    return this.currentReason;
  }

  /** 当前状态快照，可直接喂给 store。 */
  state(): DeviceConnectionState {
    return {
      machineId: this.machineId ?? '',
      phase: this.currentPhase,
      reason: this.currentReason,
      capabilities: this.agentCapabilities,
    };
  }

  capabilities(): Record<string, unknown> {
    return this.agentCapabilities;
  }

  /* ---------- 连接 ---------- */

  /**
   * 连接指定设备并完成 initialize。
   *
   * 首次失败会 reject，同时在后台按退避继续重试；连续 maxFailures 次失败后
   * 转 failed 并停止，只有再次 connect 才会重新开始。
   */
  async connect(machineId: string): Promise<void> {
    const switching = this.machineId !== null && this.machineId !== machineId;
    // 已有连接或排队中的重连必须先清掉，否则旧 socket 会继续送通知、新起一条也无从归属
    if (switching || this.transport !== null || this.reconnectTimer !== null) {
      this.teardown('idle');
    }
    this.machineId = machineId;
    this.generation++;
    const generation = this.generation;
    this.failures = 0;
    this.currentPhase = 'connecting';
    this.currentReason = undefined;
    this.agentCapabilities = {};

    log.info('connect 开始', { machineId, generation });
    const done = log.timed('ACP 建连 + initialize');
    try {
      await this.attempt(generation);
      done();
    } catch (error) {
      done(error);
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.machineId = null;
    this.failures = 0;
    // teardown 会递增 generation 并清掉重连定时器，之后迟到的异步结果全部作废
    this.teardown('idle');
  }

  /* ---------- 请求 ---------- */

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    const timeoutMs = LONG_METHODS.has(method)
      ? LONG_REQUEST_TIMEOUT_MS
      : SLOW_METHODS.has(method)
        ? SLOW_REQUEST_TIMEOUT_MS
        : DEFAULT_REQUEST_TIMEOUT_MS;
    return this.call<T>(method, params, timeoutMs);
  }

  /* ---------- 订阅 ---------- */

  on(method: string, handler: (method: string, params: unknown) => void): () => void {
    const set = this.notifications.get(method) ?? new Set();
    set.add(handler);
    this.notifications.set(method, set);
    return () => {
      set.delete(handler);
      if (set.size === 0) this.notifications.delete(method);
    };
  }

  onServerRequest(
    handler: (method: string, params: unknown, rpcId: number | string) => void,
  ): () => void {
    this.serverHandlers.add(handler);
    // 先把没人接时压住的请求补派给这个订阅者
    this.flushBufferedRequests();
    return () => {
      this.serverHandlers.delete(handler);
    };
  }

  /* ---------- 应答服务端请求 ---------- */

  respond(rpcId: number | string, result: unknown): void {
    if (!this.serverRequests.has(rpcId)) return; // 已应答或不属于本次连接
    this.sendFrame({ jsonrpc: '2.0', id: rpcId, result });
    // 发送成功才删除：写失败时条目还在，调用方可以用 cancelServerRequest 兜底
    this.serverRequests.delete(rpcId);
  }

  /** 兜底应答：服务端等不到结果会让整轮挂死，只能用 cancelled 先收场。 */
  cancelServerRequest(rpcId: number | string): void {
    this.respond(rpcId, { outcome: { outcome: 'cancelled' } });
  }

  /* ---------- 内部：建连 ---------- */

  private async attempt(generation: number): Promise<void> {
    const machineId = this.machineId;
    if (machineId === null) throw new AcpError(AcpClientErrorCode.notConnected);

    let transport: Transport | null = null;
    try {
      // 每次都重新取票：旧票可能已过期，续期在新连接上也不可能复用到旧 socket
      const ticket = await this.ticketProvider(machineId);
      if (generation !== this.generation) throw new AcpError(AcpClientErrorCode.closed);

      transport = openTransport({
        httpBase: ticket.httpBase,
        ticket: ticket.ticket,
        // 回调用身份守卫：旧连接迟到的帧或 close 不能污染新连接
        onMessage: text => {
          if (this.transport !== transport) return;
          this.handleFrame(text);
        },
        onClose: info => {
          if (this.transport !== transport) return;
          this.handleClose(info);
        },
        onError: error => {
          if (this.transport !== transport) return;
          this.handleTransportError(error);
        },
      });
      // 握手期间也可能收到服务端推送，先挂上再等 open
      this.transport = transport;
      await transport.opened;
      if (generation !== this.generation) {
        transport.close();
        throw new AcpError(AcpClientErrorCode.closed);
      }

      const result = await this.call<{ agentCapabilities?: { _meta?: unknown } }>(
        'initialize',
        INITIALIZE_PARAMS,
        DEFAULT_REQUEST_TIMEOUT_MS,
      );
      if (generation !== this.generation) throw new AcpError(AcpClientErrorCode.closed);

      const meta = result?.agentCapabilities?._meta;
      this.agentCapabilities =
        meta !== null && typeof meta === 'object' ? (meta as Record<string, unknown>) : {};

      this.failures = 0;
      this.currentPhase = 'ready';
      this.currentReason = undefined;
      log.info('ACP 就绪', {
        generation,
        capabilities: Object.keys(this.agentCapabilities),
      });
      logEvent('link.initialize.result', 'info', {
        scope: 'acp',
        ok: true,
        capabilities_count: Object.keys(this.agentCapabilities).length,
      });
    } catch (error) {
      if (generation !== this.generation) throw error;
      log.error('ACP 建连失败', { generation, ...describeError(error) });
      logEvent('link.initialize.result', 'error', {
        scope: 'acp',
        ok: false,
        error,
      });
      transport?.close();
      this.transport = null;
      this.failNow(error);
      throw error;
    }
  }

  /**
   * 记为一次失败。
   *
   * 有些失败重试毫无意义，直接转 failed 并停表：
   * - 设备离线 / 已撤销 / 版本不兼容：服务端每次都回同一个答案，
   *   反复重连只是让界面一直显示「正在重连」，暗示再等一会就好
   * - 登录态失效、请求本身不合法：同样不会自己变好
   *
   * 只有「本机到服务端这一段」的故障才按退避重连（网络抖动、超时、中继暂不可用）。
   * 判定见 src/lib/link-failure.ts 的 shouldRetryConnection。
   */
  private failNow(error: unknown): void {
    this.failures++;
    const code = reasonOf(error);
    const status = error instanceof TransportError ? error.status : undefined;
    this.currentReason = code;

    if (!shouldRetryConnection(code)) {
      log.warn('这类失败重试没有意义，停止重连', { code, status, failures: this.failures });
      logEvent('link.giveup', 'error', {
        scope: 'acp',
        code,
        /* 握手被 403 拒掉时把状态码一起记下：code 只能说明「被拒」，状态码说明「谁拒的」 */
        ...(status !== undefined ? { status } : {}),
        failures: this.failures,
        reason: 'not_retryable',
      });
      this.currentPhase = 'failed';
      this.clearReconnectTimer();
      this.emitFault(code, error, status);
      return;
    }

    if (this.failures >= this.maxFailures) {
      logEvent('link.giveup', 'error', {
        scope: 'acp',
        code,
        ...(status !== undefined ? { status } : {}),
        failures: this.failures,
        reason: 'max_failures',
      });
      this.currentPhase = 'failed';
      this.clearReconnectTimer();
      this.emitFault(code, error, status);
      return;
    }
    this.currentPhase = 'reconnecting';
    log.warn('ACP 断线，准备重连', { failures: this.failures });
    this.scheduleReconnect();
  }

  /** 放弃建连时通知注入方一次；回调抛错不能影响状态机。 */
  private emitFault(
    code: string,
    error: unknown,
    status: number | undefined,
  ): void {
    if (!this.onFault || this.machineId === null) return;
    try {
      this.onFault({
        machineId: this.machineId,
        code,
        status,
        message: error instanceof Error ? error.message : undefined,
      });
    } catch (fault) {
      log.warn('onFault 回调抛错', describeError(fault));
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = this.backoff(this.failures);
    logEvent('link.retry.scheduled', 'info', {
      scope: 'acp',
      failures: this.failures,
      delay_ms: delay,
      reason: this.currentReason,
    });
    const generation = this.generation;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (generation !== this.generation) return;
      // reconnect 内部已吞掉失败（记账与排期都在 attempt 里），不会产生未处理拒绝
      this.reconnect(generation);
    }, delay);
  }

  /** 第 n 次重连：1s、2s、4s… 封顶 30s，再乘 0.7–1.3 的抖动。 */
  private backoff(failures: number): number {
    const exponent = Math.max(0, failures - 1);
    const raw = Math.min(this.maxDelay, this.baseDelay * 2 ** exponent);
    const jittered = raw * (0.7 + this.random() * 0.6);
    return Math.max(1, Math.round(Math.min(this.maxDelay, jittered)));
  }

  private async reconnect(generation: number): Promise<void> {
    if (generation !== this.generation) return;
    if (this.machineId === null) return;
    if (this.reconnectTimer !== null) return; // 已有排队的重连
    try {
      await this.attempt(generation);
    } catch {
      // 失败已在 failNow 里记账并排下一次；这里只吞掉 Promise
    }
  }

  /* ---------- 内部：断线与清理 ---------- */

  private handleClose(info: TransportCloseInfo): void {
    this.transport = null;
    this.rejectAllPending(new AcpError(AcpClientErrorCode.closed, info.reason || 'socket closed'));
    this.serverRequests.clear();
    this.dropBufferedRequests();
    if (this.machineId === null) {
      this.currentPhase = 'idle';
      return;
    }
    // 不清本地状态（capabilities、订阅都保留），只标重连
    this.currentPhase = 'reconnecting';
    this.currentReason = info.code ? `socket_closed_${info.code}` : 'socket_closed';
    this.scheduleReconnect();
  }

  private handleTransportError(error: Error): void {
    // 传输层错误只记原因，是否重连由 close 事件决定，避免同一个故障记两次
    this.currentReason = reasonOf(error);
  }

  /** 关闭连接并清理所有在途请求，不触发重连。 */
  private teardown(finalPhase: ConnectionPhase): void {
    this.clearReconnectTimer();
    this.generation++;
    this.transport?.close();
    this.transport = null;
    this.rejectAllPending(new AcpError(AcpClientErrorCode.closed));
    this.serverRequests.clear();
    this.dropBufferedRequests();
    this.currentPhase = finalPhase;
    if (finalPhase === 'idle') this.currentReason = undefined;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /* ---------- 内部：帧收发 ---------- */

  private handleFrame(text: string): void {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      this.currentReason = AcpClientErrorCode.protocol;
      // 只记长度，不记正文：帧里可能带消息内容与工具参数
      logEvent('link.parse.error', 'warn', {
        scope: 'acp',
        bytes: text.length,
        phase: this.currentPhase,
      });
      return;
    }
    if (message === null || typeof message !== 'object') return;
    const frame = message as {
      id?: unknown;
      method?: unknown;
      result?: unknown;
      error?: unknown;
      params?: unknown;
    };
    const hasId = typeof frame.id === 'number' || typeof frame.id === 'string';
    const hasMethod = typeof frame.method === 'string';

    // 服务端发来的请求：必须应答，否则那一轮永远挂着
    if (hasId && hasMethod) {
      this.acceptServerRequest(frame.id as number | string, frame.method as string, frame.params);
      return;
    }
    // 自己发出去请求的响应
    if (hasId && typeof frame.id === 'number') {
      this.settle(frame.id, frame);
      return;
    }
    // 通知：无 id 带 method
    if (!hasId && hasMethod) {
      this.dispatch(frame.method as string, frame.params);
    }
  }

  private acceptServerRequest(rpcId: number | string, method: string, params: unknown): void {
    this.serverRequests.set(rpcId, { method, params });
    if (this.serverHandlers.size === 0) {
      /*
        没人接就压住，等订阅者起来。

        这个缓冲区只装"还没有界面接手"的请求：一旦有 handler，先把它整份
        派发掉再清空。上限只是防止订阅者始终不来时无限增长——真到了这个
        数量，说明连运行时都没在等这些请求了。
      */
      if (this.bufferedRequests.length >= MAX_BUFFERED_SERVER_REQUESTS) {
        const dropped = this.bufferedRequests.shift();
        if (dropped) this.cancelServerRequest(dropped.rpcId);
      }
      this.bufferedRequests.push({ method, params, rpcId });
      return;
    }
    for (const handler of this.serverHandlers) {
      handler(method, params, rpcId);
    }
    this.flushBufferedRequests();
  }

  /** 把压住的请求交给新订阅者；调用方保证此刻已经有 handler。 */
  private flushBufferedRequests(): void {
    if (this.serverHandlers.size === 0 || this.bufferedRequests.length === 0)
      return;
    const pending = this.bufferedRequests.splice(0);
    for (const item of pending) {
      // 期间已经被别处应答（例如断线重连后服务端撤回）的不再派发
      if (!this.serverRequests.has(item.rpcId)) continue;
      for (const handler of this.serverHandlers) {
        handler(item.method, item.params, item.rpcId);
      }
    }
  }

  /** 清掉压住的请求（断线或换账号时用；不替用户作答）。 */
  private dropBufferedRequests(): void {
    this.bufferedRequests.length = 0;
  }

  private settle(id: number, frame: { result?: unknown; error?: unknown }): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    const error = frame.error;
    if (error !== undefined && error !== null) {
      const failure = toRpcError(error);
      this.reportRequestFailure(entry, failure);
      entry.reject(failure);
      return;
    }
    entry.resolve(frame.result);
  }

  private dispatch(method: string, params: unknown): void {
    const set = this.notifications.get(method);
    if (!set || set.size === 0) return;
    for (const handler of [...set]) {
      try {
        handler(method, params);
      } catch (error) {
        // 单个订阅者抛错不能拖垮其余订阅者，但也不能静默丢弃：
        // 表现是界面莫名停在旧状态，没有日志就完全看不出原因
        log.warn('通知处理抛错', { method, ...describeError(error) });
        logEvent('stream.notify.error', 'warn', {
          scope: 'acp',
          method,
          error,
        });
      }
    }
  }

  /** 发一次请求；超时与断线都 reject。 */
  private call<T>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const startedAt = Date.now();
      /*
        所有出站请求的失败都从这里出去。

        以前只有少数调用点自己记日志：session/new、session/load 这类关键请求
        一旦断连、超时或被服务端拒绝，日志里可能一条都没有，界面只剩一句
        「连接失败」。统一放在这里，才能保证每个失败的 RPC 都有方法名、
        错误码与耗时，调用点忘了记也不会丢。
      */
      const fail = (error: Error, startedAtMs = startedAt): void => {
        this.reportRequestFailure({ method, startedAt: startedAtMs }, error);
        reject(error);
      };
      const transport = this.transport;
      if (!transport) {
        fail(new AcpError(AcpClientErrorCode.notConnected, method));
        return;
      }
      // initialize 自身发在 connecting 阶段，其余请求只在 ready 后允许
      if (method !== 'initialize' && this.currentPhase !== 'ready') {
        fail(new AcpError(AcpClientErrorCode.notConnected, method));
        return;
      }
      // 预算先算：超限的帧根本不应该写进 socket
      try {
        assertFrameSize(method, params);
      } catch (error) {
        fail(error instanceof Error ? error : new AcpError(REMOTE_REQUEST_TOO_LARGE));
        return;
      }

      const id = this.nextId++;
      const entry: PendingCall = {
        method,
        startedAt,
        resolve: value => resolve(value as T),
        reject,
        timer: undefined,
      };
      entry.timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        fail(new AcpError(AcpClientErrorCode.timeout, method));
      }, timeoutMs);
      this.pending.set(id, entry);

      try {
        this.sendFrame({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        this.pending.delete(id);
        if (entry.timer !== undefined) clearTimeout(entry.timer);
        fail(error instanceof Error ? error : new AcpError(AcpClientErrorCode.closed));
      }
    });
  }

  /**
   * 请求失败的统一日志。
   *
   * 连接没建好时的拒绝是重连期间的常态（界面已有「正在重连」），降到 info；
   * 超时与帧超限是真故障，升到 error；其余服务端拒绝用 warn。
   * 只记方法名、错误码与耗时，不记参数正文。
   */
  private reportRequestFailure(
    entry: { method: string; startedAt: number },
    error: unknown,
  ): void {
    const code = reasonOf(error);
    const notReady =
      (code === AcpClientErrorCode.notConnected ||
        code === AcpClientErrorCode.closed) &&
      (this.currentPhase === 'connecting' || this.currentPhase === 'reconnecting');
    const level = notReady
      ? 'info'
      : code === AcpClientErrorCode.timeout || code === REMOTE_REQUEST_TOO_LARGE
        ? 'error'
        : 'warn';
    logEvent('req.acp.result', level, {
      scope: 'acp',
      method: entry.method,
      code,
      ms: Date.now() - entry.startedAt,
      phase: this.currentPhase,
    });
  }

  /** 直接写 socket；预算检查对所有出站帧生效。 */
  private sendFrame(payload: Record<string, unknown>): void {
    const transport = this.transport;
    if (!transport) throw new AcpError(AcpClientErrorCode.notConnected);
    assertPayloadSize(payload);
    try {
      transport.send(payload);
    } catch (error) {
      if (error instanceof TransportError) {
        throw new AcpError(error.code, error.message);
      }
      throw error instanceof Error ? error : new AcpError(AcpClientErrorCode.closed);
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(error);
    }
  }
}

/* ---------------- 工具函数 ---------------- */

/** 把任意错误归一成可读的 code。 */
function reasonOf(error: unknown): string {
  if (error instanceof AcpError) return error.code;
  if (error instanceof TransportError) return error.code;
  const code = (error as { code?: unknown })?.code;
  if (typeof code === 'string') return code;
  // 票据层会直接抛带降级码的 Error（如 invalid_device_ticket），直接透传
  const message = (error as { message?: unknown })?.message;
  if (typeof message === 'string' && /^[a-z][a-z0-9_]*$/.test(message)) return message;
  return 'unknown_error';
}

/** JSON-RPC error 对象转成本地错误，保留 code/data 供上层映射文案。 */
function toRpcError(error: unknown): AcpError {
  if (error !== null && typeof error === 'object') {
    const { code, message, data } = error as {
      code?: unknown;
      message?: unknown;
      data?: unknown;
    };
    const value =
      typeof code === 'number' ? code : typeof code === 'string' ? code : 'acp_error';
    return new AcpError(String(value), typeof message === 'string' ? message : undefined, data);
  }
  return new AcpError('acp_error');
}

/** 创建客户端；生产代码只传 ticketProvider，其余为测试开关。 */
export function createAcpClient(options: AcpClientOptions): WebSocketAcpClient {
  return new WebSocketAcpClient(options);
}

/** 导出错误码常量，避免上层硬编码字符串。 */
export { TransportErrorCode };
export type { TransportCloseInfo };

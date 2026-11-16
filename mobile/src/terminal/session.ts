/**
 * [INPUT]: 依赖 api/terminal 的协议常量与状态校验，以及平台 WebSocket。
 * [OUTPUT]: TerminalSession —— 终端数据通道：attach/replay/ack、输入队列、接管与断线续传。
 * [POS]: 终端 WebSocket 的唯一实现；页面只订阅事件，不解析裸帧。
 * [PROTOCOL]: 地址 {httpBase}terminal，子协议 [monkeyai.terminal.v1, monkeyai.token.<ticket>]；
 *             服务端帧先 attached（带状态），再回放 output/size/exit，最后 replay_end。
 *             输入与输出都是 base64 字节流，不是明文。
 */

import {
  TERMINAL_FRAME_BYTES,
  TERMINAL_INPUT_BYTES,
  TERMINAL_MAX_COLS,
  TERMINAL_MAX_ROWS,
  TERMINAL_DEFAULT_COLS,
  TERMINAL_DEFAULT_ROWS,
  isTerminalSize,
  isTerminalUuid,
  parseTerminalState,
  type TerminalController,
  type TerminalSize,
  type TerminalState,
} from '../api/terminal';
import { uuidV4 } from '../lib/id';
import { t } from '../i18n';

/** 终端数据面路径；与 ACP 的 /acp 平级。 */
export const TERMINAL_PATH = '/terminal';
export const TERMINAL_SUBPROTOCOL = 'monkeyai.terminal.v1';
export const TERMINAL_TOKEN_SUBPROTOCOL_PREFIX = 'monkeyai.token.';
/** attach 到 replay_end 的上限；服务端自己 5 秒收 attach，这里留足余量。 */
export const TERMINAL_ATTACH_TIMEOUT_MS = 10_000;
/** 输入队列上限，和服务端一致；超过就拒绝，不把内存堆爆。 */
export const TERMINAL_INPUT_QUEUE_BYTES = 64 * 1024;

/* ---------------- 错误 ---------------- */

/** 终端层错误码；界面用 describeTerminalError 映射中文。 */
export type TerminalSessionErrorCode =
  | 'terminal_unavailable'
  | 'terminal_closed'
  | 'terminal_control_changed'
  | 'terminal_invalid_frame'
  | 'terminal_invalid_sequence'
  | 'terminal_invalid_input'
  | 'terminal_limit_reached'
  | 'terminal_history_lost'
  | 'terminal_stale_instance';

export class TerminalSessionError extends Error {
  constructor(
    readonly code: TerminalSessionErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'TerminalSessionError';
  }
}

/* ---------------- 帧类型 ---------------- */

export type TerminalAttachMode = 'observe' | 'control-if-free';

export interface TerminalClientAttachFrame {
  type: 'attach';
  sessionId: string;
  runtimeInstanceId: string;
  terminalId: string;
  viewId: string;
  viewGeneration: number;
  afterSeq: number;
  mode: TerminalAttachMode;
}

export interface TerminalClientAckFrame {
  type: 'ack';
  seq: number;
}

export interface TerminalClientInputFrame {
  type: 'input';
  inputSeq: number;
  controlGeneration: number;
  /** base64 后的 UTF-8 字节 */
  data: string;
}

export interface TerminalClientResizeFrame {
  type: 'resize';
  controlGeneration: number;
  cols: number;
  rows: number;
}

export interface TerminalClientClaimFrame {
  type: 'claim';
  expectedControlGeneration: number;
}

export interface TerminalClientReleaseFrame {
  type: 'release';
  controlGeneration: number;
}

export interface TerminalClientHeartbeatFrame {
  type: 'heartbeat';
  nonce: string;
}

export type TerminalClientFrame =
  | TerminalClientAttachFrame
  | TerminalClientAckFrame
  | TerminalClientInputFrame
  | TerminalClientResizeFrame
  | TerminalClientClaimFrame
  | TerminalClientReleaseFrame
  | TerminalClientHeartbeatFrame;

export interface TerminalAttachedFrame extends TerminalState {
  type: 'attached';
  attachmentId: string;
  viewId: string;
  viewGeneration: number;
  replayTo: number;
}

export interface TerminalServerFrameMap {
  attached: TerminalAttachedFrame;
  output: { type: 'output'; seq: number; data: string };
  size: { type: 'size'; seq: number } & TerminalSize;
  exit: {
    type: 'exit';
    seq: number;
    exitCode?: number;
    reason?: string;
    outputTruncated?: boolean;
  };
  replay_end: { type: 'replay_end'; seq: number };
  input_ack: { type: 'input_ack'; inputSeq: number; writtenBytes: number };
  control: {
    type: 'control';
    controlGeneration: number;
    controller?: TerminalController | null;
    pending: boolean;
  };
  heartbeat: { type: 'heartbeat'; nonce: string };
  error: {
    type: 'error';
    code: string;
    requestType: string;
    reason?: string;
    resource?: string;
    inputSeq?: number;
    writtenBytes?: number;
    outcomeUnknown?: boolean;
  };
}

export type TerminalServerFrame =
  TerminalServerFrameMap[keyof TerminalServerFrameMap];

/* ---------------- 编解码 ---------------- */

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_INDEX: Record<string, number> = (() => {
  const table: Record<string, number> = {};
  for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
    table[BASE64_ALPHABET[index]] = index;
  }
  return table;
})();

const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** UTF-8 字节 → base64。不用位运算，避免额外放开 lint 规则。 */
export function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index];
    const has1 = index + 1 < bytes.length;
    const has2 = index + 2 < bytes.length;
    const b1 = has1 ? bytes[index + 1] : 0;
    const b2 = has2 ? bytes[index + 2] : 0;
    out += BASE64_ALPHABET[Math.floor(b0 / 4)];
    out += BASE64_ALPHABET[(b0 % 4) * 16 + Math.floor(b1 / 16)];
    out += has1
      ? BASE64_ALPHABET[(b1 % 16) * 4 + Math.floor(b2 / 64)]
      : '=';
    out += has2 ? BASE64_ALPHABET[b2 % 64] : '=';
  }
  return out;
}

/** base64 → 字节；不合法的输入返回 null，调用方按协议错误处理。 */
export function decodeBase64(value: string): Uint8Array | null {
  if (value.length % 4 !== 0) return null;
  if (!BASE64_PATTERN.test(value)) return null;

  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 4) {
    const c0 = value[index];
    const c1 = value[index + 1];
    const c2 = value[index + 2];
    const c3 = value[index + 3];
    const v0 = BASE64_INDEX[c0];
    const v1 = BASE64_INDEX[c1];
    if (v0 === undefined || v1 === undefined) return null;
    bytes.push(v0 * 4 + Math.floor(v1 / 16));
    if (c2 === '=') continue;
    const v2 = BASE64_INDEX[c2];
    if (v2 === undefined) return null;
    bytes.push((v1 % 16) * 16 + Math.floor(v2 / 4));
    if (c3 === '=') continue;
    const v3 = BASE64_INDEX[c3];
    if (v3 === undefined) return null;
    bytes.push((v2 % 4) * 64 + v3);
  }
  return Uint8Array.from(bytes);
}

/** 字符串 → UTF-8 字节；孤立代理项按 U+FFFD 处理，与浏览器行为一致。 */
export function encodeUtf8(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    let code = text.codePointAt(index);
    if (code === undefined) continue;
    if (code > 0xffff) index += 1;
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;

    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 + Math.floor(code / 64));
      bytes.push(0x80 + (code % 64));
    } else if (code < 0x10000) {
      bytes.push(0xe0 + Math.floor(code / 4096));
      bytes.push(0x80 + (Math.floor(code / 64) % 64));
      bytes.push(0x80 + (code % 64));
    } else {
      bytes.push(0xf0 + Math.floor(code / 262144));
      bytes.push(0x80 + (Math.floor(code / 4096) % 64));
      bytes.push(0x80 + (Math.floor(code / 64) % 64));
      bytes.push(0x80 + (code % 64));
    }
  }
  return Uint8Array.from(bytes);
}

/**
 * 跨帧的 UTF-8 解码器。
 *
 * 服务端按字节切帧，一个汉字 / emoji 可能被拆到两帧里；
 * 不保留残缺字节就会在日志里看到大量「�」。
 */
export class Utf8Stream {
  private pending: number[] = [];

  write(bytes: Uint8Array): string {
    const all = this.pending.concat(Array.from(bytes));
    this.pending = [];

    const out: string[] = [];
    let index = 0;
    while (index < all.length) {
      const first = all[index];
      let need = 0;
      let code = 0;

      if (first < 0x80) {
        out.push(String.fromCodePoint(first));
        index += 1;
        continue;
      }
      if (first >= 0xc2 && first <= 0xdf) {
        need = 2;
        code = first - 0xc0;
      } else if (first >= 0xe0 && first <= 0xef) {
        need = 3;
        code = first - 0xe0;
      } else if (first >= 0xf0 && first <= 0xf4) {
        need = 4;
        code = first - 0xf0;
      } else {
        // 非法首字节：用替换字符吞掉，继续读后面的
        out.push('\ufffd');
        index += 1;
        continue;
      }

      if (index + need > all.length) {
        // 剩余字节不构成完整字符：留到下一帧
        this.pending = all.slice(index);
        break;
      }

      let valid = true;
      for (let offset = 1; offset < need; offset += 1) {
        const next = all[index + offset];
        if (next < 0x80 || next > 0xbf) {
          valid = false;
          break;
        }
        code = code * 64 + (next - 0x80);
      }

      const tooSmall =
        (need === 2 && code < 0x80) ||
        (need === 3 && code < 0x800) ||
        (need === 4 && code < 0x10000);
      const invalid =
        !valid ||
        tooSmall ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff);

      if (invalid) {
        out.push('\ufffd');
        index += 1;
        continue;
      }

      out.push(String.fromCodePoint(code));
      index += need;
    }

    return out.join('');
  }

  /** 丢掉跨帧残片；重连或清屏时调用。 */
  reset(): void {
    this.pending = [];
  }
}

/** 终端地址：保留 httpBase 的路径前缀，只换 scheme 并拼 /terminal。 */
export function buildTerminalUrl(httpBase: string, reattach = false): string {
  const trimmed = httpBase.trim();
  const secure = /^https:\/\//i.exec(trimmed);
  const plain = /^http:\/\//i.exec(trimmed);
  let scheme: string;
  let rest: string;
  if (secure) {
    scheme = 'wss://';
    rest = trimmed.slice(secure[0].length);
  } else if (plain) {
    scheme = 'ws://';
    rest = trimmed.slice(plain[0].length);
  } else {
    throw new TerminalSessionError(
      'terminal_unavailable',
      'http_base must be http(s)',
    );
  }
  const base = rest.replace(/\/+$/, '');
  if (!base) {
    throw new TerminalSessionError('terminal_unavailable', 'http_base has no host');
  }
  const query = reattach ? '?reattach=1' : '';
  return `${scheme}${base}${TERMINAL_PATH}${query}`;
}

/** 子协议：版本 + 票据；RN 的 WebSocket 不能带自定义头，票据只能走这里。 */
export function terminalProtocols(ticket: string): [string, string] {
  return [TERMINAL_SUBPROTOCOL, `${TERMINAL_TOKEN_SUBPROTOCOL_PREFIX}${ticket}`];
}

/* ---------------- 服务端帧校验 ---------------- */

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function positive(value: unknown): value is number {
  return count(value) && value > 0;
}

/**
 * 解析并校验一帧服务端消息。
 *
 * 任何字段不符合协议都返回 null：调用方把它当成协议错误，而不是猜测性显示。
 */
export function parseTerminalServerFrame(
  value: unknown,
): TerminalServerFrame | null {
  const frame = record(value);
  if (!frame || typeof frame.type !== 'string') return null;

  switch (frame.type) {
    case 'attached': {
      const state = parseTerminalState(frame);
      if (!state) return null;
      if (!isTerminalUuid(frame.attachmentId)) return null;
      if (!isTerminalUuid(frame.viewId)) return null;
      if (!count(frame.viewGeneration)) return null;
      if (!count(frame.replayTo) || frame.replayTo > state.lastSeq) return null;
      return {
        ...state,
        type: 'attached',
        attachmentId: frame.attachmentId,
        viewId: frame.viewId,
        viewGeneration: frame.viewGeneration,
        replayTo: frame.replayTo,
      };
    }
    case 'output': {
      if (!positive(frame.seq)) return null;
      if (typeof frame.data !== 'string') return null;
      if (decodeBase64(frame.data) === null) return null;
      return { type: 'output', seq: frame.seq, data: frame.data };
    }
    case 'size': {
      if (!positive(frame.seq)) return null;
      if (!isTerminalSize(frame)) return null;
      return { type: 'size', seq: frame.seq, cols: frame.cols, rows: frame.rows };
    }
    case 'exit': {
      if (!positive(frame.seq)) return null;
      if (frame.exitCode !== undefined && !Number.isSafeInteger(frame.exitCode)) {
        return null;
      }
      if (frame.reason !== undefined && typeof frame.reason !== 'string') return null;
      if (
        frame.outputTruncated !== undefined &&
        typeof frame.outputTruncated !== 'boolean'
      ) {
        return null;
      }
      const exit: TerminalServerFrameMap['exit'] = {
        type: 'exit',
        seq: frame.seq,
      };
      if (typeof frame.exitCode === 'number') exit.exitCode = frame.exitCode;
      if (typeof frame.reason === 'string') exit.reason = frame.reason;
      if (typeof frame.outputTruncated === 'boolean') {
        exit.outputTruncated = frame.outputTruncated;
      }
      return exit;
    }
    case 'replay_end': {
      if (!count(frame.seq)) return null;
      return { type: 'replay_end', seq: frame.seq };
    }
    case 'input_ack': {
      if (!positive(frame.inputSeq)) return null;
      if (
        !count(frame.writtenBytes) ||
        frame.writtenBytes > TERMINAL_INPUT_BYTES
      ) {
        return null;
      }
      return {
        type: 'input_ack',
        inputSeq: frame.inputSeq,
        writtenBytes: frame.writtenBytes,
      };
    }
    case 'control': {
      if (!count(frame.controlGeneration)) return null;
      if (typeof frame.pending !== 'boolean') return null;
      const controller = frame.controller;
      if (controller !== undefined && controller !== null) {
        const item = record(controller);
        if (!item || !isTerminalUuid(item.attachmentId)) return null;
        if (typeof item.name !== 'string') return null;
      }
      const control: TerminalServerFrameMap['control'] = {
        type: 'control',
        controlGeneration: frame.controlGeneration,
        pending: frame.pending,
      };
      if (controller === null) control.controller = null;
      if (controller !== undefined && controller !== null) {
        const item = controller as Record<string, unknown>;
        control.controller = {
          attachmentId: item.attachmentId as string,
          name: item.name as string,
        };
      }
      return control;
    }
    case 'heartbeat': {
      if (!isTerminalUuid(frame.nonce)) return null;
      return { type: 'heartbeat', nonce: frame.nonce };
    }
    case 'error': {
      if (typeof frame.code !== 'string' || frame.code.length === 0) return null;
      if (typeof frame.requestType !== 'string') return null;
      if (frame.reason !== undefined && typeof frame.reason !== 'string') return null;
      if (frame.resource !== undefined && typeof frame.resource !== 'string') {
        return null;
      }
      if (frame.inputSeq !== undefined && !positive(frame.inputSeq)) return null;
      if (
        frame.writtenBytes !== undefined &&
        (!count(frame.writtenBytes) || frame.writtenBytes > TERMINAL_INPUT_BYTES)
      ) {
        return null;
      }
      if (
        frame.outcomeUnknown !== undefined &&
        typeof frame.outcomeUnknown !== 'boolean'
      ) {
        return null;
      }
      const error: TerminalServerFrameMap['error'] = {
        type: 'error',
        code: frame.code,
        requestType: frame.requestType,
      };
      if (typeof frame.reason === 'string') error.reason = frame.reason;
      if (typeof frame.resource === 'string') error.resource = frame.resource;
      if (typeof frame.inputSeq === 'number') error.inputSeq = frame.inputSeq;
      if (typeof frame.writtenBytes === 'number') {
        error.writtenBytes = frame.writtenBytes;
      }
      if (typeof frame.outcomeUnknown === 'boolean') {
        error.outcomeUnknown = frame.outcomeUnknown;
      }
      return error;
    }
    default:
      return null;
  }
}

/* ---------------- 会话状态 ---------------- */

export type TerminalConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'offline'
  | 'closed';

export interface TerminalSessionState {
  phase: TerminalConnectionPhase;
  attached: boolean;
  /** 当前连接是否持有输入控制权 */
  controlling: boolean;
  controlGeneration: number;
  controller: TerminalController | null;
  controlPending: boolean;
  cols: number;
  rows: number;
  exitCode?: number;
  exitReason?: string;
  outputTruncated: boolean;
  lastError?: string;
}

export interface TerminalExitInfo {
  exitCode?: number;
  reason?: string;
  outputTruncated: boolean;
}

export interface TerminalErrorInfo {
  code: string;
  requestType: string;
  reason?: string;
  inputSeq?: number;
}

export interface TerminalControlInfo {
  controlGeneration: number;
  controller: TerminalController | null;
  pending: boolean;
}

/** 订阅表；页面按需接，未接的事件不影响协议推进。 */
export interface TerminalSessionEvents {
  output: (data: string) => void;
  exit: (info: TerminalExitInfo) => void;
  control: (info: TerminalControlInfo) => void;
  error: (info: TerminalErrorInfo) => void;
  state: (state: TerminalSessionState) => void;
}

type TerminalEventName = keyof TerminalSessionEvents;

export interface TerminalSessionOptions {
  httpBase: string;
  ticket: string;
  sessionId: string;
  runtimeInstanceId: string;
  terminalId: string;
  /** 测试注入；默认用全局 WebSocket */
  createSocket?: (url: string, protocols: string[]) => WebSocket;
  /** 默认自动重连；测试可关掉，手动控制重连时机 */
  autoReconnect?: boolean;
  attachTimeoutMs?: number;
}

/** 重连退避：250ms 起，翻倍到 5 秒。 */
const RECONNECT_BASE_MS = 250;
const RECONNECT_MAX_MS = 5_000;

/**
 * 一条终端连接。
 *
 * 生命周期：connect → attached → (回放 output/size/exit) → replay_end → ready。
 * 断线后自动重连，URL 带 reattach=1，attach 的 afterSeq 用最后收到的序号，
 * 服务端只补发缺的那一段。
 */
export class TerminalSession {
  private readonly options: TerminalSessionOptions;
  private readonly createSocket: (url: string, protocols: string[]) => WebSocket;
  private readonly autoReconnect: boolean;
  private readonly attachTimeoutMs: number;

  private socket: WebSocket | null = null;
  /** 已发过 attach 的 view 编号；每次连接 +1，服务端据此拒绝旧连接 */
  private viewGeneration = 0;
  private readonly viewId: string;
  private attachmentId = '';
  private lastSeq = 0;
  private info: TerminalState | null = null;

  private phase: TerminalConnectionPhase = 'idle';
  private controlGeneration = 0;
  private controller: TerminalController | null = null;
  private controlPending = false;
  private cols = TERMINAL_DEFAULT_COLS;
  private rows = TERMINAL_DEFAULT_ROWS;
  private exited = false;
  private exitCode: number | undefined;
  private exitReason: string | undefined;
  private outputTruncated = false;
  private lastError: string | undefined;

  private connecting: Promise<void> | null = null;
  private waiter: {
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;
  private attachTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;

  private closedByUser = false;
  private reconnectBlocked = false;

  private inputQueue: Array<{ data: string; bytes: number }> = [];
  private inputQueuedBytes = 0;
  private inputSeq = 0;
  private inputInflight: { seq: number; bytes: number } | null = null;
  private readonly utf8 = new Utf8Stream();
  /** 本次连接用的模式；自动重连沿用它，不擅自升级成控制模式 */
  private attachMode: TerminalAttachMode = 'control-if-free';

  private readonly listeners = new Map<
    TerminalEventName,
    Set<(payload: never) => void>
  >();

  constructor(options: TerminalSessionOptions) {
    this.options = options;
    this.createSocket =
      options.createSocket ??
      ((url, protocols) => new WebSocket(url, protocols));
    this.autoReconnect = options.autoReconnect ?? true;
    this.attachTimeoutMs = options.attachTimeoutMs ?? TERMINAL_ATTACH_TIMEOUT_MS;
    // viewId 只标识「同一个视图」，同一次会话内复用；重连靠 viewGeneration 递增
    this.viewId = uuidV4();
  }

  /* ---------- 订阅 ---------- */

  on<K extends TerminalEventName>(
    event: K,
    listener: TerminalSessionEvents[K],
  ): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const entry = listener as (payload: never) => void;
    set.add(entry);
    return () => {
      set?.delete(entry);
    };
  }

  private emit<K extends TerminalEventName>(
    event: K,
    payload: Parameters<TerminalSessionEvents[K]>[0],
  ): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      (listener as (payload: unknown) => void)(payload);
    }
  }

  /* ---------- 只读快照 ---------- */

  get snapshot(): TerminalSessionState {
    const state: TerminalSessionState = {
      phase: this.phase,
      attached: this.attachmentId !== '',
      controlling: this.canInput,
      controlGeneration: this.controlGeneration,
      controller: this.controller,
      controlPending: this.controlPending,
      cols: this.cols,
      rows: this.rows,
      outputTruncated: this.outputTruncated,
    };
    if (this.exitCode !== undefined) state.exitCode = this.exitCode;
    if (this.exitReason !== undefined) state.exitReason = this.exitReason;
    if (this.lastError !== undefined) state.lastError = this.lastError;
    return state;
  }

  /** 最近一次 attached 带来的终端状态；界面用它显示 shell / 标题。 */
  get terminal(): TerminalState | null {
    return this.info;
  }

  /** 有控制权才允许发输入与 resize。 */
  get canInput(): boolean {
    return (
      this.phase === 'ready' &&
      !this.exited &&
      !this.controlPending &&
      this.attachmentId !== '' &&
      this.controller?.attachmentId === this.attachmentId
    );
  }

  /* ---------- 连接 ---------- */

  /** 建立连接并等 replay_end；重复调用共享同一次连接。 */
  connect(mode: TerminalAttachMode = 'control-if-free'): Promise<void> {
    if (this.closedByUser) {
      return Promise.reject(new TerminalSessionError('terminal_closed'));
    }
    if (this.phase === 'ready') return Promise.resolve();
    if (this.connecting) return this.connecting;

    this.attachMode = mode;
    const task = this.open(mode);
    this.connecting = task;
    const clear = (): void => {
      if (this.connecting === task) this.connecting = null;
    };
    task.then(clear, clear);
    return task;
  }

  private async open(mode: TerminalAttachMode): Promise<void> {
    this.detachSocket();
    this.phase = 'connecting';
    this.reconnectBlocked = false;
    this.utf8.reset();
    this.emitState();

    const reattach = this.viewGeneration > 0;
    this.viewGeneration += 1;

    const url = buildTerminalUrl(this.options.httpBase, reattach);
    const protocols = terminalProtocols(this.options.ticket);
    let socket: WebSocket;
    try {
      socket = this.createSocket(url, protocols);
    } catch (error) {
      this.phase = 'offline';
      this.lastError = 'terminal_unavailable';
      this.emitState();
      this.scheduleReconnect();
      throw new TerminalSessionError(
        'terminal_unavailable',
        error instanceof Error ? error.message : undefined,
      );
    }
    this.socket = socket;

    return new Promise<void>((resolve, reject) => {
      this.waiter = { resolve, reject };
      this.attachTimer = setTimeout(() => {
        if (this.socket !== socket || this.phase === 'ready') return;
        this.lastError = 'terminal_unavailable';
        this.abort(socket, 'terminal_unavailable');
      }, this.attachTimeoutMs);

      socket.addEventListener('open', () => {
        if (this.socket !== socket) return;
        this.transmit({
          type: 'attach',
          sessionId: this.options.sessionId,
          runtimeInstanceId: this.options.runtimeInstanceId,
          terminalId: this.options.terminalId,
          viewId: this.viewId,
          viewGeneration: this.viewGeneration,
          afterSeq: this.lastSeq,
          mode,
        });
      });

      socket.addEventListener('message', event => {
        if (this.socket !== socket) return;
        this.receive(socket, event.data);
      });

      socket.addEventListener('error', () => {
        // 真正的结论由 close 给出，这里只记录原因
        if (this.socket !== socket) return;
        this.lastError = 'terminal_unavailable';
      });

      socket.addEventListener('close', () => {
        if (this.socket !== socket) return;
        this.onSocketClosed(socket);
      });
    });
  }

  private receive(socket: WebSocket, data: unknown): void {
    if (typeof data !== 'string') {
      this.abort(socket, 'terminal_invalid_frame');
      return;
    }
    if (encodeUtf8(data).length > TERMINAL_FRAME_BYTES) {
      this.abort(socket, 'terminal_invalid_frame');
      return;
    }

    let frame: TerminalServerFrame | null = null;
    try {
      frame = parseTerminalServerFrame(JSON.parse(data));
    } catch {
      frame = null;
    }
    if (!frame) {
      this.abort(socket, 'terminal_invalid_frame');
      return;
    }
    this.handle(socket, frame);
  }

  private handle(socket: WebSocket, frame: TerminalServerFrame): void {
    switch (frame.type) {
      case 'attached': {
        if (
          frame.sessionId !== this.options.sessionId ||
          frame.runtimeInstanceId !== this.options.runtimeInstanceId ||
          frame.terminalId !== this.options.terminalId ||
          frame.viewId !== this.viewId
        ) {
          this.abort(socket, 'terminal_stale_instance');
          return;
        }
        this.attachmentId = frame.attachmentId;
        this.info = frame;
        if (frame.controlGeneration >= this.controlGeneration) {
          this.controlGeneration = frame.controlGeneration;
          this.controller = frame.controller ?? null;
          this.controlPending = frame.controlPending === true;
        }
        this.cols = frame.cols;
        this.rows = frame.rows;
        this.outputTruncated = frame.outputTruncated === true;
        if (frame.state === 'exited' || frame.state === 'closed' || frame.state === 'failed') {
          this.exited = true;
        }
        this.emitState();
        return;
      }

      case 'output': {
        if (!this.expectSeq(socket, frame.seq)) return;
        const bytes = decodeBase64(frame.data);
        if (!bytes) {
          this.abort(socket, 'terminal_invalid_frame');
          return;
        }
        const text = this.utf8.write(bytes);
        this.lastSeq = frame.seq;
        if (text.length > 0) this.emit('output', text);
        this.transmit({ type: 'ack', seq: this.lastSeq });
        return;
      }

      case 'size': {
        if (!this.expectSeq(socket, frame.seq)) return;
        this.cols = frame.cols;
        this.rows = frame.rows;
        this.lastSeq = frame.seq;
        this.transmit({ type: 'ack', seq: this.lastSeq });
        this.emitState();
        return;
      }

      case 'exit': {
        if (!this.expectSeq(socket, frame.seq)) return;
        this.exited = true;
        this.exitCode = frame.exitCode;
        this.exitReason = frame.reason;
        this.outputTruncated =
          this.outputTruncated || frame.outputTruncated === true;
        this.lastSeq = frame.seq;
        this.clearInput();
        this.emit('exit', {
          exitCode: frame.exitCode,
          reason: frame.reason,
          outputTruncated: this.outputTruncated,
        });
        this.transmit({ type: 'ack', seq: this.lastSeq });
        this.emitState();
        return;
      }

      case 'replay_end': {
        if (this.attachmentId === '') {
          this.abort(socket, 'terminal_invalid_frame');
          return;
        }
        if (frame.seq > this.lastSeq) {
          this.abort(socket, 'terminal_invalid_sequence');
          return;
        }
        this.phase = 'ready';
        this.retryAttempt = 0;
        this.clearAttachTimer();
        const waiter = this.waiter;
        this.waiter = null;
        waiter?.resolve();
        this.transmit({ type: 'ack', seq: this.lastSeq });
        // 分块输入可能还没发完，拿到 ready 后继续
        this.pumpInput();
        this.emitState();
        return;
      }

      case 'input_ack': {
        if (!this.inputInflight) return;
        if (this.inputInflight.seq !== frame.inputSeq) {
          this.abort(socket, 'terminal_invalid_sequence');
          return;
        }
        this.inputInflight = null;
        this.pumpInput();
        return;
      }

      case 'control': {
        if (frame.controlGeneration < this.controlGeneration) return;
        this.controlGeneration = frame.controlGeneration;
        this.controller = frame.controller ?? null;
        this.controlPending = frame.pending;
        if (!this.canInput) this.clearInput();
        this.emit('control', {
          controlGeneration: frame.controlGeneration,
          controller: this.controller,
          pending: frame.pending,
        });
        this.pumpInput();
        this.emitState();
        return;
      }

      case 'heartbeat': {
        // 服务端 ping：原样把 nonce 送回去
        this.transmit({ type: 'heartbeat', nonce: frame.nonce });
        return;
      }

      case 'error': {
        this.lastError = frame.code;
        if (
          frame.code === 'terminal_history_lost' ||
          frame.code === 'terminal_stale_instance'
        ) {
          this.reconnectBlocked = true;
        }
        if (frame.requestType === 'input') {
          this.clearInput();
        }
        this.emit('error', {
          code: frame.code,
          requestType: frame.requestType,
          reason: frame.reason,
          inputSeq: frame.inputSeq,
        });
        if (frame.requestType === 'attach') {
          const waiter = this.waiter;
          this.waiter = null;
          this.clearAttachTimer();
          waiter?.reject(new TerminalSessionError('terminal_unavailable'));
          this.phase = 'offline';
          this.emitState();
        }
        return;
      }
    }
  }

  /** 序号必须严格连续；跳号说明回放断了，继续显示会错乱。 */
  private expectSeq(socket: WebSocket, seq: number): boolean {
    if (seq !== this.lastSeq + 1) {
      this.abort(socket, 'terminal_invalid_sequence');
      return false;
    }
    return true;
  }

  private onSocketClosed(socket: WebSocket): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.attachmentId = '';
    this.clearAttachTimer();
    // 未确认的输入不能跨连接重发：只清队列，避免命令被执行两次
    this.clearInput();

    this.phase = this.closedByUser || this.exited ? 'closed' : 'offline';
    if (!this.closedByUser && !this.exited && this.lastError === undefined) {
      this.lastError = 'terminal_unavailable';
    }

    const waiter = this.waiter;
    this.waiter = null;
    waiter?.reject(
      new TerminalSessionError(
        this.closedByUser ? 'terminal_closed' : 'terminal_unavailable',
      ),
    );
    this.emitState();

    if (!this.closedByUser && !this.exited && !this.reconnectBlocked) {
      this.scheduleReconnect();
    }
  }

  /** 主动断开并清理；之后不会再自动重连。 */
  close(): void {
    if (this.closedByUser) return;
    this.closedByUser = true;
    this.reconnectBlocked = true;
    this.clearRetry();
    this.clearAttachTimer();
    this.clearInput();

    const waiter = this.waiter;
    this.waiter = null;
    waiter?.reject(new TerminalSessionError('terminal_closed'));

    const socket = this.socket;
    this.socket = null;
    this.attachmentId = '';
    if (socket) {
      try {
        socket.close();
      } catch {
        // 已经断了也当作关闭成功
      }
    }

    this.phase = 'closed';
    this.emitState();
  }

  /* ---------- 输入 ---------- */

  /**
   * 发一段命令文本。
   *
   * 字节流按 TERMINAL_INPUT_BYTES 切块，等上一块 input_ack 再发下一块；
   * 没有控制权时直接拒绝，界面据此提示「输入控制权已变更」。
   */
  send(data: string): void {
    if (data.length === 0) return;
    if (!this.canInput) {
      throw new TerminalSessionError('terminal_control_changed');
    }
    const bytes = encodeUtf8(data);
    if (this.inputQueuedBytes + bytes.length > TERMINAL_INPUT_QUEUE_BYTES) {
      throw new TerminalSessionError('terminal_limit_reached');
    }
    for (
      let offset = 0;
      offset < bytes.length;
      offset += TERMINAL_INPUT_BYTES
    ) {
      const slice = bytes.slice(offset, offset + TERMINAL_INPUT_BYTES);
      this.inputQueue.push({ data: encodeBase64(slice), bytes: slice.length });
    }
    this.inputQueuedBytes += bytes.length;
    this.pumpInput();
    this.emitState();
  }

  /** 改尺寸；只影响服务端 pty 与后续输出换行。 */
  resize(cols: number, rows: number): void {
    if (
      !Number.isSafeInteger(cols) ||
      cols < 2 ||
      cols > TERMINAL_MAX_COLS ||
      !Number.isSafeInteger(rows) ||
      rows < 1 ||
      rows > TERMINAL_MAX_ROWS
    ) {
      throw new TerminalSessionError('terminal_invalid_input', t('api.term.badSize'));
    }
    this.cols = cols;
    this.rows = rows;
    if (this.canInput) {
      this.transmit({
        type: 'resize',
        controlGeneration: this.controlGeneration,
        cols,
        rows,
      });
    }
    this.emitState();
  }

  /** 请求接管输入；服务端按 controlGeneration 裁决。 */
  claim(): void {
    if (this.phase !== 'ready' || this.attachmentId === '') return;
    this.transmit({
      type: 'claim',
      expectedControlGeneration: this.controlGeneration,
    });
  }

  /** 主动交还输入控制权。 */
  release(): void {
    if (!this.canInput) return;
    this.transmit({
      type: 'release',
      controlGeneration: this.controlGeneration,
    });
  }

  private pumpInput(): void {
    if (!this.canInput || this.inputInflight || this.inputQueue.length === 0) {
      return;
    }
    const chunk = this.inputQueue[0];
    if (!chunk) return;
    const seq = this.inputSeq + 1;
    const sent = this.transmit({
      type: 'input',
      inputSeq: seq,
      controlGeneration: this.controlGeneration,
      data: chunk.data,
    });
    // 发送失败就留在队列里：等连接恢复或拿到控制权时再发，不能悄悄丢命令
    if (!sent) return;
    this.inputQueue.shift();
    this.inputQueuedBytes = Math.max(0, this.inputQueuedBytes - chunk.bytes);
    this.inputSeq = seq;
    this.inputInflight = { seq, bytes: chunk.bytes };
  }

  private clearInput(): void {
    this.inputQueue = [];
    this.inputQueuedBytes = 0;
    this.inputInflight = null;
  }

  /* ---------- 内部 ---------- */

  private transmit(frame: TerminalClientFrame): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) return false;
    let text: string;
    try {
      text = JSON.stringify(frame);
    } catch {
      return false;
    }
    if (encodeUtf8(text).length > TERMINAL_FRAME_BYTES) return false;
    try {
      socket.send(text);
      return true;
    } catch {
      return false;
    }
  }

  /** 协议错误：先让界面看到原因，再断开；close 回调负责决定是否重连。 */
  private abort(socket: WebSocket, code: TerminalSessionErrorCode): void {
    if (this.socket !== socket) return;
    this.lastError = code;
    if (
      code === 'terminal_invalid_sequence' ||
      code === 'terminal_history_lost' ||
      code === 'terminal_stale_instance'
    ) {
      this.reconnectBlocked = true;
    }
    this.emit('error', { code, requestType: 'socket' });
    const waiter = this.waiter;
    this.waiter = null;
    this.clearAttachTimer();
    waiter?.reject(new TerminalSessionError(code));
    try {
      socket.close();
    } catch {
      // 断开失败也会走 close 回调或直接停在 offline
    }
  }

  private scheduleReconnect(): void {
    if (this.retryTimer !== null || this.closedByUser || this.exited) return;
    if (!this.autoReconnect || this.reconnectBlocked) return;
    const delay = Math.min(
      RECONNECT_BASE_MS * 2 ** this.retryAttempt,
      RECONNECT_MAX_MS,
    );
    this.retryAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.closedByUser || this.socket !== null) return;
      this.connect(this.attachMode).catch(() => {
        // connect 内部失败时会在 close 回调里再排一次；这里只吞掉 Promise
      });
    }, delay);
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearAttachTimer(): void {
    if (this.attachTimer !== null) {
      clearTimeout(this.attachTimer);
      this.attachTimer = null;
    }
  }

  /** 换 socket 前清理旧连接，避免两个 socket 同时推进序号。 */
  private detachSocket(): void {
    const socket = this.socket;
    this.socket = null;
    this.attachmentId = '';
    if (socket) {
      try {
        socket.close();
      } catch {
        // 忽略：旧连接已经失效
      }
    }
  }

  private emitState(): void {
    this.emit('state', this.snapshot);
  }
}

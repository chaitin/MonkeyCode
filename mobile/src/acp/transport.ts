/**
 * [INPUT]: 依赖 src/config 的 ACP 路径与子协议常量、src/acp/frame 的出站帧预算。
 * [OUTPUT]: 导出 buildAcpUrl 与 openTransport —— 纯 WebSocket 连接，不含 JSON-RPC 语义。
 * [POS]: ACP 传输层最外圈；上层只关心「连上/断开」和「收字符串帧」，方法路由在 client.ts。
 * [PROTOCOL]: 子协议必须是 [monkeyai.v1, monkeyai.token.<ticket>]；服务端必须回选 monkeyai.v1。
 */

import { Platform } from 'react-native';
import { createLogger } from '../lib/log';
import { logEvent } from '../log';
import {
  REMOTE_ACP_FRAME_BYTES,
  RUNTIME_ACP_PATH,
  RUNTIME_ACP_SUBPROTOCOL,
  RUNTIME_TOKEN_SUBPROTOCOL_PREFIX,
} from '../config';
import { FrameTooLargeError, REMOTE_REQUEST_TOO_LARGE, utf8Bytes } from './frame';

/** 握手最多等 10 秒；超过就按连接失败处理，交给上层退避。 */
const log = createLogger('acp-ws');

export const TRANSPORT_CONNECT_TIMEOUT_MS = 10_000;

/** 传输层错误码（非服务端下发）。 */
export const TransportErrorCode = {
  invalidBase: 'invalid_http_base',
  connectTimeout: 'connect_timeout',
  protocolMismatch: 'protocol_mismatch',
  invalidFrame: 'invalid_frame',
  notOpen: 'transport_not_open',
  tooLarge: REMOTE_REQUEST_TOO_LARGE,
  /** 升级请求被服务端按普通 HTTP 拒掉（4xx/5xx），不是网络问题 */
  rejected: 'handshake_rejected',
  /** 上面那类里的特例：来源校验失败，且本平台会丢掉 Origin 端口 */
  originPort: 'handshake_origin_port',
} as const;

export type TransportErrorCodeValue =
  (typeof TransportErrorCode)[keyof typeof TransportErrorCode];

/** 传输层失败。code 用于上层决定是否重试与界面文案。 */
export class TransportError extends Error {
  constructor(
    readonly code: TransportErrorCodeValue,
    message?: string,
    /** 握手被拒时服务端回的 HTTP 状态码 */
    readonly status?: number,
  ) {
    super(message ?? code);
    this.name = 'TransportError';
  }
}

export interface TransportCloseInfo {
  code: number;
  reason: string;
  wasClean: boolean;
}

export interface OpenTransportOptions {
  /** 票据里的 http_base，形如 http://host/api/v1/endpoints/<uuid>/proxy/ */
  httpBase: string;
  /** 一次性设备票据；只能通过子协议传递，RN 的 WebSocket 不能带自定义头 */
  ticket: string;
  /** 收到文本帧时回调；JSON 解析在上层做 */
  onMessage: (text: string) => void;
  /** 非主动关闭时回调；主动 close() 不会再触发 */
  onClose: (info: TransportCloseInfo) => void;
  onError: (error: Error) => void;
}

export interface Transport {
  /** 握手成功（含子协议校验）后 resolve；任何失败都 reject */
  readonly opened: Promise<void>;
  readonly url: string;
  /** 发送一帧；超预算抛 FrameTooLargeError，未连上抛 TransportError */
  send(payload: unknown): void;
  /** 幂等关闭；主动关闭不触发 onClose */
  close(): void;
}

/**
 * 把票据的 http_base 换成 ACP 的 ws 地址。
 *
 * http_base 自带路径前缀（…/proxy/），必须原样保留：
 * 先把 scheme 换成 ws/wss，再去掉末尾所有斜杠，最后拼 RUNTIME_ACP_PATH，
 * 因此既不会丢前缀，也不会出现 `//acp` 这种双斜杠。
 */
export function buildAcpUrl(httpBase: string): string {
  const trimmed = httpBase.trim();
  let scheme: string;
  let rest: string;
  const secure = /^https:\/\//i.exec(trimmed);
  const plain = /^http:\/\//i.exec(trimmed);
  if (secure) {
    scheme = 'wss://';
    rest = trimmed.slice(secure[0].length);
  } else if (plain) {
    scheme = 'ws://';
    rest = trimmed.slice(plain[0].length);
  } else {
    throw new TransportError(TransportErrorCode.invalidBase, 'http_base must be http(s)');
  }
  // 只去掉结尾的斜杠：中间路径必须保留，查询串与 fragment 不属于票据地址
  const base = rest.replace(/\/+$/, '');
  if (!base) {
    throw new TransportError(TransportErrorCode.invalidBase, 'http_base has no host');
  }
  const path = RUNTIME_ACP_PATH.startsWith('/') ? RUNTIME_ACP_PATH : `/${RUNTIME_ACP_PATH}`;
  return `${scheme}${base}${path}`;
}

/** 服务端应回选的子协议；回选别的说明中间层改写了握手。 */
export function expectedProtocols(ticket: string): [string, string] {
  return [RUNTIME_ACP_SUBPROTOCOL, `${RUNTIME_TOKEN_SUBPROTOCOL_PREFIX}${ticket}`];
}

/** 握手时自拼 Origin 且**不带端口**的平台。 */
const PORT_DROPPING_PLATFORMS = new Set(['harmony', 'harmonyos', 'ohos']);

/** 这台运行时会不会把 Origin 的端口丢掉。 */
export function runtimeDropsOriginPort(platform: string): boolean {
  return PORT_DROPPING_PLATFORMS.has(platform.trim().toLowerCase());
}

/**
 * http_base 是否用了非默认端口。
 *
 * 只有非默认端口才谈得上「丢端口」：80/443 拼不拼端口，字符串都是同一个。
 */
export function hasNonDefaultPort(httpBase: string): boolean {
  const matched = /^(https?):\/\/([^/?#]*)/i.exec(httpBase.trim());
  if (!matched) return false;
  const port = /:(\d+)$/.exec(matched[2])?.[1];
  if (!port) return false;
  return Number(port) !== (matched[1].toLowerCase() === 'https' ? 443 : 80);
}

/**
 * 从 RN 的 websocket error 事件里取服务端 HTTP 状态码。
 *
 * 鸿蒙会把 netstack 的错误对象整个 stringify 过来：`{"code":200,"data":"403"}`，
 * 其中 code 恒为 200（表示「拿到了 HTTP 响应」），真正的状态码在 data 里。
 * Android 给的是别的形状，所以 JSON 解析失败时再退回正则兜底，
 * 并且只认 4xx/5xx——把 200 当成错误码会让所有失败都被误解。
 */
export function handshakeStatus(message: string | undefined | null): number | null {
  if (!message) return null;
  try {
    const parsed = JSON.parse(message) as { data?: unknown };
    const raw = parsed?.data;
    const status = typeof raw === 'number' ? raw : Number(raw);
    if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
  } catch {
    /* 非 JSON：走下面的正则 */
  }
  const matched = /\b([45]\d{2})\b/.exec(message);
  return matched ? Number(matched[1]) : null;
}

/**
 * 握手被拒时的错误。
 *
 * 403 加上「本平台丢端口、地址又是非默认端口」就是那个已知的系统库缺陷：
 * 单列一个码，界面才能给出「不是权限问题，是来源校验没通过」这种能行动的说明，
 * 而不是让用户去改服务器权限。
 */
function rejectedError(
  status: number,
  httpBase: string,
  platform: string,
): TransportError {
  if (status === 403 && runtimeDropsOriginPort(platform) && hasNonDefaultPort(httpBase)) {
    return new TransportError(
      TransportErrorCode.originPort,
      `握手被拒 403：运行时不把端口写进 Origin`,
      status,
    );
  }
  return new TransportError(
    TransportErrorCode.rejected,
    `握手被服务端拒绝 ${status}`,
    status,
  );
}

/** 把 message 事件的 data 归一成文本；RN 正常给字符串。 */
function frameText(data: unknown): string | null {
  if (typeof data === 'string') return data;
  if (typeof TextDecoder !== 'undefined' && data instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(data));
  }
  return null;
}

/**
 * 打开一条 ACP WebSocket。
 *
 * 返回的句柄立刻可用（可在握手期间 close）；握手结果通过 opened 通知：
 * - 10 秒内没 open → reject connect_timeout
 * - open 了但服务端回选的子协议不是 monkeyai.v1 → reject protocol_mismatch 并关连接
 */
export function openTransport(options: OpenTransportOptions): Transport {
  const url = buildAcpUrl(options.httpBase);
  const protocols = expectedProtocols(options.ticket);
  log.info('打开 WebSocket', { url, protocols: [protocols[0], 'monkeyai.token.<hidden>'] });
  const openedAt = Date.now();
  const ws = new WebSocket(url, protocols);
  let closed = false;
  let opened = false;
  let settled = false;
  /**
   * 握手期间收到的 error 事件里的 message。
   *
   * 这条是「被服务端拒掉」的唯一线索：鸿蒙把 HTTP 状态码塞在
   * `{"code":200,"data":"403"}` 里，而随后的 close 事件只有 1006，
   * 不带任何状态。丢掉它就永远只能说「closed before open」。
   */
  let handshakeError: string | null = null;

  let resolveOpened: () => void = () => {};
  let rejectOpened: (error: Error) => void = () => {};
  const openedPromise = new Promise<void>((resolve, reject) => {
    resolveOpened = resolve;
    rejectOpened = reject;
  });

  const timer = setTimeout(() => {
    if (opened) return;
    fail(new TransportError(TransportErrorCode.connectTimeout));
  }, TRANSPORT_CONNECT_TIMEOUT_MS);

  function cleanupListeners(): void {
    clearTimeout(timer);
  }

  /** 握手失败：关掉底层连接，但不再向上报 onClose（由 opened 的 reject 表达）。 */
  function fail(error: Error): void {
    if (settled) return;
    settled = true;
    cleanupListeners();
    closed = true;
    try {
      ws.close();
    } catch {
      /* 关闭失败不影响结论 */
    }
    rejectOpened(error);
  }

  ws.addEventListener('open', () => {
    if (settled) return;
    /*
      子协议校验。

      正常情况服务端回选的必须是 monkeyai.v1，否则说明连错了服务或版本不配套。
      但 RNOH（鸿蒙）的 WebSocketTurboModule 把 open 事件里的 protocol 硬编码成
      空串——它没有读鸿蒙 ws.on('open') 回调里带的 value.protocol。
      所以鸿蒙上 `ws.protocol === ''` 是**运行时不上报**，不是服务端没协商。

      区分两种情形：
      - protocol 非空且不等于期望 → 真的是协议不匹配，照旧报错；
      - protocol 为空 → 这台运行时不提供协商结果，握手能 open 说明服务端接受了
        客户端提出的子协议（否则按 RFC 6455 会直接拒绝连接），放行并记一条警告。
    */
    if (ws.protocol && ws.protocol !== RUNTIME_ACP_SUBPROTOCOL) {
      log.error('子协议不匹配', { got: ws.protocol, want: RUNTIME_ACP_SUBPROTOCOL });
      fail(
        new TransportError(
          TransportErrorCode.protocolMismatch,
          `server selected ${ws.protocol}`,
        ),
      );
      return;
    }
    if (!ws.protocol) {
      /*
        运行时不上报协商结果，不是故障：握手能 open 就说明服务端接受了子协议。
        这条每次连 ACP 都会触发，用 warn 会在界面上弹一条黄色提示——
        但它对用户没有可行动的信息，所以降级成 info，只在排查时看。
      */
      log.info('运行时未上报子协议，按握手成功处理', {
        want: RUNTIME_ACP_SUBPROTOCOL,
      });
    }
    opened = true;
    settled = true;
    cleanupListeners();
    log.info('WebSocket 已连上', { protocol: ws.protocol || '(unreported)' });
    logEvent('link.ws.open', 'info', {
      scope: 'acp-ws',
      ms: Date.now() - openedAt,
      protocol_ok: ws.protocol === RUNTIME_ACP_SUBPROTOCOL,
      // 鸿蒙运行时不回传协商结果，空串是「不上报」而不是「没协商」
      protocol_reported: Boolean(ws.protocol),
    });
    resolveOpened();
  });

  ws.addEventListener('message', event => {
    if (closed) return;
    const text = frameText(event.data);
    if (text === null) {
      options.onError(new TransportError(TransportErrorCode.invalidFrame, 'non-text frame'));
      return;
    }
    options.onMessage(text);
  });

  ws.addEventListener('error', event => {
    const message = (event as { message?: string }).message;
    // 握手期间的 error 由 timeout / close 给出结论；但状态码只在这里出现，先记下来
    if (!settled) {
      if (typeof message === 'string' && message) handshakeError = message;
      return;
    }
    logEvent('link.ws.error', 'warn', {
      scope: 'acp-ws',
      code: TransportErrorCode.notOpen,
      was_open: opened,
    });
    options.onError(
      new TransportError(
        TransportErrorCode.notOpen,
        message ?? 'websocket error',
      ),
    );
  });

  ws.addEventListener('close', event => {
    if (closed) return;
    const wasOpen = opened;
    closed = true;
    cleanupListeners();
    const closeCode = (event as { code?: number }).code ?? 1006;
    log.warn('WebSocket 关闭', { code: closeCode, wasOpen });
    logEvent('link.ws.close', 'warn', {
      scope: 'acp-ws',
      close_code: closeCode,
      was_open: wasOpen,
      clean: (event as { wasClean?: boolean }).wasClean === true,
      uptime_ms: opened ? Date.now() - openedAt : 0,
    });
    if (!settled) {
      settled = true;
      const status = handshakeStatus(handshakeError);
      if (status !== null) {
        const error = rejectedError(status, options.httpBase, String(Platform.OS));
        /*
          单记一条：这条日志是「服务端拒了握手」的唯一证据。
          close 事件恒为 1006，看它区分不出「被拒」和「网络断了」。
          只记 host 与端口，票据不在其中。
        */
        logEvent('link.handshake.rejected', 'error', {
          scope: 'acp-ws',
          status,
          code: error.code,
          origin_port_suspected: error.code === TransportErrorCode.originPort,
          host: /^(https?:\/\/[^/?#]+)/i.exec(options.httpBase.trim())?.[1] ?? '',
          platform: String(Platform.OS),
          ms: Date.now() - openedAt,
        });
        rejectOpened(error);
        return;
      }
      rejectOpened(new TransportError(TransportErrorCode.notOpen, 'closed before open'));
      return;
    }
    if (!wasOpen) return;
    options.onClose({
      code: (event as { code?: number }).code ?? 1006,
      reason: (event as { reason?: string }).reason ?? '',
      wasClean: (event as { wasClean?: boolean }).wasClean ?? false,
    });
  });

  return {
    opened: openedPromise,
    url,
    send(payload: unknown): void {
      if (closed || !opened) {
        throw new TransportError(TransportErrorCode.notOpen);
      }
      const text = JSON.stringify(payload);
      if (text === undefined) {
        throw new TransportError(TransportErrorCode.invalidFrame, 'payload is not serializable');
      }
      // 用实际序列化结果计量，id 位数与转义都算在内
      const bytes = utf8Bytes(text);
      if (bytes > REMOTE_ACP_FRAME_BYTES) {
        throw new FrameTooLargeError(bytes, REMOTE_ACP_FRAME_BYTES);
      }
      ws.send(text);
    },
    close(): void {
      if (closed) return;
      closed = true;
      cleanupListeners();
      if (!settled) {
        settled = true;
        rejectOpened(new TransportError(TransportErrorCode.notOpen, 'closed by client'));
      }
      try {
        ws.close();
      } catch {
        /* 幂等关闭：底层已断也当作成功 */
      }
    },
  };
}

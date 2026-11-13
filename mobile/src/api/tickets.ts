/**
 * [INPUT]: 依赖 src/api/http 的请求层、src/lib/contract 的票据校验、src/config 的续期算法。
 * [OUTPUT]: 提供按设备串行的取票、提前续期、释放与失败清理。
 * [POS]: 控制面票据的唯一入口；ACP 传输只从 ticket() 拿票，不自己发请求。
 * [PROTOCOL]: 请求体与续期规则见 docs/IMPLEMENTATION-NOTES.md 第 4.1 节（实测：绝不传 scopes）。
 */

import { ticketRenewDelay } from '../config';
import { parseTicket } from '../lib/contract';
import type { TicketView } from '../lib/contract';
import { logEvent } from '../log';
import { ApiError, joinUrl, requestJson } from './http';

/** 续期响应版本未递增时的本端错误码。 */
export const TICKET_VERSION_STALE = 'ticket_version_stale';

/** 非致命错误时的续期重试间隔。 */
export const TICKET_RETRY_MS = 5_000;

/** 只有这两个错误码意味着旧票据彻底作废，必须清掉。 */
const FATAL_TICKET_CODES = new Set(['device_offline', 'connection_expired']);

export interface TicketManagerOptions {
  /** 控制面地址，裸 host 或带路径前缀均可 */
  serverUrl: string;
  /**
   * 当前 access token。用函数而不是字符串，因为票据寿命（15 分钟）
   * 通常跨越一次 token 刷新；每次请求都重新取。
   */
  getToken: () => string | Promise<string>;
}

interface DeviceTicketState {
  ticket: TicketView;
  /** 票据可用到何时（毫秒时间戳），由 remainingMs 推出 */
  usableUntilMs: number;
  timer: ReturnType<typeof setTimeout> | null;
  released: boolean;
}

interface DeviceLocks {
  /** 串行锁尾：同一设备同一时刻只有一个在途请求 */
  tail: Promise<void>;
  /** 在途取票：并发调用共享同一个 Promise */
  inflight: Promise<TicketView> | null;
}

/**
 * 设备票据管理器。
 *
 * 三条规则来自桌面端 `DeviceConnections`：
 * - 按 machineId 串行，同一设备同时只有一个在途申请；
 * - 到期前 `ticketRenewDelay(remaining)` 续期，`connection_id` 不变；
 * - 续期 `ticket_version` 必须递增，否则视为失效。
 */
export class TicketManager {
  private readonly states = new Map<string, DeviceTicketState>();
  private readonly locks = new Map<string, DeviceLocks>();
  /**
   * 每台设备的释放代次。请求发出时记下代次，回来后若已变化说明
   * 期间被 release/drop 过，结果不能再落缓存（否则会复活已放弃的票据）。
   */
  private readonly generations = new Map<string, number>();
  private disposed = false;

  constructor(private readonly options: TicketManagerOptions) {}

  /**
   * 取该设备的可用票据。已有未过期票据直接返回，否则取票（必要时续期）。
   */
  async ticket(machineId: string): Promise<TicketView> {
    const cached = this.usable(machineId);
    if (cached) return cached;

    const locks = this.lockOf(machineId);
    if (locks.inflight) return locks.inflight;

    const task = this.serial(machineId, async () => {
      // 排队期间可能已被上一次调用填好，避免重复请求
      const again = this.usable(machineId);
      if (again) return again;
      const state = this.states.get(machineId);
      // 已过期的票据不能拿来续期（服务端会回 connection_expired），直接重新申请
      if (state && state.usableUntilMs <= Date.now()) this.drop(machineId);
      const previous = this.states.get(machineId) ?? null;
      return this.request(machineId, previous);
    });
    locks.inflight = task;
    try {
      return await task;
    } finally {
      if (locks.inflight === task) locks.inflight = null;
    }
  }

  /** 放弃该设备票据：停止续期并清掉本地状态。 */
  release(machineId: string): void {
    const state = this.states.get(machineId);
    if (state) {
      state.released = true;
      this.clearTimer(state);
    }
    this.states.delete(machineId);
    this.bumpGeneration(machineId);
  }

  /** 释放全部设备（退出登录、切换账号时调用）。 */
  releaseAll(): void {
    this.disposed = true;
    for (const machineId of [...this.states.keys()]) this.release(machineId);
  }

  /**
   * 发一次取票/续期请求。
   *
   * 请求体只含 `supported_protocols`（续期再加 `connection_id`）：
   * 实测带 `scopes` 会被 403 permission_denied，省略时服务端自动取授权交集。
   */
  private async request(
    machineId: string,
    previous: DeviceTicketState | null,
  ): Promise<TicketView> {
    const token = await this.options.getToken();
    const url = joinUrl(
      this.options.serverUrl,
      `/api/v1/endpoints/${encodeURIComponent(machineId)}/connections`,
    );
    const body: Record<string, unknown> = {
      supported_protocols: { acp: [1], runtime_api: [1] },
    };
    // 续期必须回带 connection_id，服务端据此接管同一条连接
    if (previous) body.connection_id = previous.ticket.connectionId;

    const startedAt = Date.now();
    const generation = this.generationOf(machineId);
    /** 取票失败要能回答「哪台设备、什么码、还值不值得等」。 */
    const reportFailure = (error: unknown): void => {
      const code = error instanceof ApiError ? error.code : 'unknown_error';
      const status = error instanceof ApiError ? error.status : 0;
      const fatal =
        error instanceof ApiError && FATAL_TICKET_CODES.has(error.code);
      logEvent('link.ticket.result', fatal ? 'error' : 'warn', {
        scope: 'tickets',
        code,
        status,
        ms: Date.now() - startedAt,
        renew: Boolean(previous),
        fatal,
      });
    };
    let raw: Record<string, unknown>;
    try {
      raw = await requestJson<Record<string, unknown>>(
        url,
        { method: 'POST', token, body, noRedirect: true },
        'connections',
      );
    } catch (error) {
      reportFailure(error);
      this.onRequestFailure(machineId, error);
      throw error;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      const error = new ApiError('invalid_response', 0, 'ticket body is not an object');
      reportFailure(error);
      throw error;
    }

    // 用请求前后实际耗时扣除；服务端 expires_in 不含网络与排队时间
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    const ticket = parseTicket(raw, machineId, elapsedMs);

    // 续期必须换到更高版本，否则说明服务端仍持旧连接
    if (previous && ticket.version <= previous.ticket.version) {
      this.drop(machineId);
      const error = new ApiError(TICKET_VERSION_STALE, 0, 'ticket version did not increase');
      reportFailure(error);
      throw error;
    }

    // 请求期间被 release 过：票据仍返回给调用方，但不再纳入管理与续期
    if (this.generationOf(machineId) !== generation) return ticket;
    this.store(machineId, ticket);
    return ticket;
  }

  /** 记下票据并按剩余寿命安排续期。 */
  private store(machineId: string, ticket: TicketView): void {
    const previous = this.states.get(machineId);
    if (previous) this.clearTimer(previous);

    const state: DeviceTicketState = {
      ticket,
      usableUntilMs: Date.now() + ticket.remainingMs,
      timer: null,
      released: this.disposed,
    };
    this.states.set(machineId, state);
    if (!state.released) this.scheduleRenew(machineId, state);
  }

  /** 提前续期：窗口由 ticketRenewDelay 决定（remaining/5，夹在 1s–90s）。 */
  private scheduleRenew(machineId: string, state: DeviceTicketState): void {
    this.clearTimer(state);
    const delay = ticketRenewDelay(state.ticket.remainingMs);
    state.timer = setTimeout(() => {
      state.timer = null;
      // 续期失败已在 renew 内部处理，这里不产生未捕获拒绝
      this.renew(machineId).catch(() => undefined);
    }, delay);
  }

  /** 续期一次；失败时按错误码决定清理还是重试。 */
  private renew(machineId: string): Promise<void> {
    return this.serial(machineId, async () => {
      const current = this.states.get(machineId);
      if (!current || current.released) return;
      try {
        await this.request(machineId, current);
      } catch (error) {
        // onRequestFailure 已处理致命错误；这里只决定是否继续重试
        const after = this.states.get(machineId);
        if (!after || after.released) return;
        if (
          error instanceof ApiError &&
          FATAL_TICKET_CODES.has(error.code)
        ) {
          return;
        }
        this.clearTimer(after);
        after.timer = setTimeout(() => {
          after.timer = null;
          this.renew(machineId).catch(() => undefined);
        }, TICKET_RETRY_MS);
      }
    });
  }

  /** 请求失败的统一清理：设备离线/连接过期即丢弃，其余保留旧票据等重试。 */
  private onRequestFailure(machineId: string, error: unknown): void {
    if (error instanceof ApiError && FATAL_TICKET_CODES.has(error.code)) {
      this.drop(machineId);
    }
  }

  /** 丢弃该设备票据并停止续期（下次调用会重新取票）。 */
  private drop(machineId: string): void {
    const state = this.states.get(machineId);
    if (state) this.clearTimer(state);
    this.states.delete(machineId);
    this.bumpGeneration(machineId);
  }

  private generationOf(machineId: string): number {
    return this.generations.get(machineId) ?? 0;
  }

  private bumpGeneration(machineId: string): void {
    this.generations.set(machineId, this.generationOf(machineId) + 1);
  }

  /** 未过期且仍在管理的票据。 */
  private usable(machineId: string): TicketView | null {
    const state = this.states.get(machineId);
    if (!state || state.released) return null;
    return state.usableUntilMs > Date.now() ? state.ticket : null;
  }

  private clearTimer(state: DeviceTicketState): void {
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  private lockOf(machineId: string): DeviceLocks {
    let lock = this.locks.get(machineId);
    if (!lock) {
      lock = { tail: Promise.resolve(), inflight: null };
      this.locks.set(machineId, lock);
    }
    return lock;
  }

  /** 按设备串行：任务排队在同一设备的锁尾之后，失败不阻断后续任务。 */
  private async serial<T>(
    machineId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const lock = this.lockOf(machineId);
    const run = lock.tail.then(task, task);
    lock.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

/** 便于 store 与测试构造的工厂。 */
export function createTicketManager(
  options: TicketManagerOptions,
): TicketManager {
  return new TicketManager(options);
}

/** 判断是否为「票据已彻底失效」的错误码（供传输层决定回落设备列表）。 */
export function isTicketRevokedCode(code: string): boolean {
  return FATAL_TICKET_CODES.has(code);
}

/**
 * [INPUT]: 依赖 src/api/client-report 的设备注册接口、src/lib/client-info 与 src/lib/endpoint-id。
 * [OUTPUT]: 提供登录后自动注册本机设备、退出时清理的上报服务。
 * [POS]: 设备上报名单的唯一编排点；store 与界面都不直接调注册接口。
 * [PROTOCOL]: 只做设备注册 —— PUT /api/v1/endpoints/{machine_id}。
 *             会话与轮次不上报：服务端不允许 monkeyai-mobile 申请 session:report
 *             （internal/identity/principal.go:77），且手机看到的会话 device_id 属于
 *             电脑，报上去会 409 not_host。协议层代码仍留在 src/api/client-report.ts，
 *             等归属规则确定后再接。
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import { registerEndpoint, type RegisteredEndpoint } from '../api/client-report';
import { ApiError } from '../api/http';
import type { MobileClientInfo } from '../lib/client-info';
import { describeMobileClient } from '../lib/client-info';
import { loadOrCreateMachineId } from '../lib/endpoint-id';
import { createLogger, describeError } from '../lib/log';
import { logEvent } from '../log';
import type { KeyValueStore } from '../lib/secure-store';

const log = createLogger('report');

/** 一次注册最多尝试几次（含首次）。 */
export const MAX_ATTEMPTS = 3;
/** 429 没给 Retry-After 时的冷却时长。 */
export const RATE_LIMIT_FALLBACK_MS = 60_000;
/** 网络错误的基础退避。 */
export const RETRY_BASE_MS = 4_000;
/** 注册彻底失败后的冷却：避免每次状态变化都撞一次接口。 */
export const RETRY_COOLDOWN_MS = 60_000;

export interface ReporterAccount {
  /** serverUrl + userId；用于判断是否换了账号。 */
  key: string;
  serverUrl: string;
  getToken: () => Promise<string>;
}

export interface EndpointPublisherOptions {
  storage?: KeyValueStore;
  /** 客户端描述；传 null 表示当前平台不上报。缺省按平台探测。 */
  info?: MobileClientInfo | null;
  now?: () => number;
  /** 便于单测替换；生产用真实接口。 */
  api?: { register: typeof registerEndpoint };
  machineId?: () => Promise<string>;
  /** 重试退避的基数，单测里调成 0 就不用等。 */
  retryBaseMs?: number;
}

const REAL_API = { register: registerEndpoint };

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * 把本机登记成一台 mobile 设备。
 *
 * 只有一个动作：登录后（或换账号后）`PUT /api/v1/endpoints/{machine_id}`。
 * 不做队列、不落盘计数 —— 注册是全量覆盖的幂等写，重发无害。
 */
export class EndpointPublisher {
  private readonly storage: KeyValueStore;
  private readonly now: () => number;
  private readonly api: NonNullable<EndpointPublisherOptions['api']>;
  private readonly machineIdLoader: () => Promise<string>;
  private readonly retryBaseMs: number;
  private readonly infoOption: MobileClientInfo | null | undefined;

  private resolvedInfo: MobileClientInfo | null | undefined;
  private account: ReporterAccount | null = null;

  private machineId: string | null = null;
  private machineIdPromise: Promise<string> | null = null;
  /** 已注册成功的账号键；同账号不重复注册。 */
  private registeredFor: string | null = null;
  private registration: Promise<void> | null = null;
  private retryAt = 0;

  constructor(options: EndpointPublisherOptions = {}) {
    this.storage = options.storage ?? (AsyncStorage as KeyValueStore);
    this.now = options.now ?? (() => Date.now());
    this.api = options.api ?? REAL_API;
    this.machineIdLoader =
      options.machineId ?? (() => loadOrCreateMachineId(this.storage));
    this.retryBaseMs = options.retryBaseMs ?? RETRY_BASE_MS;
    // 保留「没传」与「显式 null」的区别：前者首次用到时才向平台要
    this.infoOption = options.info;
  }

  /**
   * 本机的客户端描述。
   *
   * 延迟到第一次用到时才解析：单例是在模块加载时构造的，那时 RN 原生模块
   * 可能还没注册好，提前读会拿到兜底值并缓存一辈子。
   */
  private clientInfo(): MobileClientInfo | null {
    if (this.infoOption !== undefined) return this.infoOption;
    if (this.resolvedInfo === undefined) {
      this.resolvedInfo = describeMobileClient();
    }
    return this.resolvedInfo;
  }

  /* ---------------- 生命周期 ---------------- */

  /**
   * 绑定（或解绑）登录账号。
   *
   * 同一账号重复调用（token 刷新会触发 auth.onChange）只更新取 token 的方式，
   * 不重注册；换账号则重新登记一次。
   */
  configure(account: ReporterAccount | null): void {
    if (!account) {
      this.reset();
      return;
    }
    if (this.account && this.account.key === account.key) {
      this.account = account;
      return;
    }
    this.reset();
    this.account = account;
    log.info('设备上报已启用', {
      serverUrl: account.serverUrl,
      platform: this.clientInfo()?.platform,
    });
    this.ensureRegistered().catch(() => undefined);
  }

  /** 退出登录：忘掉注册状态，下次登录重新登记。 */
  reset(): void {
    this.account = null;
    this.registeredFor = null;
    this.registration = null;
    this.retryAt = 0;
  }

  /** 当前是否会上报（已登录且平台支持）。 */
  isEnabled(): boolean {
    return this.account !== null && this.clientInfo() !== null;
  }

  /* ---------------- 注册 ---------------- */

  private async ensureMachineId(): Promise<string> {
    if (this.machineId) return this.machineId;
    if (!this.machineIdPromise) {
      this.machineIdPromise = this.machineIdLoader()
        .then(id => {
          this.machineId = id;
          return id;
        })
        .catch(error => {
          this.machineIdPromise = null;
          throw error;
        });
    }
    return this.machineIdPromise;
  }

  /**
   * 注册本机设备。失败不抛错：上报是旁路能力，
   * 一条网络错误不该影响用户正在做的事。
   */
  ensureRegistered(): Promise<void> {
    const account = this.account;
    const info = this.clientInfo();
    if (!account || !info) return Promise.resolve();
    if (this.registeredFor === account.key) return Promise.resolve();
    if (this.registration) return this.registration;
    // 刚失败过就先不发，冷却一分钟后下一次状态变化再试
    if (this.now() < this.retryAt) return Promise.resolve();

    this.registration = (async () => {
      const machineId = await this.ensureMachineId();
      let lastError: unknown;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        try {
          const token = await account.getToken();
          const endpoint: RegisteredEndpoint = await this.api.register({
            serverUrl: account.serverUrl,
            token,
            machineId,
            device: info,
          });
          if (this.account?.key === account.key) {
            this.registeredFor = account.key;
            log.info('设备已注册', {
              machineId,
              clientType: endpoint.client_type,
              status: endpoint.status,
            });
            logEvent('device.register.result', 'info', {
              scope: 'report',
              client_type: endpoint.client_type,
              status: endpoint.status,
              attempt,
            });
          }
          return;
        } catch (error) {
          lastError = error;
          if (!shouldRetry(error) || attempt === MAX_ATTEMPTS) break;
          const wait =
            error instanceof ApiError && error.status === 429
              ? error.retryAfterMs ?? RATE_LIMIT_FALLBACK_MS
              : this.retryBaseMs * 2 ** (attempt - 1);
          log.info(`设备注册失败，${wait}ms 后重试`, describeError(error));
          await delay(wait);
        }
      }
      this.retryAt = this.now() + RETRY_COOLDOWN_MS;
      /*
        503 静默：这是服务端侧的「暂时没有这个能力」，不是用户的错，
        也不是这台设备的问题。打 warn 会让它在终端的 Console 里
        看起来像一次故障，而实际上只有「设备列表里少几个字段」这点后果。
      */
      if (isServiceUnavailable(lastError)) {
        log.info('设备注册接口暂不可用，本次跳过', describeError(lastError));
      } else {
        log.warn('设备注册失败', describeError(lastError));
      }
      logEvent(
        'device.register.result',
        isServiceUnavailable(lastError) ? 'info' : 'warn',
        {
          scope: 'report',
          ok: false,
          attempt: MAX_ATTEMPTS,
          error: lastError,
        },
      );
    })().finally(() => {
      this.registration = null;
    });
    return this.registration;
  }
}

/**
 * 这个错误值不值得重试。
 *
 * 400/403 重试也不会变：字段错了或权限不够，等下次登录再说。
 * 503 `service_unavailable` 同理：服务端这个功能本身没准备好，
 * 客户端再撞三次也只会多三条日志、多三次请求。
 * 其余 5xx（502/504 之类）通常是网关抖动，值得重试。
 */
function shouldRetry(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 400 || error.status === 403) return false;
  if (isServiceUnavailable(error)) return false;
  // 401 交给 token 刷新：getToken 下一次会取到新票，值得重试
  return true;
}

/**
 * 服务端明确表示「这个能力暂不可用」。
 *
 * 设备注册是旁路能力：它失败不影响登录、ACP 连接与任务执行，
 * 只是这台设备在服务端列表里缺几个字段。这种情况不该在界面上
 * 冒出红色 toast，也不该反复重试——静默跳过，等下次状态变化自然再试。
 */
function isServiceUnavailable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 503 || error.code === 'service_unavailable';
}

/** 生产单例。 */
export const endpointPublisher = new EndpointPublisher();

/** App 登录态变化时调用；传入 null 表示退出登录。 */
export function configureClientReporting(account: ReporterAccount | null): void {
  endpointPublisher.configure(account);
}

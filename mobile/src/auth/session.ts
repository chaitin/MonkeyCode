/**
 * [INPUT]: 依赖 React Native Linking、src/lib/oauth-url 的 PKCE 与回调校验、
 *          src/api/oauth 的换票/刷新/撤销、src/api/me 的身份查询、凭据与在途参数存储。
 * [OUTPUT]: 实现 AuthService：发起授权、处理回调、自动刷新、启动恢复、退出登录与变更订阅。
 * [POS]: 登录编排层；界面只跟这里打交道，不直接碰 fetch 或 keychain。
 * [PROTOCOL]: 时序见 docs/IMPLEMENTATION-NOTES.md 2.1；刷新策略见调研文档 2.5。
 */

import { Linking } from 'react-native';

import { normalizeServerUrl } from '../api/http';
import { fetchMe } from '../api/me';
import {
  exchangeCode,
  refreshToken as refreshTokenRequest,
  revokeToken,
  type TokenGrant,
} from '../api/oauth';
import { createLogger, describeError, maskSecret } from '../lib/log';
import { logEvent } from '../log';
import { classifyDeepLink } from '../lib/deep-link';
import {
  acceptCallback,
  authorizeUrl,
  createPkce,
  createState,
  parseCallback,
} from '../lib/oauth-url';
import type { PairPayload } from '../lib/qr-payload';
import {
  accountStore,
  credentialStore,
  loadServerUrl,
  pendingLoginStore,
  saveServerUrl,
  SecureStoreUnavailableError,
  type AccountRecord,
  type PendingLoginRecord,
  type PendingLoginStore,
} from '../lib/secure-store';
import type {
  AccountHealth,
  AccountSummary,
  AuthService,
  CredentialStore,
} from '../services';
import type { AuthSession } from '../types';
import { t } from '../i18n';

const log = createLogger('auth');

/** 提前刷新的窗口：到期前 5 分钟（实测 expires_in = 3600 秒）。 */
export const REFRESH_LEAD_MS = 5 * 60 * 1000;

/** 假定的一次授权寿命，仅在调用方拿不到原始 lifetime 时用于算提前量。 */
const ASSUMED_LIFETIME_MS = 60 * 60 * 1000;

/**
 * 实际提前量。有效期本身很短时按一半算，
 * 否则「提前 5 分钟」会让一个 4 分钟寿命的 token 每次取用都刷新。
 */
export function refreshLeadFor(lifetimeMs: number): number {
  return Math.max(0, Math.min(REFRESH_LEAD_MS, Math.floor(lifetimeMs / 2)));
}

/**
 * 判断是否该刷新：剩余寿命不足提前量，或已经过期。
 *
 * 例：expiresAt - now = 4min50s，lifetime 1h → 提前量 5min → 需要刷新。
 * 例：expiresAt - now = 5min01s → 还够，不刷新。
 */
export function needsRefresh(
  expiresAt: number,
  now: number,
  lifetimeMs: number = ASSUMED_LIFETIME_MS,
): boolean {
  return expiresAt - now <= refreshLeadFor(lifetimeMs);
}

/** 登录流程的可识别错误。code 供界面映射中文。 */
export class AuthError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
    this.name = 'AuthError';
  }
}

export const AuthErrorCode = {
  /** 服务端明确拒绝，或授权码失效 */
  denied: 'authorization_denied',
  /** state 不符：不是本次登录发起，或被伪造 */
  stateMismatch: 'state_mismatch',
  /** 打不开浏览器 */
  browser: 'browser_unavailable',
  /** 系统密钥库不可用（鸿蒙等） */
  secureStore: 'secure_store_unavailable',
  /** refresh_token 已失效，必须重新登录 */
  sessionExpired: 'session_expired',
  /** 还没登录 */
  unauthenticated: 'unauthenticated',
  /** 新的登录请求挤掉了旧的 */
  cancelled: 'login_cancelled',
  /** 等回调超时：浏览器没起来，或用户一直没授权 */
  timeout: 'login_timeout',
} as const;

/**
 * 等回调的最长时长。
 *
 * 没有这个上限时，`openURL` 返回后若浏览器根本没起来（或被系统拦掉），
 * signIn 的 Promise 永远悬着：按钮永久禁用，界面上也没有退出的入口，
 * 用户只能杀进程。三分钟足够走完一次真实授权，超时就当作失败让他重试。
 */
export const LOGIN_TIMEOUT_MS = 3 * 60 * 1000;

/**
 * 探测账号有效性的超时。
 *
 * 比常规请求的 15s 短：这是列表里的补标注，用户不该为了几个标签等太久。
 * 超时按 unreachable 处理，下次进列表会再探。
 */
export const PROBE_TIMEOUT_MS = 8 * 1000;

/** 造一个到点自动 abort 的 signal；不支持 AbortSignal.timeout 的环境退回手工计时。 */
function createTimeoutSignal(ms: number): AbortSignal | undefined {
  if (
    typeof AbortSignal !== 'undefined' &&
    typeof AbortSignal.timeout === 'function'
  ) {
    return AbortSignal.timeout(ms);
  }
  if (typeof AbortController === 'undefined') return undefined;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

/** Linking 的用到的子集，抽出来便于单测。 */
export interface LinkingLike {
  openURL(url: string): Promise<unknown>;
  addEventListener(
    type: 'url',
    handler: (event: { url: string }) => void,
  ): { remove(): void };
  getInitialURL(): Promise<string | null>;
}

/** OAuth 端点函数集合，抽出来便于单测。 */
export interface OAuthApi {
  exchangeCode: typeof exchangeCode;
  refreshToken: typeof refreshTokenRequest;
  revokeToken: typeof revokeToken;
}

const DEFAULT_OAUTH: OAuthApi = {
  exchangeCode,
  refreshToken: refreshTokenRequest,
  revokeToken,
};

/**
 * 多账号存储的可注入接口。
 *
 * 与 CredentialStore 的区别：那个接口是单账号时代的（load 不带参数），
 * 这里的方法都要带 accountKey。抽出来只为让多账号逻辑可测——
 * 生产环境始终是 accountStore 单例。
 */
export interface AccountStoreLike {
  listAccounts(): Promise<AccountRecord[]>;
  currentKey(): Promise<string | null>;
  setCurrentKey(key: string | null): Promise<void>;
  load(accountKey?: string): Promise<AuthSession | null>;
  save(session: AuthSession): Promise<void>;
  clear(accountKey?: string): Promise<void>;
  /** 把某个凭据记为「当前」，成功后才真正切换 */
  rememberSession?(session: AuthSession): Promise<void>;
}

export interface AuthServiceOptions {
  store?: CredentialStore;
  /** 多账号存储；缺省用模块级单例 */
  accounts?: AccountStoreLike;
  pendingStore?: PendingLoginStore;
  linking?: LinkingLike;
  oauth?: OAuthApi;
  /** 注入时钟，测试里控制到期判断 */
  now?: () => number;
}

/** 同进程内等待 signIn 结果的那一端。 */
interface Waiter {
  resolve: (session: AuthSession) => void;
  reject: (error: Error) => void;
}

class SessionAuthService implements AuthService {
  private session: AuthSession | null = null;
  private waiter: Waiter | null = null;
  private listeners = new Set<(session: AuthSession | null) => void>();
  /**
   * 刷新请求按 refresh token 合并。
   *
   * 服务端把「同一个 refresh token 被用两次」判为重放，并按 RFC 9700 撤销
   * 整个授权族。所以并发路径（accessToken 取用、切账号、登录页探测）
   * 必须共用同一次请求，而不是各发各的。
   */
  private readonly grantRequests = new Map<string, Promise<TokenGrant>>();
  /**
   * 针对「当前这份 refresh token」的在途刷新。
   *
   * 与 grantRequests 的区别：这里覆盖刷新之后的落盘与失效清理。
   * 同一份 token 的并发调用必须共享同一次结果，否则会二次清凭据、
   * 二次弹「登录已失效」。
   */
  private refreshing: { key: string; run: Promise<string> } | null = null;
  private urlSubscription: { remove(): void } | null = null;
  private initialUrlHandled = false;
  private restoreAttempted = false;
  /** 本次运行里缓存的在途登录；未登录完成前一直是待处理状态 */
  private pending: PendingLoginRecord | null = null;
  /** 配对深链的处理者；由界面注册，未注册时链接被丢弃。 */
  private pairingHandler: ((payload: PairPayload) => void) | null = null;

  private readonly store: CredentialStore;
  private readonly accounts: AccountStoreLike;
  private readonly pendingStore: PendingLoginStore;
  private readonly linking: LinkingLike;
  private readonly oauth: OAuthApi;
  private readonly clock: () => number;
  /** 最近一次拿到 token 时的有效期；用于算提前刷新量，未知时按 1 小时 */
  private lifetimeMs = ASSUMED_LIFETIME_MS;

  constructor(options: AuthServiceOptions = {}) {
    this.store = options.store ?? credentialStore;
    this.accounts =
      options.accounts ?? (accountStore as unknown as AccountStoreLike);
    this.pendingStore = options.pendingStore ?? pendingLoginStore;
    this.linking = options.linking ?? (Linking as unknown as LinkingLike);
    this.oauth = options.oauth ?? DEFAULT_OAUTH;
    this.clock = options.now ?? (() => Date.now());
  }

  /* ---------------- 订阅 ---------------- */

  onChange(listener: (session: AuthSession | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  current(): AuthSession | null {
    return this.session;
  }

  /**
   * 主动放弃正在等待的那次登录。
   *
   * 用户关掉内嵌授权页时调用：不这么做的话 signIn 的 Promise 要挂到
   * 3 分钟超时才落地，这期间界面上的按钮一直是禁用状态。
   * 在途参数也要一并清掉，否则下一轮登录会带着上一轮的 state。
   */
  cancelSignIn(): void {
    if (!this.waiter && !this.pending) return;
    log.info('用户放弃本次登录');
    this.pending = null;
    this.pendingStore.clear().catch(() => undefined);
    this.cancelWaiter();
  }

  private setSession(session: AuthSession | null): void {
    this.session = session;
    for (const listener of [...this.listeners]) {
      try {
        listener(session);
      } catch {
        /* 单个订阅者抛错不该中断其他订阅者 */
      }
    }
  }

  /**
   * 注册配对链接的处理者。
   *
   * 配对与 OAuth 共用同一个 scheme，必须先按 URL 形状分流：
   * 配对链接不经过 signIn，也不该被当成「没有在途登录」而丢掉。
   */
  setPairingHandler(handler: ((payload: PairPayload) => void) | null): void {
    this.pairingHandler = handler;
  }

  /** 深链分流；返回 true 表示这条 URL 已被本服务消费。 */
  async handleDeepLink(url: string): Promise<boolean> {
    const link = classifyDeepLink(url);
    // 只记种类：URL 里可能带 code / state
    logEvent('auth.deep_link', 'info', {
      scope: 'auth',
      kind: link.kind,
      present: true,
    });
    if (link.kind === 'oauth') return this.handleCallback(link.url);
    if (link.kind === 'pair') {
      if (!this.pairingHandler) {
        log.warn('收到配对链接但没有处理者，已忽略');
        logEvent('auth.deep_link', 'warn', {
          scope: 'auth',
          kind: link.kind,
          present: false,
          reason: 'no_handler',
        });
        return false;
      }
      log.info('收到配对链接', { pairingId: link.payload.pairingId });
      this.pairingHandler(link.payload);
      return true;
    }
    log.warn('忽略未知深链');
    logEvent('auth.deep_link', 'warn', {
      scope: 'auth',
      kind: 'unknown',
      present: false,
    });
    return false;
  }

  /* ---------------- 深链监听 ---------------- */

  /**
   * 只装一次 'url' 监听。
   * 运行中被唤起走这个事件；App 被杀后由回调唤起走 getInitialURL，
   * 两条路径都要接，否则「授权成功但回来没反应」。
   */
  private ensureListener(): void {
    if (this.urlSubscription) return;
    log.info('安装深链监听');
    this.urlSubscription = this.linking.addEventListener('url', event => {
      // 事件回调不能是 async：错误必须在这里吞掉，登录失败由 signIn 的 Promise 反映
      log.info('收到深链事件');
      this.handleDeepLink(event.url).catch(error => {
        log.error('handleDeepLink 抛出未捕获错误', describeError(error));
      });
    });
  }

  /** 冷启动补处理初始 URL；只做一次，重复调用无副作用。 */
  private async ensureInitialUrl(): Promise<void> {
    if (this.initialUrlHandled) return;
    this.initialUrlHandled = true;
    try {
      const initial = await this.linking.getInitialURL();
      log.info('getInitialURL', { present: Boolean(initial) });
      if (initial) await this.handleDeepLink(initial);
    } catch (error) {
      log.warn('getInitialURL 失败', describeError(error));
    }
  }

  /* ---------------- 登录 ---------------- */

  /**
   * 发起一次授权。
   *
   * @param openAuthorization 怎么把用户送到授权页。缺省用系统浏览器；传了就用它，
   *   内嵌 WebView 走这条路（把 URL 交给组件去加载，本方法继续等回调）。
   *   授权页加载失败要抛错，错误的处理与系统浏览器一致。
   */
  async signIn(
    serverUrl: string,
    openAuthorization?: (url: string) => void | Promise<void>,
  ): Promise<AuthSession> {
    log.info('signIn 开始', {
      serverUrl,
      embedded: Boolean(openAuthorization),
    });
    this.ensureListener();

    if (!(await this.store.available())) {
      log.error('密钥库不可用，无法登录');
      throw new AuthError(
        AuthErrorCode.secureStore,
        t('authf.noKeychain'),
      );
    }

    const normalized = normalizeServerUrl(serverUrl);
    const { verifier, challenge } = createPkce();
    const record: PendingLoginRecord = {
      state: createState(),
      verifier,
      serverUrl: normalized,
      startedAt: this.clock(),
    };

    // 上一次没走完的登录作废，避免两个 state 同时有效
    this.cancelWaiter();

    const sessionPromise = new Promise<AuthSession>((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
    // 内部再挂一个 catch：登录失败可能发生在没人等待的时候
    // （例如新的登录挤掉旧的），不能让未处理的 rejection 直接崩掉 App。
    sessionPromise.catch(() => undefined);

    this.pending = record;
    // 先落盘再开浏览器：进程可能在这一步之后被杀掉
    try {
      await this.pendingStore.save(record);
      log.info('在途登录参数已落盘', {
        state: maskSecret(record.state),
        verifierLen: record.verifier.length,
      });
    } catch (error) {
      log.warn('在途参数落盘失败，退化为纯内存', describeError(error));
    }

    const url = authorizeUrl({
      serverUrl: normalized,
      challenge,
      state: record.state,
    });
    log.info('打开授权页', { url: url.slice(0, 200) });
    try {
      if (openAuthorization) await openAuthorization(url);
      else await this.linking.openURL(url);
      log.info('授权页已就绪，等待回调');
    } catch (error) {
      log.error('打开授权页失败', describeError(error));
      this.pending = null;
      await this.pendingStore.clear().catch(() => undefined);
      this.cancelWaiter();
      throw new AuthError(
        AuthErrorCode.browser,
        (error as Error)?.message ?? t('authf.noBrowser'),
      );
    }
    return this.withTimeout(sessionPromise);
  }

  /**
   * 给等回调的 Promise 加一个上限。
   *
   * 超时后要做的清理和「被新登录挤掉」一致：作废在途参数、清掉 waiter，
   * 这样用户再点一次登录就是干净的一轮。
   */
  private async withTimeout(
    promise: Promise<AuthSession>,
  ): Promise<AuthSession> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        log.warn('等待授权回调超时', { ms: LOGIN_TIMEOUT_MS });
        reject(new AuthError(AuthErrorCode.timeout, t('vx.loginTimeout')));
      }, LOGIN_TIMEOUT_MS);
    });

    try {
      return await Promise.race([promise, timeout]);
    } catch (error) {
      if (error instanceof AuthError && error.code === AuthErrorCode.timeout) {
        // 只有超时才清掉在途状态；其他错误由各自的路径负责清理
        this.pending = null;
        await this.pendingStore.clear().catch(() => undefined);
        const waiter = this.waiter;
        this.waiter = null;
        waiter?.reject(new AuthError(AuthErrorCode.cancelled));
      }
      throw error;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  private cancelWaiter(): void {
    const waiter = this.waiter;
    if (!waiter) return;
    this.waiter = null;
    waiter.reject(new AuthError(AuthErrorCode.cancelled));
  }

  /** 取在途登录：内存优先，没有就尝试从磁盘恢复（进程重启后的回调）。 */
  private async currentPending(): Promise<PendingLoginRecord | null> {
    if (this.pending) return this.pending;
    const restored = await this.pendingStore.load();
    if (restored) this.pending = restored;
    return restored;
  }

  /**
   * 处理系统唤起的回调。
   *
   * 返回值语义：true = 这个 URL 属于本客户端且被消费（成功、拒绝或 state 不符）；
   * false = 不是本客户端的回调，或当前没有登录在途。
   *
   * state 不符按「属于本客户端但拒绝」处理：既终止本次登录，
   * 又避免 signIn 的 Promise 永远悬着 —— 这正是 CSRF 防护要的效果。
   */
  async handleCallback(url: string): Promise<boolean> {
    log.info('handleCallback 进入', { url: url.slice(0, 120) });
    const known = await this.currentPending();
    if (!known) {
      log.warn('没有在途登录，忽略该回调');
      return false;
    }
    log.info('在途登录已恢复', {
      state: maskSecret(known.state),
      ageMs: this.clock() - known.startedAt,
    });

    const result = acceptCallback(url, known.state);
    if (!result) {
      // acceptCallback 先比 scheme/host/path 再比 state；
      // 这里用 parseCallback 区分「不是我们的 URL」与「state 不符」
      if (!parseCallback(url)) {
        log.warn('不是本客户端的回调 URL');
        return false;
      }
      log.error(t('authf.stateFailed'), { expected: maskSecret(known.state) });
      this.pending = null;
      await this.pendingStore.clear().catch(() => undefined);
      this.fail(new AuthError(AuthErrorCode.stateMismatch, t('authf.stateFailed')));
      return true;
    }

    if (result.kind === 'error') {
      log.error('服务端返回授权错误', {
        error: result.error,
        description: result.description,
      });
      this.pending = null;
      await this.pendingStore.clear().catch(() => undefined);
      this.fail(
        new AuthError(AuthErrorCode.denied, result.description ?? result.error),
      );
      return true;
    }

    log.info('拿到授权码，开始换票', { code: maskSecret(result.code) });
    // 授权码一次性：先摘掉在途参数，再发网络请求，防止同一 code 被处理两次
    this.pending = null;
    await this.pendingStore.clear().catch(() => undefined);

    try {
      const session = await this.completeLogin(known, result.code);
      this.waiter?.resolve(session);
      this.waiter = null;
      return true;
    } catch (error) {
      const failure = this.toLoginError(error);
      this.fail(failure);
      return true;
    }
  }

  /** 换票 → 查身份 → 落盘 → 宣布登录态。落盘失败视为登录失败。 */
  private async completeLogin(
    pending: PendingLoginRecord,
    code: string,
  ): Promise<AuthSession> {
    const exchangeDone = log.timed('换取 token');
    const grant = await this.oauth
      .exchangeCode({
        serverUrl: pending.serverUrl,
        code,
        codeVerifier: pending.verifier,
      })
      .then(
        value => {
          exchangeDone();
          log.info('token 换取成功', {
            expiresIn: value.expiresIn,
            access: maskSecret(value.accessToken),
            refresh: maskSecret(value.refreshToken),
            grantId: value.grantId,
            scopes: value.scopes,
          });
          return value;
        },
        error => {
          exchangeDone(error);
          throw error;
        },
      );

    const meDone = log.timed('查询用户身份');
    const user = await fetchMe({
      serverUrl: pending.serverUrl,
      accessToken: grant.accessToken,
    }).then(
      value => {
        meDone();
        log.info('用户身份', {
          id: value.id,
          name: value.name,
          email: value.email,
        });
        return value;
      },
      error => {
        meDone(error);
        throw error;
      },
    );

    const session: AuthSession = {
      serverUrl: pending.serverUrl,
      userId: user.id,
      userName: user.name,
      accessToken: grant.accessToken,
      refreshToken: grant.refreshToken ?? '',
      expiresAt: this.clock() + grant.expiresIn * 1000,
      grantId: grant.grantId ?? '',
      scopes: grant.scopes ?? [],
    };
    if (user.email) session.userEmail = user.email;
    if (user.avatarUrl) session.avatarUrl = user.avatarUrl;

    this.lifetimeMs = grant.expiresIn * 1000;

    // 先落盘再对外宣布：否则界面显示已登录，重启后又掉回登录页。
    // 落盘失败必须变成一次登录失败 —— 这条路径上密钥库不可用是真实可能的。
    const saveDone = log.timed('写入密钥库');
    try {
      await this.store.save(session);
      await saveServerUrl(session.serverUrl).catch(() => undefined);
      saveDone();
      log.info('登录完成', {
        userId: session.userId,
        expiresAt: new Date(session.expiresAt).toISOString(),
      });
    } catch (error) {
      saveDone(error);
      throw error instanceof SecureStoreUnavailableError
        ? error
        : new AuthError(
            AuthErrorCode.secureStore,
            (error as Error)?.message ?? t('authf.credSaveFailed'),
          );
    }
    this.setSession(session);
    return session;
  }

  /**
   * 用配对换到的 token 完成登录。
   *
   * 与浏览器登录的最后一段完全同构：查一次 /me、写密钥库、切会话。
   * 不经过 signIn 是因为配对没有授权码回调，但落盘规则不能分叉 ——
   * 否则会出现「配对登录重启后掉登录」这种只在一半用户身上复现的问题。
   */
  async completePairingLogin(input: {
    serverUrl: string;
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    grantId?: string;
    scopes?: string[];
    signal?: AbortSignal;
  }): Promise<AuthSession> {
    const startedAt = Date.now();
    if (input.signal?.aborted) throw new Error('pairing_cancelled');
    if (!(await this.store.available())) {
      throw new AuthError(
        AuthErrorCode.secureStore,
        t('authf.noKeychain'),
      );
    }
    const serverUrl = normalizeServerUrl(input.serverUrl);
    const user = await fetchMe({
      serverUrl,
      accessToken: input.accessToken,
      signal: input.signal,
    });
    if (input.signal?.aborted) throw new Error('pairing_cancelled');
    const session: AuthSession = {
      serverUrl,
      userId: user.id,
      userName: user.name,
      accessToken: input.accessToken,
      refreshToken: input.refreshToken,
      expiresAt: this.clock() + input.expiresIn * 1000,
      grantId: input.grantId ?? '',
      scopes: input.scopes ?? [],
    };
    if (user.email) session.userEmail = user.email;
    if (user.avatarUrl) session.avatarUrl = user.avatarUrl;

    this.lifetimeMs = input.expiresIn * 1000;
    try {
      await this.store.save(session);
      await saveServerUrl(session.serverUrl).catch(() => undefined);
    } catch (error) {
      throw error instanceof SecureStoreUnavailableError
        ? error
        : new AuthError(
            AuthErrorCode.secureStore,
            (error as Error)?.message ?? t('authf.credSaveFailed'),
          );
    }
    this.setSession(session);
    log.info('配对登录完成', { userId: session.userId });
    // 与浏览器登录共用一个成功事件，mode 区分来源（见 docs/APP-LOGGING.md 4.3）
    logEvent('auth.ok', 'info', {
      scope: 'login-flow',
      mode: 'pairing',
      user_id: session.userId,
      ms: Date.now() - startedAt,
    });
    return session;
  }

  private fail(error: Error): void {
    log.error('登录失败', describeError(error));
    const waiter = this.waiter;
    this.waiter = null;
    // 冷启动场景没有等待者：错误只体现在「没有登录态」，由界面决定提示
    if (waiter) waiter.reject(error);
  }

  /** 把各层错误收成可展示的登录错误，同时保留原始信息便于排查。 */
  private toLoginError(error: unknown): Error {
    if (error instanceof AuthError) return error;
    if (error instanceof SecureStoreUnavailableError) {
      return new AuthError(AuthErrorCode.secureStore, error.message);
    }
    return error instanceof Error ? error : new Error(String(error));
  }

  /* ---------------- 启动恢复 ---------------- */

  async restore(
    options: { backgroundRefresh?: boolean } = {},
  ): Promise<AuthSession | null> {
    this.ensureListener();
    this.restoreAttempted = true;

    // 先补处理冷启动 URL：App 被杀后由授权回调拉起时，登录是在这里完成的，
    // 顺序颠倒会让紧接着的 store.load 读到「还没有凭据」。
    await this.ensureInitialUrl();

    // 单账号时代的凭据放在固定 service 下；搬到按 accountKey 派生的位置，
    // 否则升级后账号列表会是空的，用户以为账号丢了。
    await accountStore.migrateLegacy().catch(error => {
      log.warn('迁移旧凭据失败', describeError(error));
    });

    const stored = await this.store.load();
    if (!stored) {
      this.setSession(null);
      return null;
    }

    this.setSession(stored);
    /*
      后台补一次用户资料。

      凭据里只存了登录那一刻的姓名/邮箱/头像；服务端后来补上的头像
      （avatar_url 是后加的字段）在老凭据里没有，界面会一直显示姓名首字。
      这里不阻塞启动：拿不到就用本地那份，网络问题不该拖慢冷启动。
    */
    this.refreshProfile(stored).catch(() => undefined);

    if (!needsRefresh(stored.expiresAt, this.clock(), this.lifetimeMs)) {
      return stored;
    }

    if (options.backgroundRefresh) {
      // accessToken() 仍等待同一个刷新 Promise，不会把过期 token 交给业务请求。
      // 授权失效时 refresh() 仍会清凭据，并通过 onChange 通知界面退出。
      this.refresh(stored).catch(error => {
        log.warn('后台恢复凭据失败', describeError(error));
        logEvent('auth.restore.result', 'warn', {
          scope: 'auth',
          ok: false,
          background: true,
          error,
        });
      });
      return this.session;
    }

    try {
      await this.refresh(stored);
      return this.session;
    } catch (error) {
      // 网络错误保留凭据等下次重试；invalid_grant 已在 refresh 内清空
      if (isSessionExpired(error)) return null;
      return this.session;
    }
  }

  /**
   * 拉一次 /me，把姓名、邮箱、头像同步进会话并落盘。
   *
   * 失败一律忽略：这是锦上添花的资料刷新，不该影响登录态本身。
   * 只有资料真的变了才写库，避免每次冷启动都动一次 keychain。
   */
  private async refreshProfile(current: AuthSession): Promise<void> {
    const token = await this.accessToken().catch(() => null);
    if (!token) return;

    const user = await fetchMe({
      serverUrl: current.serverUrl,
      accessToken: token,
    });
    const latest = this.session;
    // 期间用户可能已经切换账号或退出，此时不要写回旧会话
    if (!latest || latest.userId !== current.userId) return;

    const changed =
      latest.userName !== user.name ||
      latest.userEmail !== user.email ||
      latest.avatarUrl !== user.avatarUrl;
    if (!changed) return;

    /*
      头像地址可能被服务端有意清空（比如用户删了头像），
      所以这里用 undefined 覆盖而不是「有值才写」。
    */
    const next: AuthSession = {
      ...latest,
      userName: user.name,
      userEmail: user.email,
      avatarUrl: user.avatarUrl,
    };
    this.setSession(next);
    await this.store.save(next).catch(error => {
      log.warn('同步用户资料后写盘失败', describeError(error));
    });
    log.info('用户资料已更新', { hasAvatar: Boolean(next.avatarUrl) });
  }

  /* ---------------- 取用与刷新 ---------------- */

  async accessToken(): Promise<string> {
    if (!this.session && !this.restoreAttempted) await this.restore();
    const session = this.requireSession();
    if (!needsRefresh(session.expiresAt, this.clock(), this.lifetimeMs)) {
      return session.accessToken;
    }
    return this.refresh(session);
  }

  private requireSession(): AuthSession {
    if (!this.session) {
      throw new AuthError(AuthErrorCode.unauthenticated, t('authf.notSignedIn'));
    }
    return this.session;
  }

  /**
   * 刷新 access token。
   *
   * 新 expiresAt = 收到响应时刻 + expires_in × 1000。
   * 不按请求发起时刻算：服务端已把处理耗时扣在 expires_in 里，
   * 用响应时刻只会更保守，本地过期时间绝不会晚于服务端。
   */
  private refresh(session: AuthSession): Promise<string> {
    /*
      调用方可能拿着刷新前的旧快照进来（并发，或 await 之间被切走）。
      以当前会话为准：拿旧 refresh token 再刷一次会被判重放。
    */
    const base = this.latestSessionFor(session);
    const key = this.grantKey(base);
    const inFlight = this.refreshing;
    if (inFlight && inFlight.key === key) return inFlight.run;

    const run = (async () => {
      try {
        const grant = await this.requestGrant(base);
        const next = this.withGrant(base, grant);
        this.lifetimeMs = grant.expiresIn * 1000;

        this.setSession(next);
        /*
          服务端已经把旧 refresh token 轮换掉了。新 token 没落盘就意味着
          下次启动会拿旧 token 再刷一次，被判重放后整个授权族被撤销——
          所以这里不能像以前那样静默吞掉，必须重试并留下证据。

          落盘最终失败也不阻断本次使用：内存里已经是新 token，
          本次进程内不会再触发重放；重启后最多丢一次登录，好过当场登出。
        */
        await this.persist(next);
        return next.accessToken;
      } catch (error) {
        if (isInvalidGrant(error)) {
          /*
            授权已失效：清凭据、要求重新登录。

            只清凭据不清索引：账号还在用户名下，登录页要能列出它，
            让用户一键重登。把索引一起删掉会让界面退回「没有账号的欢迎页」，
            看起来像账号凭空消失——26.1120.1 那次反馈就是这个观感。
          */
          this.setSession(null);
          if (this.store.clearCredential) {
            await this.store.clearCredential();
          } else {
            await this.store.clear();
          }
          logEvent('auth.session.expired', 'warn', {
            scope: 'auth',
            stage: 'refresh',
            code: 'invalid_grant',
            kept_account: Boolean(this.store.clearCredential),
          });
          throw new AuthError(
            AuthErrorCode.sessionExpired,
            t('authf.sessionExpired'),
          );
        }
        // 网络错误、超时、5xx：保留凭据，交给调用方重试
        throw error;
      }
    })();
    this.refreshing = { key, run };
    // 用 then(, ) 而不是 finally：避免派生一个没人接的 rejected promise
    run.then(
      () => {
        if (this.refreshing?.run === run) this.refreshing = null;
      },
      () => {
        if (this.refreshing?.run === run) this.refreshing = null;
      },
    );
    return run;
  }

  /**
   * 同一个 refresh token 只发一次刷新请求。
   *
   * accessToken() 取用、切账号、登录页探测都会刷新；并发走到这里时共用
   * 同一个 Promise。否则第二个请求拿的还是旧 token，服务端按重放处理，
   * 直接把整个授权族撤销。
   */
  private requestGrant(
    session: AuthSession,
  ): Promise<TokenGrant> {
    const key = `${session.serverUrl}\n${session.refreshToken}`;
    const existing = this.grantRequests.get(key);
    if (existing) return existing;
    const run = this.oauth.refreshToken({
      serverUrl: session.serverUrl,
      refreshToken: session.refreshToken,
    }).finally(() => {
      this.grantRequests.delete(key);
    });
    this.grantRequests.set(key, run);
    return run;
  }

  private grantKey(session: AuthSession): string {
    return `${session.serverUrl}\n${session.refreshToken}`;
  }

  /**
   * 同一账号如果内存里的会话已经更新过（refresh token 变了），以内存为准。
   *
   * 登录页探测、切账号、accessToken() 都可能拿到旧快照；用旧 refresh token
   * 再刷一次会被服务端判重放，代价是整个授权族被撤销。
   */
  private latestSessionFor(session: AuthSession): AuthSession {
    const current = this.session;
    if (
      current &&
      current.serverUrl === session.serverUrl &&
      current.userId === session.userId &&
      current.refreshToken !== session.refreshToken
    ) {
      return current;
    }
    return session;
  }

  /**
   * 保存刷新后的凭据，失败重试两次。
   *
   * 重试是因为这里失败的代价不对称：一次偶发的 KeyStore 忙/锁屏，
   * 换来的是重启后必然重放、整族被撤销。
   */
  private async persist(session: AuthSession): Promise<boolean> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await this.store.save(session);
        return true;
      } catch (error) {
        if (attempt === 3) {
          logEvent('auth.refresh.persist.failed', 'error', {
            scope: 'auth',
            attempt,
            error,
          });
          return false;
        }
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 100 * attempt);
          // 单测与后台任务里不该因为这个定时器吊住事件循环
          (timer as unknown as { unref?: () => void }).unref?.();
        });
      }
    }
    return false;
  }

  /** 把刷新结果套到旧会话上；响应没轮换 refresh token 时沿用旧值。 */
  private withGrant(session: AuthSession, grant: TokenGrant): AuthSession {
    return {
      ...session,
      accessToken: grant.accessToken,
      refreshToken: grant.refreshToken ?? session.refreshToken,
      expiresAt: this.clock() + grant.expiresIn * 1000,
      grantId: grant.grantId ?? session.grantId,
      scopes: grant.scopes ?? session.scopes,
    };
  }

  /* ---------------- 多账号 ---------------- */

  /**
   * 本机已有账号。
   *
   * `loggedIn` 要实际探一次密钥库：索引里记着账号，但凭据可能已被退出登录清掉。
   * 逐个读会有 N 次 keychain 调用，但账号数通常 < 5，可以接受。
   */
  async listAccounts(): Promise<AccountSummary[]> {
    const records = await this.accounts.listAccounts();
    const currentKey = await this.accounts.currentKey();
    const out: AccountSummary[] = [];
    for (const record of records) {
      const stored = await this.accounts
        .load(record.accountKey)
        .catch(() => null);
      const summary: AccountSummary = {
        accountKey: record.accountKey,
        serverUrl: record.serverUrl,
        userId: record.userId,
        userName: record.userName,
        lastUsedAt: record.lastUsedAt,
        loggedIn: stored !== null,
        isCurrent: record.accountKey === currentKey,
      };
      if (record.userEmail) summary.userEmail = record.userEmail;
      if (record.avatarUrl) summary.avatarUrl = record.avatarUrl;
      out.push(summary);
    }
    return out;
  }

  /**
   * 探测某个账号的登录是否仍然有效。
   *
   * 顺序刻意是「先试 access token，再试 refresh」：
   * - access token 通常没过期，用 /me 探一次就够，完全不消耗 refresh token；
   * - 过期了才去刷新，刷新成功顺手把新凭据存回去（等于免费续期一次）。
   *
   * 网络错误、超时、5xx 一律报 `unreachable`：这既不能证明有效，
   * 也不能证明失效。把它当成失效会让用户在地铁里丢掉所有账号。
   *
   * 超时故意比常规请求短：这是列表里的补标注，不该让用户等太久，
   * 超时后按 unreachable 处理，下次进列表会再探。
   */
  async probeAccount(accountKey: string): Promise<AccountHealth> {
    const loaded = await this.accounts.load(accountKey).catch(() => null);
    if (!loaded) return 'expired';
    // 索引里可能是刷新前的旧快照：以内存里更新的那份为准，避免重放旧 token
    const stored = this.latestSessionFor(loaded);

    const signal = createTimeoutSignal(PROBE_TIMEOUT_MS);

    /** 用给定 token 问一次 /me；401 会抛 ApiError，其余按不可达处理。 */
    const check = async (
      token: string,
    ): Promise<'ok' | 'unauthorized' | 'other'> => {
      try {
        await fetchMe({
          serverUrl: stored.serverUrl,
          accessToken: token,
          signal,
        });
        return 'ok';
      } catch (error) {
        const status = (error as { status?: unknown })?.status;
        if (status === 401) return 'unauthorized';
        return 'other';
      }
    };

    // 1) access token 还有效就只探一次，不动 refresh token
    if (!needsRefresh(stored.expiresAt, this.clock(), this.lifetimeMs)) {
      const result = await check(stored.accessToken);
      if (result === 'ok') return 'ok';
      if (result === 'other') return 'unreachable';
      // 401 落到下面走刷新
    }

    /*
      2) 刷新。成功就把新凭据存回去，失败按原因分三类。

      走 requestGrant 而不是直接调 oauth：探测与 accessToken() 可能同时
      对同一个账号刷新，重复使用同一个 refresh token 会被服务端判重放，
      整族撤销。这里共用同一次请求，也避免两个响应互相覆盖。
    */
    try {
      const grant = await this.requestGrant(stored);
      const next = this.withGrant(stored, grant);

      // 存不进去不能报失效，但必须留下证据：重启后会重放旧 token
      try {
        await this.accounts.save(next);
      } catch (error) {
        logEvent('auth.refresh.persist.failed', 'error', {
          scope: 'auth',
          attempt: 1,
          error,
        });
      }
      return 'ok';
    } catch (error) {
      if (isInvalidGrant(error)) {
        log.info('探测发现登录已失效', { accountKey });
        return 'expired';
      }
      log.warn('探测失败（非失效）', describeError(error));
      return 'unreachable';
    }
  }

  /**
   * 切到已有账号。
   *
   * 凭据在就直接恢复并设为当前；已被退出返回 null（调用方据此引导重新登录）。
   * 切换会作废在途登录，避免两个 state 同时有效。
   */
  async switchTo(accountKey: string): Promise<AuthSession | null> {
    log.info('切换账号', { accountKey });
    const stored = await this.accounts.load(accountKey);
    if (!stored) {
      log.warn('该账号没有可用凭据，需要重新登录');
      return null;
    }
    // 上一次没走完的登录作废
    this.pending = null;
    await this.pendingStore.clear().catch(() => undefined);
    this.cancelWaiter();

    await this.accounts.setCurrentKey(accountKey);
    await this.accounts.rememberSession?.(stored);
    this.setSession(stored);
    this.restoreAttempted = true;

    // 顺手按需刷新：切过去的账号可能已经过期
    if (needsRefresh(stored.expiresAt, this.clock(), this.lifetimeMs)) {
      try {
        await this.refresh(stored);
        return this.session;
      } catch (error) {
        if (isSessionExpired(error)) return null;
        return this.session;
      }
    }
    return stored;
  }

  /** 移除账号：撤销凭据并摘掉索引条目。当前账号被移除时回到无登录态。 */
  async removeAccount(accountKey: string): Promise<void> {
    log.info('移除账号', { accountKey });
    const stored = await this.accounts.load(accountKey);
    const isCurrent = (await this.accounts.currentKey()) === accountKey;
    if (isCurrent) this.setSession(null);
    await this.accounts.clear(accountKey);
    if (!stored) return;
    await Promise.all([
      this.oauth
        .revokeToken({
          serverUrl: stored.serverUrl,
          token: stored.refreshToken,
          tokenTypeHint: 'refresh_token',
        })
        .catch(() => undefined),
      this.oauth
        .revokeToken({
          serverUrl: stored.serverUrl,
          token: stored.accessToken,
          tokenTypeHint: 'access_token',
        })
        .catch(() => undefined),
    ]);
  }

  /** 上次用过的服务地址，登录页预填用。 */
  async lastServerUrl(): Promise<string | null> {
    return loadServerUrl();
  }

  /* ---------------- 退出 ---------------- */

  async signOut(): Promise<void> {
    const session = this.session ?? (await this.store.load());
    this.setSession(null);
    this.pending = null;
    await this.pendingStore.clear().catch(() => undefined);
    // 本地先清：即使撤销请求失败，用户也已经在这台设备上退出了
    await this.store.clear();
    if (!session) return;

    // refresh + access 都撤销；失败忽略（服务端可能已失效或网络不通）
    await Promise.all([
      this.oauth
        .revokeToken({
          serverUrl: session.serverUrl,
          token: session.refreshToken,
          tokenTypeHint: 'refresh_token',
        })
        .catch(() => undefined),
      this.oauth
        .revokeToken({
          serverUrl: session.serverUrl,
          token: session.accessToken,
          tokenTypeHint: 'access_token',
        })
        .catch(() => undefined),
    ]);
  }
}

/** 判断错误是否为 invalid_grant：服务端认定授权族失效。 */
export function isInvalidGrant(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return (error as { code?: unknown }).code === 'invalid_grant';
}

function isSessionExpired(error: unknown): boolean {
  return (
    error instanceof AuthError && error.code === AuthErrorCode.sessionExpired
  );
}

/** 生产单例。界面直接 import 这个，不要自己 new。 */
export const auth: AuthService = new SessionAuthService();

/** 测试与多实例场景用工厂。 */
export function createAuthService(
  options: AuthServiceOptions = {},
): AuthService {
  return new SessionAuthService(options);
}

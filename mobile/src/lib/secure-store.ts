/**
 * [INPUT]: 依赖 src/native/keychain 的平台密钥库实现（Android/iOS 走 react-native-keychain，
 *          鸿蒙走 AssetStoreKit 的 TurboModule）与 AsyncStorage。
 * [OUTPUT]: 提供多账号凭据存储：按账号 ID 派生 service 名、账号索引、当前账号。
 * [POS]: 凭据持久化层；token 只在密钥库里，索引里只有非机密元信息。
 * [PROTOCOL]: 账号键 = serverUrl + userId，与桌面端一致；索引结构见 docs/IMPLEMENTATION-PLAN.md。
 *
 * 多账号的关键设计：
 * - 每个账号一条 keychain 记录，service = `com.monkeyai.control.session.<accountKey>`
 * - 账号索引存在 AsyncStorage，只放 accountKey / 展示信息 / 是否已登录
 * - 「当前账号」也存 AsyncStorage，切换账号只是改这个指针
 * - token 永远在密钥库；索引里绝不出现 token
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import { platformKeychain } from '../native/keychain';
import type { AuthSession } from '../types';
import { createLogger, describeError } from './log';
import { logEvent } from '../log';
import { t } from '../i18n';

const log = createLogger('secure-store');

/** 单账号记录的 service 前缀；后面拼 accountKey。 */
export const CREDENTIAL_SERVICE_PREFIX = 'com.monkeyai.control.session';
/** 旧版本用的单一 service；迁移时读一次。 */
export const LEGACY_CREDENTIAL_SERVICE = CREDENTIAL_SERVICE_PREFIX;

/** 账号索引（非机密）。 */
export const ACCOUNTS_KEY = 'monkeyai.auth.accounts';
/** 当前账号的 accountKey。 */
export const CURRENT_ACCOUNT_KEY = 'monkeyai.auth.current';
/** 上次用过的服务地址，登录页预填。 */
export const SERVER_URL_KEY = 'monkeyai.auth.serverUrl';

/** 在途登录参数（PKCE verifier），逻辑上仍属机密，放密钥库。 */
export const PENDING_LOGIN_SERVICE = 'com.monkeyai.control.pendingLogin';
export const PENDING_LOGIN_TTL_MS = 10 * 60 * 1000;

export interface PendingLoginRecord {
  state: string;
  verifier: string;
  serverUrl: string;
  startedAt: number;
}

export interface PendingLoginStore {
  save(record: PendingLoginRecord): Promise<void>;
  load(): Promise<PendingLoginRecord | null>;
  clear(): Promise<void>;
}

export class SecureStoreUnavailableError extends Error {
  constructor(message = t('c7.secureStoreUnavailable')) {
    super(message);
    this.name = 'SecureStoreUnavailableError';
  }
}

export interface KeychainLike {
  setGenericPassword(
    username: string,
    password: string,
    options?: { service?: string },
  ): Promise<false | { service: string; storage: string }>;
  getGenericPassword(options?: {
    service?: string;
  }): Promise<false | { username: string; password: string; service: string }>;
  resetGenericPassword(options?: { service?: string }): Promise<boolean>;
  hasGenericPassword(options?: { service?: string }): Promise<boolean>;
  getAllGenericPasswordServices?(): Promise<string[]>;
}

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface CredentialStoreOptions {
  platformOS?: string;
  /**
   * 注入密钥库实现；**显式传 null 表示「这个平台没有实现」**。
   *
   * 必须用 `'keychain' in options` 判断而不是 `??`：后者分不清
   * 「没传」与「显式传 null」，而这两者的语义正好相反
   * （前者要自动解析当前平台的实现，后者要报不可用）。
   */
  keychain?: KeychainLike | null;
  storage?: KeyValueStore;
  /** 注入时钟；在途登录的 TTL 判定用。测试可控制时间。 */
  now?: () => number;
}

/**
 * 哪些平台没有可用的密钥库实现。
 *
 * 早先鸿蒙被归进这里（当时确实没有 keychain 移植包，误判成支持会让 token
 * 落到明文里）。现在鸿蒙走自己的 AssetStoreKit 模块（src/native/keychain.ts），
 * 所以只在「平台报 harmony 且模块没注册上」时才真正不可用——
 * 那是 platformKeychain() 返回 null 的情形，由调用方判空处理。
 *
 * 保留这个函数是为了兼容已有测试与将来新增的平台判断；当前恒返回 false。
 */
export function isUnsupportedPlatform(_os: string): boolean {
  return false;
}

/** 账号索引条目。只放展示信息与登录态，任何 token 都不许进来。 */
export interface AccountRecord {
  /** `${serverUrl}#${userId}` 的稳定键 */
  accountKey: string;
  serverUrl: string;
  userId: string;
  userName: string;
  userEmail?: string;
  /** 头像地址；SSO 账号才有，缺失时界面用姓名首字 */
  avatarUrl?: string;
  /** 上次使用时间，用于排序 */
  lastUsedAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(
  source: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = source[key];
  return typeof value === 'string' ? value : undefined;
}

/** 账号键：同一服务器上的同一用户是同一个账号。 */
export function accountKeyOf(serverUrl: string, userId: string): string {
  return `${serverUrl.replace(/\/+$/, '')}#${userId}`;
}

/** 由 accountKey 派生 keychain service 名。 */
export function serviceOf(accountKey: string): string {
  // keychain 的 service 不能太长；用稳定哈希避免超长 URL 撑爆。
  return `${CREDENTIAL_SERVICE_PREFIX}.${shortHash(accountKey)}`;
}

/** 32 位 FNV-1a；只用于生成稳定的 service 后缀，不是安全哈希。 */
function shortHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * 解析密钥库里存的 JSON。
 * 任一段缺失或类型不对都返回 null —— 与其带着半条残缺凭据去发请求，
 * 不如让用户重新登录。
 */
export function parseSession(raw: string): AuthSession | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const serverUrl = readString(parsed, 'serverUrl');
  const userId = readString(parsed, 'userId');
  const userName = readString(parsed, 'userName');
  const accessToken = readString(parsed, 'accessToken');
  const refreshToken = readString(parsed, 'refreshToken');
  const grantId = readString(parsed, 'grantId');
  const expiresAt = parsed.expiresAt;
  const scopes = parsed.scopes;

  if (
    !serverUrl ||
    !userId ||
    !userName ||
    !accessToken ||
    refreshToken === undefined ||
    grantId === undefined ||
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt) ||
    !Array.isArray(scopes)
  ) {
    return null;
  }

  const userEmail = readString(parsed, 'userEmail');
  const avatarUrl = readString(parsed, 'avatarUrl');
  const session: AuthSession = {
    serverUrl,
    userId,
    userName,
    accessToken,
    refreshToken,
    expiresAt,
    grantId,
    // 非字符串项过滤掉而不是整条拒绝：一个脏 scope 不该让用户重新登录
    scopes: scopes.filter((scope): scope is string => typeof scope === 'string'),
  };
  if (userEmail) session.userEmail = userEmail;
  if (avatarUrl) session.avatarUrl = avatarUrl;
  return session;
}

function parseAccounts(raw: string | null): AccountRecord[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: AccountRecord[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) continue;
    const accountKey = readString(item, 'accountKey');
    const serverUrl = readString(item, 'serverUrl');
    const userId = readString(item, 'userId');
    const userName = readString(item, 'userName');
    const lastUsedAt = item.lastUsedAt;
    if (!accountKey || !serverUrl || !userId || !userName) continue;
    if (typeof lastUsedAt !== 'number' || !Number.isFinite(lastUsedAt)) continue;
    const record: AccountRecord = { accountKey, serverUrl, userId, userName, lastUsedAt };
    const userEmail = readString(item, 'userEmail');
    if (userEmail) record.userEmail = userEmail;
    const avatarUrl = readString(item, 'avatarUrl');
    if (avatarUrl) record.avatarUrl = avatarUrl;
    out.push(record);
  }
  return out;
}

/**
 * 当前平台的密钥库。
 *
 * 不在模块顶层 require react-native-keychain：鸿蒙上它没有原生实现，
 * 静态引入会在 App 初始化时就碰到那个缺失的模块。改成惰性取，
 * 拿不到就返回 null，由各方法转成 SecureStoreUnavailableError。
 */
function resolveKeychain(): KeychainLike | null {
  return platformKeychain();
}

/**
 * 多账号凭据存储。
 *
 * 每个账号一条 keychain 记录；账号索引与当前指针在 AsyncStorage。
 * 索引里永远不出现 token —— 即使 AsyncStorage 被读到，也拿不到凭据。
 */
export class MultiAccountCredentialStore {
  private readonly platformOS: string;
  /** 当前平台的密钥库；null 表示这个平台没有实现，调用方要报不可用 */
  private readonly keychain: KeychainLike | null;
  private readonly storage: KeyValueStore;
  private probed = false;

  constructor(options: CredentialStoreOptions = {}) {
    this.platformOS = options.platformOS ?? String(Platform.OS);
    this.keychain =
      'keychain' in options ? (options.keychain ?? null) : resolveKeychain();
    this.storage = options.storage ?? (AsyncStorage as KeyValueStore);
  }

  async available(): Promise<boolean> {
    if (isUnsupportedPlatform(this.platformOS)) return false;
    // 平台没有密钥库实现（例如鸿蒙模块没注册上）：如实报不可用，别让上层以为能存
    if (!this.keychain) return false;
    if (this.probed) return true;
    try {
      await this.keychain.hasGenericPassword({ service: LEGACY_CREDENTIAL_SERVICE });
      this.probed = true;
      return true;
    } catch {
      return false;
    }
  }

  /* ---------------- 账号索引 ---------------- */

  async listAccounts(): Promise<AccountRecord[]> {
    try {
      const raw = await this.storage.getItem(ACCOUNTS_KEY);
      return parseAccounts(raw).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    } catch {
      return [];
    }
  }

  private async writeAccounts(accounts: AccountRecord[]): Promise<void> {
    await this.storage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
  }

  /** 记下（或更新）一个账号在索引里的条目。 */
  async rememberSession(session: AuthSession): Promise<void> {
    const accountKey = accountKeyOf(session.serverUrl, session.userId);
    const accounts = await this.listAccounts();
    const rest = accounts.filter(item => item.accountKey !== accountKey);
    const record: AccountRecord = {
      accountKey,
      serverUrl: session.serverUrl,
      userId: session.userId,
      userName: session.userName,
      lastUsedAt: Date.now(),
    };
    if (session.userEmail) record.userEmail = session.userEmail;
    if (session.avatarUrl) record.avatarUrl = session.avatarUrl;
    await this.writeAccounts([record, ...rest]);
  }

  /** 当前账号键；没有返回 null。 */
  async currentKey(): Promise<string | null> {
    try {
      return await this.storage.getItem(CURRENT_ACCOUNT_KEY);
    } catch {
      return null;
    }
  }

  async setCurrentKey(accountKey: string | null): Promise<void> {
    try {
      if (accountKey === null) {
        await this.storage.removeItem(CURRENT_ACCOUNT_KEY);
      } else {
        await this.storage.setItem(CURRENT_ACCOUNT_KEY, accountKey);
      }
    } catch {
      /* 指针写不进去不影响本次会话，下次启动会回退到索引第一条 */
    }
  }

  /* ---------------- 单账号凭据 ---------------- */

  async save(session: AuthSession): Promise<void> {
    if (isUnsupportedPlatform(this.platformOS)) {
      throw new SecureStoreUnavailableError();
    }
    const keychain = this.keychain;
    if (!keychain) throw new SecureStoreUnavailableError();
    const accountKey = accountKeyOf(session.serverUrl, session.userId);
    let result: unknown;
    try {
      result = await keychain.setGenericPassword(
        accountKey,
        JSON.stringify(session),
        { service: serviceOf(accountKey) },
      );
    } catch (error) {
      // 密钥库不可用时登录必然失败，必须留下可定位的码（iOS 常见 -34018）
      logEvent('keychain.op.result', 'warn', {
        scope: 'secure-store',
        op: 'set',
        platform: this.platformOS,
        error,
      });
      throw new SecureStoreUnavailableError(
        `secure_store_write_failed: ${(error as Error)?.message ?? 'unknown'}`,
      );
    }
    if (result === false) {
      logEvent('keychain.op.result', 'warn', {
        scope: 'secure-store',
        op: 'set',
        platform: this.platformOS,
        code: 'secure_store_write_failed',
      });
      throw new SecureStoreUnavailableError('secure_store_write_failed');
    }
    await this.rememberSession(session);
    await this.setCurrentKey(accountKey);
    // serverUrl 单独留一份明文：登录页要在「未登录」状态下也能预填。
    try {
      await this.storage.setItem(SERVER_URL_KEY, session.serverUrl);
    } catch {
      /* 见上 */
    }
  }

  async load(accountKey?: string): Promise<AuthSession | null> {
    if (isUnsupportedPlatform(this.platformOS)) return null;
    const keychain = this.keychain;
    if (!keychain) return null;
    const key = accountKey ?? (await this.currentKey());
    if (!key) return null;

    let credentials: false | { username: string; password: string };
    try {
      credentials = await keychain.getGenericPassword({ service: serviceOf(key) });
    } catch (error) {
      logEvent('keychain.op.result', 'warn', {
        scope: 'secure-store',
        op: 'get',
        platform: this.platformOS,
        error,
      });
      return null;
    }
    if (!credentials) return null;
    const session = parseSession(credentials.password);
    if (!session) {
      log.warn('凭据内容损坏，清除该账号记录', { accountKey: key });
      logEvent('cache.read.fail', 'warn', {
        scope: 'secure-store',
        kind: 'credential',
        reason: 'corrupt',
      });
      await this.clear(key);
      return null;
    }
    return session;
  }

  async clear(accountKey?: string): Promise<void> {
    if (isUnsupportedPlatform(this.platformOS)) return;
    const keychain = this.keychain;
    if (!keychain) return;
    const key = accountKey ?? (await this.currentKey());
    if (key) {
      try {
        await keychain.resetGenericPassword({ service: serviceOf(key) });
      } catch (error) {
        log.warn('清除凭据失败', describeError(error));
        logEvent('keychain.op.result', 'warn', {
          scope: 'secure-store',
          op: 'delete',
          platform: this.platformOS,
          error,
        });
      }
      // 从索引里摘掉
      const accounts = await this.listAccounts();
      await this.writeAccounts(accounts.filter(item => item.accountKey !== key));
      const current = await this.currentKey();
      if (current === key) {
        const [next] = await this.listAccounts();
        await this.setCurrentKey(next?.accountKey ?? null);
      }
    }
    // 兼容旧版本的单槽位记录
    try {
      await keychain.resetGenericPassword({ service: LEGACY_CREDENTIAL_SERVICE });
    } catch {
      /* 没有就无所谓 */
    }
  }

  /**
   * 从旧版单账号存储迁移到多账号。
   *
   * 旧版把凭据放在固定的 LEGACY_CREDENTIAL_SERVICE 下，
   * 新版按 accountKey 派生 service。首次启动时搬一次，搬完删旧记录。
   */
  async migrateLegacy(): Promise<AuthSession | null> {
    if (isUnsupportedPlatform(this.platformOS)) return null;
    const keychain = this.keychain;
    if (!keychain) return null;
    let legacy: false | { username: string; password: string };
    try {
      legacy = await keychain.getGenericPassword({ service: LEGACY_CREDENTIAL_SERVICE });
    } catch {
      return null;
    }
    if (!legacy) return null;
    const session = parseSession(legacy.password);
    if (!session) {
      log.warn('旧凭据无法解析，丢弃');
      await keychain
        .resetGenericPassword({ service: LEGACY_CREDENTIAL_SERVICE })
        .catch(() => undefined);
      return null;
    }
    log.info('迁移旧版单账号凭据', { userId: session.userId, serverUrl: session.serverUrl });
    await this.save(session);
    // 新记录写好后才删旧的，避免中途失败丢凭据
    await keychain
      .resetGenericPassword({ service: LEGACY_CREDENTIAL_SERVICE })
      .catch(() => undefined);
    return session;
  }
}

/** 兼容旧名：单账号时代的 service 常量。 */
export const CREDENTIAL_SERVICE = LEGACY_CREDENTIAL_SERVICE;

/** 生产用单例；平台判定在构造时读取 Platform.OS。 */
export const accountStore = new MultiAccountCredentialStore();

/**
 * 兼容旧接口的单账号视图。
 *
 * 只操作「当前账号」这一条记录；新增代码用 accountStore 拿多账号能力。
 * 保留它是为了让已有调用点与测试不必同步重写。
 */
export const credentialStore = {
  available: () => accountStore.available(),
  load: () => accountStore.load(),
  save: (session: AuthSession) => accountStore.save(session),
  clear: () => accountStore.clear(),
};

export function createCredentialStore(
  options: CredentialStoreOptions = {},
): typeof credentialStore {
  const store = new MultiAccountCredentialStore(options);
  return {
    available: () => store.available(),
    load: () => store.load(),
    save: session => store.save(session),
    clear: () => store.clear(),
  };
}

/** 测试用工厂。 */
export function createAccountStore(
  options: CredentialStoreOptions = {},
): MultiAccountCredentialStore {
  return new MultiAccountCredentialStore(options);
}

/* ---------------- 服务地址与在途登录 ---------------- */

/** 读上次用过的服务地址；没有则返回 null，由调用方退回默认值。 */
export async function loadServerUrl(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(SERVER_URL_KEY);
  } catch {
    return null;
  }
}

export async function saveServerUrl(serverUrl: string): Promise<void> {
  try {
    await AsyncStorage.setItem(SERVER_URL_KEY, serverUrl);
  } catch {
    /* 预填失败不影响登录 */
  }
}

/**
 * 在途登录参数。
 *
 * code_verifier 是 PKCE 的唯一秘密，必须进密钥库而不是 AsyncStorage：
 * App 可能在浏览器停留期间被杀，只有它能让我们在重启后继续换票。
 */
export class SystemPendingLoginStore implements PendingLoginStore {
  private readonly platformOS: string;
  /** 当前平台的密钥库；null 表示这个平台没有实现，调用方要报不可用 */
  private readonly keychain: KeychainLike | null;
  private readonly now: () => number;

  constructor(options: CredentialStoreOptions = {}) {
    this.platformOS = options.platformOS ?? String(Platform.OS);
    this.keychain =
      'keychain' in options ? (options.keychain ?? null) : resolveKeychain();
    this.now = options.now ?? (() => Date.now());
  }

  async save(record: PendingLoginRecord): Promise<void> {
    if (isUnsupportedPlatform(this.platformOS)) {
      throw new SecureStoreUnavailableError();
    }
    const keychain = this.keychain;
    if (!keychain) throw new SecureStoreUnavailableError();
    await keychain.setGenericPassword('pending', JSON.stringify(record), {
      service: PENDING_LOGIN_SERVICE,
    });
  }

  async load(): Promise<PendingLoginRecord | null> {
    if (isUnsupportedPlatform(this.platformOS)) return null;
    const keychain = this.keychain;
    if (!keychain) return null;
    let credentials: false | { password: string };
    try {
      credentials = await keychain.getGenericPassword({ service: PENDING_LOGIN_SERVICE });
    } catch {
      return null;
    }
    if (!credentials) return null;
    const record = parsePendingLogin(credentials.password);
    if (!record) {
      await this.clear();
      return null;
    }
    // 过期的在途登录直接作废：授权码本身也只有 2 分钟
    if (this.now() - record.startedAt > PENDING_LOGIN_TTL_MS) {
      await this.clear();
      return null;
    }
    return record;
  }

  async clear(): Promise<void> {
    if (isUnsupportedPlatform(this.platformOS)) return;
    try {
      await this.keychain?.resetGenericPassword({ service: PENDING_LOGIN_SERVICE });
    } catch {
      /* 清不掉就覆盖写，不影响流程 */
    }
  }
}

export function parsePendingLogin(raw: string): PendingLoginRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const state = readString(parsed, 'state');
  const verifier = readString(parsed, 'verifier');
  const serverUrl = readString(parsed, 'serverUrl');
  const startedAt = parsed.startedAt;
  if (!state || !verifier || !serverUrl) return null;
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return null;
  return { state, verifier, serverUrl, startedAt };
}

export const pendingLoginStore: PendingLoginStore = new SystemPendingLoginStore();

export function createPendingLoginStore(
  options: CredentialStoreOptions = {},
): PendingLoginStore {
  return new SystemPendingLoginStore(options);
}

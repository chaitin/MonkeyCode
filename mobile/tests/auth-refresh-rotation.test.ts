/**
 * [INPUT]: 依赖 createAuthService 与注入的假 OAuth / 凭据库，mock 掉运行日志。
 * [OUTPUT]: 锁定重放规避的三件事：并发刷新合并、落盘失败重试与留痕、rt 指纹日志。
 * [POS]: 服务端把重复使用 refresh token 判为重放并撤销整族，这里的回归直接对应登出事故。
 * [PROTOCOL]: 事件契约见 docs/APP-LOGGING.md 4.3 节。
 */

import { refreshTokenPrefix } from '../src/api/oauth';
import type { TokenGrant } from '../src/api/oauth';
import { createAuthService } from '../src/auth/session';
import type { AuthSession } from '../src/types';
import type { CredentialStore } from '../src/services';
import type { PendingLoginStore } from '../src/lib/secure-store';

const mockLogEvent = jest.fn();
jest.mock('../src/log', () => ({
  logEvent: (...args: unknown[]) => mockLogEvent(...args),
}));
jest.mock('../src/api/me', () => ({
  fetchMe: jest.fn(async () => ({ id: 'user-1', name: 'fn ln' })),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const SERVER = 'https://work.test';
const NOW = 1_000_000;

const SESSION: AuthSession = {
  serverUrl: SERVER,
  userId: 'user-1',
  userName: 'fn ln',
  accessToken: 'ACCESS',
  refreshToken: 'RT_OLD',
  expiresAt: NOW,
  grantId: 'g',
  scopes: [],
};

const pending: PendingLoginStore = {
  async save() {},
  async load() {
    return null;
  },
  async clear() {},
};

const linking = {
  async openURL() {
    return true;
  },
  addEventListener() {
    return { remove: () => undefined };
  },
  async getInitialURL() {
    return null;
  },
};

function setup(options: {
  save?: (next: AuthSession) => Promise<void>;
  refresh?: (input: { refreshToken: string }) => Promise<TokenGrant>;
} = {}) {
  const store: CredentialStore = {
    load: async () => SESSION,
    save: jest.fn(options.save ?? (async () => undefined)),
    clear: async () => undefined,
    clearCredential: async () => undefined,
    available: async () => true,
  };
  const refreshToken = jest.fn(
    options.refresh ??
      (async () => ({
        accessToken: 'ACCESS_NEW',
        refreshToken: 'RT_NEW',
        tokenType: 'Bearer',
        expiresIn: 3600,
      })),
  );
  const accounts = {
    listAccounts: jest.fn(async () => []),
    currentKey: jest.fn(async () => null),
    setCurrentKey: jest.fn(async () => undefined),
    load: jest.fn(async () => SESSION),
    save: jest.fn(async () => undefined),
    clear: jest.fn(async () => undefined),
  };
  const auth = createAuthService({
    store,
    accounts,
    pendingStore: pending,
    linking,
    now: () => NOW,
    oauth: {
      exchangeCode: jest.fn(),
      refreshToken,
      revokeToken: jest.fn(async () => undefined),
    },
  });
  return { auth, store, accounts, refreshToken };
}

beforeEach(() => {
  mockLogEvent.mockClear();
});

describe('并发刷新只用一个 refresh token', () => {
  it('同时取用 token 时只发一次刷新请求', async () => {
    const { auth, refreshToken } = setup();
    await auth.restore();

    const results = await Promise.all([
      auth.accessToken(),
      auth.accessToken(),
      auth.accessToken(),
    ]);

    expect(refreshToken).toHaveBeenCalledTimes(1);
    expect(results).toEqual(['ACCESS_NEW', 'ACCESS_NEW', 'ACCESS_NEW']);
  });

  it('探测拿着轮换前的旧凭据时，不会重放', async () => {
    const { auth, refreshToken } = setup();
    await auth.restore();
    // 第一次刷新把 RT_OLD 换成了 RT_NEW
    await auth.accessToken();

    // 探测走的是索引里那份旧快照（RT_OLD），服务端已把它轮换作废
    await expect(auth.probeAccount('k')).resolves.toBe('ok');

    expect(refreshToken).toHaveBeenCalledTimes(1);
  });
});

describe('刷新落盘', () => {
  it('密钥库暂时失败时重试，最终写进新 token', async () => {
    let attempts = 0;
    const saved: AuthSession[] = [];
    const { auth } = setup({
      save: async next => {
        attempts += 1;
        if (attempts < 3) throw new Error('keystore busy');
        saved.push(next);
      },
    });
    await auth.restore();

    await auth.accessToken();

    expect(attempts).toBe(3);
    expect((saved[0] as AuthSession).refreshToken).toBe('RT_NEW');
    expect(mockLogEvent).not.toHaveBeenCalledWith(
      'auth.refresh.persist.failed',
      expect.anything(),
      expect.anything(),
    );
  });

  it('重试仍失败时记 error，但本次仍用新 token', async () => {
    const { auth } = setup({
      save: async () => {
        throw new Error('keystore locked');
      },
    });
    await auth.restore();

    await expect(auth.accessToken()).resolves.toBe('ACCESS_NEW');
    expect(mockLogEvent).toHaveBeenCalledWith(
      'auth.refresh.persist.failed',
      'error',
      expect.objectContaining({ attempt: 3 }),
    );
  });
});

describe('refresh token 前缀', () => {
  it('取原文前 8 位，短令牌也不越界', () => {
    expect(refreshTokenPrefix('abcdefghijklmnop')).toBe('abcdefgh');
    expect(refreshTokenPrefix('short')).toBe('short');
    expect(refreshTokenPrefix('')).toBe('');
  });
});


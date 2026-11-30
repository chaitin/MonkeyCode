/**
 * [INPUT]: 依赖 src/api/oauth 的刷新调用与 src/auth/session 的恢复/配对登录，mock 掉运行日志与 /me。
 * [OUTPUT]: 锁定刷新结果日志、失效时保留账号索引、以及配对登录成功事件。
 * [POS]: 「登录态丢失」现场的可观测性回归；这些事件是判断原因的唯一依据。
 * [PROTOCOL]: 事件契约见 docs/APP-LOGGING.md 4.3 节。
 */

import { refreshToken } from '../src/api/oauth';
import { createAuthService } from '../src/auth/session';
import { fetchMe } from '../src/api/me';
import type { AuthSession } from '../src/types';
import type { CredentialStore } from '../src/services';
import type { PendingLoginStore } from '../src/lib/secure-store';

const mockLogEvent = jest.fn();
jest.mock('../src/log', () => ({
  logEvent: (...args: unknown[]) => mockLogEvent(...args),
}));
jest.mock('../src/api/me', () => ({ fetchMe: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const me = fetchMe as jest.Mock;
const SERVER = 'https://work.test';
const originalFetch = global.fetch;

const SESSION: AuthSession = {
  serverUrl: SERVER,
  userId: 'user-1',
  userName: 'fn ln',
  accessToken: 'ACCESS_doNotUse',
  refreshToken: 'REFRESH_doNotUse',
  expiresAt: 2_000,
  grantId: 'grant-1',
  scopes: [],
};

function reply(status: number, body: unknown): Promise<unknown> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(body)),
  });
}

function fakeFetch(status: number, body: unknown) {
  const fn = jest.fn(() => reply(status, body));
  global.fetch = fn as unknown as typeof global.fetch;
  return fn;
}

const pendingStore: PendingLoginStore = {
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

function storeWith(overrides: Partial<CredentialStore> = {}) {
  return {
    load: jest.fn(async () => SESSION),
    save: jest.fn(async () => undefined),
    clear: jest.fn(async () => undefined),
    clearCredential: jest.fn(async () => undefined),
    available: jest.fn(async () => true),
    ...overrides,
  };
}

function rejectInvalidGrant() {
  return Object.assign(new Error('invalid_grant'), {
    name: 'ApiError',
    code: 'invalid_grant',
    status: 400,
  });
}

beforeEach(() => {
  mockLogEvent.mockClear();
  me.mockReset();
  global.fetch = originalFetch;
});

afterAll(() => {
  global.fetch = originalFetch;
});

describe('刷新结果日志', () => {
  it('成功时记 auth.refresh.result ok', async () => {
    fakeFetch(200, {
      access_token: 'NEW',
      token_type: 'Bearer',
      expires_in: 3600,
    });

    await refreshToken({ serverUrl: SERVER, refreshToken: 'OLD' });

    expect(mockLogEvent).toHaveBeenCalledWith(
      'auth.refresh.result',
      'info',
      expect.objectContaining({
        ok: true,
        rt_prefix: 'OLD',
        // 该响应没带新 refresh_token：沿用旧值，rotated 必须是 false
        rotated: false,
        next_rt_prefix: 'OLD',
      }),
    );
  });

  it('服务端轮换 refresh token 时，能看出前后不是同一版', async () => {
    fakeFetch(200, {
      access_token: 'NEW',
      refresh_token: 'NEW_REFRESH',
      token_type: 'Bearer',
      expires_in: 3600,
    });

    await refreshToken({ serverUrl: SERVER, refreshToken: 'OLD_REFRESH' });

    expect(mockLogEvent).toHaveBeenCalledWith(
      'auth.refresh.result',
      'info',
      expect.objectContaining({
        ok: true,
        rotated: true,
        rt_prefix: 'OLD_REFR',
        next_rt_prefix: 'NEW_REFR',
      }),
    );
  });

  it('失效时把 invalid_grant 与状态码一起吐出来', async () => {
    fakeFetch(400, { error: 'invalid_grant' });

    await expect(
      refreshToken({ serverUrl: SERVER, refreshToken: 'OLD' }),
    ).rejects.toMatchObject({ code: 'invalid_grant', status: 400 });

    expect(mockLogEvent).toHaveBeenCalledWith(
      'auth.refresh.result',
      'warn',
      expect.objectContaining({
        ok: false,
        // 失败时也要能对上「是哪一版令牌被拒了」
        rt_prefix: 'OLD',
        error: expect.anything(),
      }),
    );
  });
});

describe('授权失效时的清理', () => {
  async function expire(store: CredentialStore) {
    const auth = createAuthService({
      store,
      pendingStore,
      linking,
      now: () => 1_000,
      oauth: {
        exchangeCode: jest.fn(),
        refreshToken: jest.fn(async () => {
          throw rejectInvalidGrant();
        }),
        revokeToken: jest.fn(async () => undefined),
      },
    });
    return auth;
  }

  it('只清凭据、保留索引条目', async () => {
    const store = storeWith();
    const auth = await expire(store);

    // 后台恢复不阻塞首屏：restore 先返回旧会话，刷新失败再通过 onChange 收口
    await auth.restore({ backgroundRefresh: true });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(auth.current()).toBeNull();
    expect(store.clearCredential).toHaveBeenCalledTimes(1);
    expect(store.clear).not.toHaveBeenCalled();
    expect(mockLogEvent).toHaveBeenCalledWith(
      'auth.session.expired',
      'warn',
      expect.objectContaining({ code: 'invalid_grant', kept_account: true }),
    );
  });

  it('存储不支持保留条目时退回清索引，并在日志里标出来', async () => {
    const store = storeWith({ clearCredential: undefined });
    const auth = await expire(store);

    await auth.restore({ backgroundRefresh: true });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(auth.current()).toBeNull();
    expect(store.clear).toHaveBeenCalledTimes(1);
    expect(mockLogEvent).toHaveBeenCalledWith(
      'auth.session.expired',
      'warn',
      expect.objectContaining({ kept_account: false }),
    );
  });
});

describe('配对登录成功事件', () => {
  it('记 auth.ok 且 mode 为 pairing', async () => {
    me.mockResolvedValue({ id: 'user-1', name: 'fn ln' });
    const store = storeWith({ load: jest.fn(async () => null) });
    const auth = createAuthService({ store, pendingStore, linking, now: () => 1_000 });

    await auth.completePairingLogin!({
      serverUrl: SERVER,
      accessToken: 'A',
      refreshToken: 'R',
      expiresIn: 3600,
    });

    expect(mockLogEvent).toHaveBeenCalledWith(
      'auth.ok',
      'info',
      expect.objectContaining({ mode: 'pairing', user_id: 'user-1' }),
    );
  });
});


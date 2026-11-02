/**
 * [INPUT]: 依赖 createAuthService 与注入的假凭据库、假 OAuth、假 /me。
 * [OUTPUT]: 覆盖探测的三条路径：令牌有效、需刷新、授权失效；以及不可达不误报。
 * [POS]: 「登录已失效」标注的数据来源；判错会让人误以为账号丢了。
 * [PROTOCOL]: 三态语义见 src/services.ts 的 AccountHealth。
 */

import { createAuthService, PROBE_TIMEOUT_MS } from '../src/auth/session';
import type { AuthSession } from '../src/types';
import type { CredentialStore } from '../src/services';
import type { PendingLoginRecord, PendingLoginStore } from '../src/lib/secure-store';

const SERVER = 'https://example.com';
const NOW = Date.parse('2026-10-27T00:00:00Z');

function session(patch: Partial<AuthSession> = {}): AuthSession {
  return {
    serverUrl: SERVER,
    userId: 'u1',
    userName: '吴权轩',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    // 一小时后到期：默认算「还新鲜」，走 /me 分支
    expiresAt: NOW + 3_600_000,
    grantId: 'g1',
    scopes: ['session:read'],
    ...patch,
  };
}

/** 只实现探测路径用到的四个方法。 */
function storeWith(stored: AuthSession | null): CredentialStore & { saved: AuthSession[] } {
  const saved: AuthSession[] = [];
  return {
    saved,
    available: async () => true,
    load: async () => stored,
    save: async (next: AuthSession) => {
      saved.push(next);
    },
    clear: async () => undefined,
  } as unknown as CredentialStore & { saved: AuthSession[] };
}

function pendingStore(): PendingLoginStore {
  return {
    save: async (_record: PendingLoginRecord) => undefined,
    load: async () => null,
    clear: async () => undefined,
  };
}

interface Options {
  stored?: AuthSession | null;
  refreshToken?: () => Promise<{
    accessToken: string;
    refreshToken?: string;
    tokenType: string;
    expiresIn: number;
  }>;
  me?: () => Promise<unknown>;
}

/** 多账号存储：probeAccount 走的是这一层，不是单账号的 store。 */
function accountsWith(stored: AuthSession | null) {
  const saved: AuthSession[] = [];
  return {
    saved,
    listAccounts: async () => [],
    currentKey: async () => null,
    setCurrentKey: async () => undefined,
    load: async () => stored,
    save: async (next: AuthSession) => {
      saved.push(next);
    },
    clear: async () => undefined,
  };
}

function service(options: Options = {}) {
  const stored = options.stored === undefined ? session() : options.stored;
  const store = storeWith(stored);
  const accounts = accountsWith(stored);
  const refresh = jest.fn(
    options.refreshToken ??
      (async () => ({ accessToken: 'access-2', tokenType: 'Bearer', expiresIn: 3600 })),
  );

  const svc = createAuthService({
    store,
    accounts,
    pendingStore: pendingStore(),
    linking: {
      openURL: async () => undefined,
      addEventListener: () => ({ remove: () => undefined }),
      getInitialURL: async () => null,
    },
    oauth: {
      exchangeCode: async () => {
        throw new Error('探测不该走换票');
      },
      refreshToken: refresh,
      revokeToken: async () => undefined,
    },
    now: () => NOW,
  });

  return { svc, store, accounts, refresh };
}

describe('probeAccount', () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
  });

  /** 让 /me 返回 200。 */
  function meOk(): jest.Mock {
    const mock = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ id: 'u1', name: '吴权轩' }),
    })) as unknown as jest.Mock;
    globalThis.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  /** 让 /me 返回 401。 */
  function meUnauthorized(): jest.Mock {
    const mock = jest.fn(async () => ({
      ok: false,
      status: 401,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ error: 'invalid_token' }),
    })) as unknown as jest.Mock;
    globalThis.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  it('令牌还新鲜时只问一次 /me，不碰 refresh token', async () => {
    const me = meOk();
    const { svc, refresh } = service();

    await expect(svc.probeAccount('k')).resolves.toBe('ok');
    expect(me).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('令牌新鲜但被服务端拒绝（401）时转去刷新', async () => {
    meUnauthorized();
    const { svc, refresh, accounts } = service();

    await expect(svc.probeAccount('k')).resolves.toBe('ok');
    expect(refresh).toHaveBeenCalledTimes(1);
    // 续期成功后要把新凭据存回去，否则下次还是要再刷
    expect(accounts.saved).toHaveLength(1);
    expect(accounts.saved[0].accessToken).toBe('access-2');
  });

  it('令牌已过期时直接刷新，不问 /me', async () => {
    const me = meOk();
    const { svc, refresh } = service({
      stored: session({ expiresAt: NOW - 1000 }),
    });

    await expect(svc.probeAccount('k')).resolves.toBe('ok');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(me).not.toHaveBeenCalled();
  });

  it('refresh 返回 invalid_grant 判定为失效', async () => {
    const { svc } = service({
      stored: session({ expiresAt: NOW - 1000 }),
      refreshToken: async () => {
        const error = new Error('invalid_grant');
        (error as unknown as { code: string }).code = 'invalid_grant';
        throw error;
      },
    });

    await expect(svc.probeAccount('k')).resolves.toBe('expired');
  });

  it('网络错误不算失效', async () => {
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError('network down');
    }) as unknown as typeof fetch;
    const { svc } = service();

    await expect(svc.probeAccount('k')).resolves.toBe('unreachable');
  });

  it('刷新时的网络错误也不算失效', async () => {
    const { svc } = service({
      stored: session({ expiresAt: NOW - 1000 }),
      refreshToken: async () => {
        throw new TypeError('network down');
      },
    });

    await expect(svc.probeAccount('k')).resolves.toBe('unreachable');
  });

  it('凭据已不在本机时直接判定失效', async () => {
    const { svc, refresh } = service({ stored: null });

    await expect(svc.probeAccount('k')).resolves.toBe('expired');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('落盘失败不影响「有效」的判定', async () => {
    meOk();
    const accounts = accountsWith(session({ expiresAt: NOW - 1000 }));
    accounts.save = async () => {
      throw new Error('keychain busy');
    };
    const svc = createAuthService({
      store: storeWith(session()),
      accounts,
      pendingStore: pendingStore(),
      linking: {
        openURL: async () => undefined,
        addEventListener: () => ({ remove: () => undefined }),
        getInitialURL: async () => null,
      },
      oauth: {
        exchangeCode: async () => {
          throw new Error('探测不该走换票');
        },
        // 刷新成功；落盘失败发生在保存之后
        refreshToken: async () => ({
          accessToken: 'access-2',
          tokenType: 'Bearer',
          expiresIn: 3600,
        }),
        revokeToken: async () => undefined,
      },
      now: () => NOW,
    });

    // 令牌本身是好的，只是这次没存进去，不该因此报失效
    await expect(svc.probeAccount('k')).resolves.toBe('ok');
  });

  it('探测超时上限比常规请求短', () => {
    // 这是列表里的补标注，等太久没意义；改大时要同步注释里的理由
    expect(PROBE_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });
});

/**
 * [INPUT]: 依赖 src/api/oauth 与 mock 掉的全局 fetch。
 * [OUTPUT]: 验证换票、刷新、撤销的成功与失败分支，以及错误码归一。
 * [POS]: 登录协议层回归；invalid_grant 与网络错误的区分直接决定是否清凭据。
 * [PROTOCOL]: 端点与字段见 docs/IMPLEMENTATION-NOTES.md 2.1 第 ⑥ 步。
 */

import {
  exchangeCode,
  parseTokenGrant,
  refreshToken,
  revokeToken,
  type TokenGrant,
} from '../src/api/oauth';
import { OAUTH_CLIENT_ID, OAUTH_REDIRECT_URI } from '../src/config';
import {
  AuthErrorCode,
  createAuthService,
  needsRefresh,
  refreshLeadFor,
} from '../src/auth/session';
import type { LinkingLike } from '../src/auth/session';
import type { PendingLoginStore } from '../src/lib/secure-store';
import type { AuthSession } from '../src/types';
import type { CredentialStore } from '../src/services';

const SERVER = 'http://115.159.57.250';

/** 实测响应形状（docs/IMPLEMENTATION-NOTES.md 2.1 第 ⑥ 步）。 */
const TOKEN_RESPONSE = {
  access_token: 'ACCESS_doNotUse_0123456789',
  refresh_token: 'REFRESH_doNotUse_0123456789',
  token_type: 'Bearer',
  expires_in: 3600,
  grant_id: '0f6b7a52-6c6c-4f1e-9f1e-2d3c4b5a6978',
  scope: 'device:connect files:read files:write session:control session:read',
};

type FetchMock = jest.Mock<Promise<unknown>, [string, RequestInit?]>;

const originalFetch = global.fetch;

function mockFetch(): FetchMock {
  const fn = jest.fn() as unknown as FetchMock;
  global.fetch = fn as unknown as typeof global.fetch;
  return fn;
}

/** 构造一个形似 Response 的对象；只需要 ok / status / text。 */
function reply(status: number, body: unknown): Promise<unknown> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
  });
}

function formOf(init: RequestInit | undefined): URLSearchParams {
  return new URLSearchParams(String(init?.body ?? ''));
}

afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

describe('exchangeCode', () => {
  it('换票成功：表单参数齐全，响应归一出 AuthSession 需要的字段', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(reply(200, TOKEN_RESPONSE));

    const grant = await exchangeCode({
      serverUrl: SERVER,
      code: 'CODE_abc',
      codeVerifier: 'VERIFIER_abc',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${SERVER}/oauth/token`);
    expect(init?.method).toBe('POST');
    expect(
      (init?.headers as Record<string, string>)['Content-Type'],
    ).toBe('application/x-www-form-urlencoded');

    const form = formOf(init);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('client_id')).toBe(OAUTH_CLIENT_ID);
    expect(form.get('redirect_uri')).toBe(OAUTH_REDIRECT_URI);
    expect(form.get('code')).toBe('CODE_abc');
    expect(form.get('code_verifier')).toBe('VERIFIER_abc');

    expect(grant.accessToken).toBe(TOKEN_RESPONSE.access_token);
    expect(grant.refreshToken).toBe(TOKEN_RESPONSE.refresh_token);
    expect(grant.expiresIn).toBe(3600);
    expect(grant.grantId).toBe(TOKEN_RESPONSE.grant_id);
    // scope 是空格分隔的串，拆成数组
    expect(grant.scopes).toEqual([
      'device:connect',
      'files:read',
      'files:write',
      'session:control',
      'session:read',
    ]);
  });

  it('服务端拒绝（invalid_grant）时抛 ApiError，code 原样透出', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(
      reply(400, { error: 'invalid_grant', error_description: 'code expired' }),
    );

    await expect(
      exchangeCode({ serverUrl: SERVER, code: 'c', codeVerifier: 'v' }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      code: 'invalid_grant',
      status: 400,
      message: 'code expired',
    });
  });

  it('也认控制面形状 {"error":{"code":...}}', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(
      reply(403, { error: { code: 'permission_denied', message: 'no scope' } }),
    );

    await expect(
      exchangeCode({ serverUrl: SERVER, code: 'c', codeVerifier: 'v' }),
    ).rejects.toMatchObject({ code: 'permission_denied', status: 403 });
  });

  it('网络错误归一成 network_error，保留原始 message', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));

    await expect(
      exchangeCode({ serverUrl: SERVER, code: 'c', codeVerifier: 'v' }),
    ).rejects.toMatchObject({
      code: 'network_error',
      status: 0,
      message: 'Network request failed',
    });
  });

  it('响应缺 refresh_token 时失败：没有它就无法续期', async () => {
    const fetchMock = mockFetch();
    const withoutRefresh: Record<string, unknown> = { ...TOKEN_RESPONSE };
    delete withoutRefresh.refresh_token;
    fetchMock.mockReturnValue(reply(200, withoutRefresh));

    await expect(
      exchangeCode({ serverUrl: SERVER, code: 'c', codeVerifier: 'v' }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('服务端地址带尾斜杠不会产生双斜杠', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(reply(200, TOKEN_RESPONSE));

    await exchangeCode({
      serverUrl: `${SERVER}/`,
      code: 'c',
      codeVerifier: 'v',
    });
    expect(fetchMock.mock.calls[0][0]).toBe(`${SERVER}/oauth/token`);
  });
});

describe('refreshToken', () => {
  it('刷新成功：只带 grant_type / client_id / refresh_token', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(
      reply(200, {
        access_token: 'NEW_ACCESS',
        refresh_token: 'NEW_REFRESH',
        expires_in: 3600,
        scope: 'session:read',
      }),
    );

    const grant = await refreshToken({
      serverUrl: SERVER,
      refreshToken: 'OLD_REFRESH',
    });

    const form = formOf(fetchMock.mock.calls[0][1]);
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('client_id')).toBe(OAUTH_CLIENT_ID);
    expect(form.get('refresh_token')).toBe('OLD_REFRESH');
    // 刷新不该带换票专用参数
    expect(form.has('code')).toBe(false);
    expect(form.has('code_verifier')).toBe(false);
    expect(form.has('redirect_uri')).toBe(false);

    expect(grant.accessToken).toBe('NEW_ACCESS');
    expect(grant.refreshToken).toBe('NEW_REFRESH');
  });

  it('刷新响应不带新 refresh_token 时不填该字段，由调用方沿用旧的', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(
      reply(200, { access_token: 'NEW_ACCESS', expires_in: 3600 }),
    );

    const grant = await refreshToken({
      serverUrl: SERVER,
      refreshToken: 'OLD',
    });
    expect(grant.refreshToken).toBeUndefined();
    expect(grant.grantId).toBeUndefined();
    expect(grant.scopes).toBeUndefined();
  });

  it('invalid_grant 透出为可识别的错误码（上层据此清凭据）', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(reply(400, { error: 'invalid_grant' }));

    await expect(
      refreshToken({ serverUrl: SERVER, refreshToken: 'gone' }),
    ).rejects.toMatchObject({ code: 'invalid_grant', status: 400 });
  });

  it('网络错误保留原始信息（上层据此保留凭据）', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockRejectedValue(new Error('socket hang up'));

    await expect(
      refreshToken({ serverUrl: SERVER, refreshToken: 'r' }),
    ).rejects.toMatchObject({ code: 'network_error', status: 0 });
  });

  it('5xx 不伪装成 invalid_grant', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(reply(503, { error: 'temporarily_unavailable' }));

    await expect(
      refreshToken({ serverUrl: SERVER, refreshToken: 'r' }),
    ).rejects.toMatchObject({ code: 'temporarily_unavailable', status: 503 });
  });
});

describe('revokeToken', () => {
  it('发到 /oauth/revoke，带 client_id / token / token_type_hint', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(reply(200, {}));

    await revokeToken({
      serverUrl: SERVER,
      token: 'REFRESH_x',
      tokenTypeHint: 'refresh_token',
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${SERVER}/oauth/revoke`);
    expect(init?.method).toBe('POST');
    const form = formOf(init);
    expect(form.get('client_id')).toBe(OAUTH_CLIENT_ID);
    expect(form.get('token')).toBe('REFRESH_x');
    expect(form.get('token_type_hint')).toBe('refresh_token');
  });

  it('空响应体也算成功（服务端撤销不返回内容）', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(reply(200, undefined));

    await expect(
      revokeToken({ serverUrl: SERVER, token: 't' }),
    ).resolves.toBeUndefined();
    // 不传 hint 时不写该字段
    expect(formOf(fetchMock.mock.calls[0][1]).has('token_type_hint')).toBe(false);
  });

  it('撤销失败抛错，由调用方决定是否忽略', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockReturnValue(reply(400, { error: 'invalid_request' }));

    await expect(
      revokeToken({ serverUrl: SERVER, token: 't' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
});

describe('parseTokenGrant', () => {  it('接受字符串形式的 expires_in', () => {
    const grant = parseTokenGrant({
      access_token: 'a',
      refresh_token: 'r',
      expires_in: '3600',
    });
    expect(grant.expiresIn).toBe(3600);
    expect(grant.tokenType).toBe('Bearer');
  });

  it('拒绝缺 access_token / 非法 expires_in 的响应', () => {
    expect(() => parseTokenGrant({ expires_in: 3600 })).toThrow(
      /access_token/,
    );
    expect(() =>
      parseTokenGrant({ access_token: 'a', expires_in: 0 }),
    ).toThrow(/expires_in/);
    expect(() =>
      parseTokenGrant({ access_token: 'a', expires_in: 'soon' }),
    ).toThrow(/expires_in/);
  });

  it('拒绝非对象响应', () => {
    expect(() => parseTokenGrant(null)).toThrow(/不是对象/);
    expect(() => parseTokenGrant('nope')).toThrow(/不是对象/);
  });
});

/* ---------------- 登录态：刷新时机、清凭据策略、撤销 ---------------- */

jest.mock('../src/api/me', () => ({
  fetchMe: jest.fn(),
}));

const { fetchMe } = jest.requireMock('../src/api/me') as {
  fetchMe: jest.Mock;
};

const NOW = 1_800_000_000_000;
const HOUR_MS = 3600 * 1000;

function baseSession(overrides: Partial<AuthSession> = {}): AuthSession {
  return {
    serverUrl: SERVER,
    userId: 'user-1',
    userName: 'fn ln',
    accessToken: 'OLD_ACCESS',
    refreshToken: 'OLD_REFRESH',
    expiresAt: NOW + 10 * 60 * 1000,
    grantId: 'grant-1',
    scopes: ['session:read'],
    ...overrides,
  };
}

function memoryStore(initial: AuthSession | null) {
  let value = initial;
  const calls = { save: 0, clear: 0, load: 0 };
  const store: CredentialStore = {
    async load() {
      calls.load += 1;
      return value;
    },
    async save(next) {
      calls.save += 1;
      value = next;
    },
    async clear() {
      calls.clear += 1;
      value = null;
    },
    async available() {
      return true;
    },
  };
  return { store, calls, get: () => value };
}

function memoryPending() {
  let record: Parameters<PendingLoginStore['save']>[0] | null = null;
  const store: PendingLoginStore = {
    async load() {
      return record;
    },
    async save(next) {
      record = next;
    },
    async clear() {
      record = null;
    },
  };
  return { store, get: () => record };
}

function fakeLinking() {
  const handlers: Array<(event: { url: string }) => void> = [];
  const opened: string[] = [];
  let initial: string | null = null;
  let openURLFailure: Error | null = null;
  const api: LinkingLike = {
    async openURL(url: string) {
      if (openURLFailure) throw openURLFailure;
      opened.push(url);
      return true;
    },
    addEventListener(_type: 'url', handler: (event: { url: string }) => void) {
      handlers.push(handler);
      return { remove: () => undefined };
    },
    async getInitialURL() {
      return initial;
    },
  };
  return {
    api,
    handlers,
    opened,
    /** 冷启动场景：系统带着 URL 把 App 拉起来 */
    setInitial(url: string | null) {
      initial = url;
    },
    /** 模拟打不开浏览器 */
    failOpenURL(error: Error) {
      openURLFailure = error;
    },
  };
}

function fakeOAuth(overrides: Partial<Record<string, jest.Mock>> = {}) {
  return {
    exchangeCode: jest.fn(),
    refreshToken: jest.fn(),
    revokeToken: jest.fn(async () => undefined),
    ...overrides,
  } as {
    exchangeCode: jest.Mock;
    refreshToken: jest.Mock;
    revokeToken: jest.Mock;
  };
}

/** 造一个已登录的 service；store 里已有 session。 */
function signedInService(
  session: AuthSession = baseSession(),
  oauth = fakeOAuth(),
) {
  const store = memoryStore(session);
  const pending = memoryPending();
  const linking = fakeLinking();
  let now = NOW;
  const service = createAuthService({
    store: store.store,
    pendingStore: pending.store,
    linking: linking.api,
    oauth,
    now: () => now,
  });
  return {
    service,
    store,
    pending,
    linking,
    oauth,
    /** 推进注入的时钟，用来模拟「token 到期前 5 分钟」这一刻 */
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('刷新时机（提前 5 分钟）', () => {
  it('1 小时寿命的 token 在剩余 5 分钟内才刷新', () => {
    expect(needsRefresh(NOW + 5 * 60 * 1000 - 1, NOW)).toBe(true);
    // 边界：正好剩 5 分钟算需要刷新
    expect(needsRefresh(NOW + 5 * 60 * 1000, NOW)).toBe(true);
    expect(needsRefresh(NOW + 5 * 60 * 1000 + 1, NOW)).toBe(false);
    expect(needsRefresh(NOW + HOUR_MS, NOW)).toBe(false);
  });

  it('已过期必然要刷新', () => {
    expect(needsRefresh(NOW - 1, NOW)).toBe(true);
    expect(needsRefresh(NOW, NOW)).toBe(true);
  });

  it('短寿命 token 按一半算提前量，避免每次取用都刷新', () => {
    // 4 分钟寿命：提前量 2 分钟，而不是 5 分钟
    expect(refreshLeadFor(4 * 60 * 1000)).toBe(2 * 60 * 1000);
    expect(needsRefresh(NOW + 3 * 60 * 1000, NOW, 4 * 60 * 1000)).toBe(false);
    expect(needsRefresh(NOW + 60 * 1000, NOW, 4 * 60 * 1000)).toBe(true);
  });

  it('提前量上限是 5 分钟', () => {
    expect(refreshLeadFor(HOUR_MS)).toBe(5 * 60 * 1000);
  });
});

describe('accessToken', () => {
  it('启动后台刷新不阻塞首屏，但业务取 token 仍等待刷新完成', async () => {
    const oauth = fakeOAuth();
    let finishRefresh!: (grant: TokenGrant) => void;
    oauth.refreshToken.mockReturnValue(new Promise(resolve => { finishRefresh = resolve; }));
    const { service } = signedInService(baseSession({ expiresAt: NOW - 1000 }), oauth);

    await expect(service.restore({ backgroundRefresh: true })).resolves.toMatchObject({
      accessToken: 'OLD_ACCESS',
    });
    let tokenReady = false;
    const token = service.accessToken().then(value => { tokenReady = true; return value; });
    await Promise.resolve();
    expect(tokenReady).toBe(false);
    finishRefresh({ accessToken: 'NEW_ACCESS', tokenType: 'Bearer', expiresIn: 3600 });
    await expect(token).resolves.toBe('NEW_ACCESS');
    expect(oauth.refreshToken).toHaveBeenCalledTimes(1);
  });

  it('启动后台刷新发现授权失效时仍清凭据并通知界面', async () => {
    const oauth = fakeOAuth();
    let rejectRefresh!: (error: Error) => void;
    oauth.refreshToken.mockReturnValue(new Promise((_, reject) => { rejectRefresh = reject; }));
    const { service, store } = signedInService(baseSession({ expiresAt: NOW - 1000 }), oauth);
    const changed = jest.fn();
    service.onChange(changed);
    await service.restore({ backgroundRefresh: true });
    const token = service.accessToken();
    rejectRefresh(Object.assign(new Error('invalid_grant'), { code: 'invalid_grant' }));
    await expect(token).rejects.toMatchObject({ code: AuthErrorCode.sessionExpired });
    expect(store.get()).toBeNull();
    expect(service.current()).toBeNull();
    expect(changed).toHaveBeenLastCalledWith(null);
  });

  it('未到期直接返回内存里的 token，不发请求', async () => {
    const { service, oauth } = signedInService();
    await service.restore();

    await expect(service.accessToken()).resolves.toBe('OLD_ACCESS');
    expect(oauth.refreshToken).not.toHaveBeenCalled();
  });

  it('临近到期自动刷新，expiresAt 按响应时刻 + expires_in 计算', async () => {
    const oauth = fakeOAuth();
    oauth.refreshToken.mockResolvedValue({
      accessToken: 'NEW_ACCESS',
      refreshToken: 'NEW_REFRESH',
      tokenType: 'Bearer',
      expiresIn: 3600,
      scopes: ['session:read'],
    });
    const { service, store } = signedInService(
      baseSession({ expiresAt: NOW + 60 * 1000 }),
      oauth,
    );
    await service.restore();

    await expect(service.accessToken()).resolves.toBe('NEW_ACCESS');
    expect(oauth.refreshToken).toHaveBeenCalledWith({
      serverUrl: SERVER,
      refreshToken: 'OLD_REFRESH',
    });

    const saved = store.get();
    expect(saved?.accessToken).toBe('NEW_ACCESS');
    expect(saved?.refreshToken).toBe('NEW_REFRESH');
    // NOW 是注入的时钟：请求发起与响应都在 NOW
    expect(saved?.expiresAt).toBe(NOW + HOUR_MS);
    expect(store.calls.save).toBe(1);
  });

  it('刷新响应不带新 refresh_token 时沿用旧的', async () => {
    const oauth = fakeOAuth();
    oauth.refreshToken.mockResolvedValue({
      accessToken: 'NEW_ACCESS',
      tokenType: 'Bearer',
      expiresIn: 3600,
    });
    const { service, store } = signedInService(
      baseSession({ expiresAt: NOW + 1000 }),
      oauth,
    );
    await service.restore();
    await service.accessToken();
    expect(store.get()?.refreshToken).toBe('OLD_REFRESH');
  });

  it('并发取 token 只发一次刷新请求', async () => {
    const oauth = fakeOAuth();
    oauth.refreshToken.mockResolvedValue({
      accessToken: 'NEW_ACCESS',
      refreshToken: 'NEW_REFRESH',
      tokenType: 'Bearer',
      expiresIn: 3600,
    });
    const { service } = signedInService(
      baseSession({ expiresAt: NOW + 1000 }),
      oauth,
    );
    await service.restore();

    const results = await Promise.all([
      service.accessToken(),
      service.accessToken(),
      service.accessToken(),
    ]);
    expect(results).toEqual(['NEW_ACCESS', 'NEW_ACCESS', 'NEW_ACCESS']);
    expect(oauth.refreshToken).toHaveBeenCalledTimes(1);
  });

  it('invalid_grant 时清凭据并要求重新登录', async () => {
    const oauth = fakeOAuth();
    oauth.refreshToken.mockRejectedValue(
      Object.assign(new Error('invalid_grant'), {
        name: 'ApiError',
        code: 'invalid_grant',
        status: 400,
      }),
    );
    const { service, store } = signedInService(
      baseSession({ expiresAt: NOW + 1000 }),
      oauth,
    );

    // 冷启动恢复：刷新被拒 → 视为未登录，凭据被清掉
    await expect(service.restore()).resolves.toBeNull();
    expect(store.calls.clear).toBe(1);
    expect(store.get()).toBeNull();
    expect(service.current()).toBeNull();

    // 之后的取用直接被挡在「未登录」，不会反复拿失效 token 去打服务端
    await expect(service.accessToken()).rejects.toMatchObject({
      name: 'AuthError',
      code: AuthErrorCode.unauthenticated,
    });
    expect(oauth.refreshToken).toHaveBeenCalledTimes(1);
  });

  it('运行中刷新被拒时直接抛 session_expired', async () => {
    const oauth = fakeOAuth();
    const { service, store, advance } = signedInService(baseSession(), oauth);
    await service.restore();

    // 走到「距到期不足 5 分钟」这一刻，再让服务端撤销授权族
    advance(6 * 60 * 1000);
    oauth.refreshToken.mockRejectedValue(
      Object.assign(new Error('invalid_grant'), { code: 'invalid_grant' }),
    );

    await expect(service.accessToken()).rejects.toMatchObject({
      name: 'AuthError',
      code: AuthErrorCode.sessionExpired,
    });
    expect(store.get()).toBeNull();
  });

  it('网络错误时保留凭据，下次还能重试', async () => {
    const oauth = fakeOAuth();
    oauth.refreshToken.mockRejectedValue(
      Object.assign(new Error('socket hang up'), {
        name: 'ApiError',
        code: 'network_error',
        status: 0,
      }),
    );
    const { service, store } = signedInService(
      baseSession({ expiresAt: NOW + 1000 }),
      oauth,
    );
    await service.restore();

    await expect(service.accessToken()).rejects.toMatchObject({
      code: 'network_error',
    });
    expect(store.calls.clear).toBe(0);
    expect(store.get()?.refreshToken).toBe('OLD_REFRESH');
    // 内存里的登录态也在：界面不该被踢回登录页
    expect(service.current()?.refreshToken).toBe('OLD_REFRESH');
  });

  it('未登录时抛 unauthenticated', async () => {
    const { service } = signedInService();
    const empty = createAuthService({
      store: memoryStore(null).store,
      pendingStore: memoryPending().store,
      linking: fakeLinking().api,
      oauth: fakeOAuth(),
      now: () => NOW,
    });
    await empty.restore();
    await expect(empty.accessToken()).rejects.toMatchObject({
      code: AuthErrorCode.unauthenticated,
    });
    expect(service.current()).toBeNull();
  });
});

describe('signOut', () => {
  it('撤销 refresh 与 access，并清掉本地凭据', async () => {
    const oauth = fakeOAuth();
    const { service, store } = signedInService(baseSession(), oauth);
    await service.restore();

    await service.signOut();

    expect(oauth.revokeToken).toHaveBeenCalledTimes(2);
    expect(oauth.revokeToken).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'OLD_REFRESH',
        tokenTypeHint: 'refresh_token',
      }),
    );
    expect(oauth.revokeToken).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'OLD_ACCESS',
        tokenTypeHint: 'access_token',
      }),
    );
    expect(store.calls.clear).toBe(1);
    expect(service.current()).toBeNull();
  });

  it('撤销失败也完成本地退出', async () => {
    const oauth = fakeOAuth();
    oauth.revokeToken.mockRejectedValue(
      Object.assign(new Error('down'), { code: 'network_error' }),
    );
    const { service, store } = signedInService(baseSession(), oauth);
    await service.restore();

    await expect(service.signOut()).resolves.toBeUndefined();
    expect(store.get()).toBeNull();
    expect(service.current()).toBeNull();
  });
});

describe('signIn 与回调', () => {
  /** 让出若干轮微任务与宏任务，等 signIn 走到 openURL。 */
  async function flush(): Promise<void> {
    await new Promise(resolve => setImmediate(resolve));
  }

  function freshService() {
    const store = memoryStore(null);
    const pending = memoryPending();
    const linking = fakeLinking();
    const oauth = fakeOAuth();
    oauth.exchangeCode.mockResolvedValue({
      accessToken: 'ACCESS_NEW',
      refreshToken: 'REFRESH_NEW',
      tokenType: 'Bearer',
      expiresIn: 3600,
      grantId: 'grant-new',
      scopes: ['device:connect', 'session:read'],
    });
    fetchMe.mockResolvedValue({ id: 'user-9', name: 'fn ln', email: 'a@b.c' });

    const opened = linking.opened;

    const service = createAuthService({
      store: store.store,
      pendingStore: pending.store,
      linking: linking.api,
      oauth,
      now: () => NOW,
    });
    return { service, store, pending, linking, oauth, opened };
  }

  /** 从授权地址里取 state，模拟服务端原样回显。 */
  function stateOf(url: string): string {
    return new URL(url).searchParams.get('state') ?? '';
  }

  it('完整链路：授权地址带 PKCE，回调换票后先落盘再广播', async () => {
    const { service, store, pending, oauth, opened } = freshService();
    const states: Array<AuthSession | null> = [];
    service.onChange(session => states.push(session));

    const login = service.signIn(SERVER);
    await flush();

    expect(opened).toHaveLength(1);
    const state = stateOf(opened[0]);
    expect(state).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(opened[0]).toContain('code_challenge_method=S256');
    expect(opened[0]).toContain('client_id=monkeyai-mobile');
    // 在途参数已落盘：进程在浏览器期间被杀也能续上
    expect(pending.get()?.state).toBe(state);
    expect(pending.get()?.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const handled = await service.handleCallback(
      `monkeyai-mobile://oauth/callback?code=CODE_1&state=${state}`,
    );
    expect(handled).toBe(true);

    const session = await login;
    expect(oauth.exchangeCode).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CODE_1', serverUrl: SERVER }),
    );
    expect(session.userId).toBe('user-9');
    expect(session.userEmail).toBe('a@b.c');
    expect(session.expiresAt).toBe(NOW + HOUR_MS);
    expect(session.grantId).toBe('grant-new');
    expect(session.scopes).toEqual(['device:connect', 'session:read']);
    expect(store.get()).toEqual(session);
    expect(pending.get()).toBeNull();
    expect(states).toEqual([session]);
  });

  it('state 不符时拒绝，且不让 signIn 悬着', async () => {
    const { service, oauth } = freshService();

    const login = service.signIn(SERVER);
    await flush();

    await expect(
      service.handleCallback(
        'monkeyai-mobile://oauth/callback?code=CODE_1&state=forged',
      ),
    ).resolves.toBe(true);
    expect(oauth.exchangeCode).not.toHaveBeenCalled();
    await expect(login).rejects.toMatchObject({
      code: AuthErrorCode.stateMismatch,
    });
  });

  it('非本客户端回调返回 false，在途登录继续有效', async () => {
    const { service, pending, opened } = freshService();

    const login = service.signIn(SERVER);
    await flush();

    await expect(
      service.handleCallback('https://evil.example.com/oauth/callback?code=x'),
    ).resolves.toBe(false);
    await expect(
      service.handleCallback('monkeyai://oauth/callback?code=x&state=s'),
    ).resolves.toBe(false);
    // 在途参数没被这条外来 URL 冲掉
    expect(pending.get()?.state).toBe(stateOf(opened[0]));

    await service.handleCallback(
      `monkeyai-mobile://oauth/callback?code=C&state=${stateOf(opened[0])}`,
    );
    await expect(login).resolves.toMatchObject({ accessToken: 'ACCESS_NEW' });
  });

  it('服务端回传 error 时以 denied 结束', async () => {
    const { service, opened } = freshService();

    const login = service.signIn(SERVER);
    await flush();

    await expect(
      service.handleCallback(
        `monkeyai-mobile://oauth/callback?error=access_denied&state=${stateOf(opened[0])}`,
      ),
    ).resolves.toBe(true);
    await expect(login).rejects.toMatchObject({ code: AuthErrorCode.denied });
  });

  it('换票失败时登录失败，且不留下半点凭据', async () => {
    const { service, store, oauth, opened } = freshService();
    oauth.exchangeCode.mockRejectedValue(
      Object.assign(new Error('invalid_grant'), {
        name: 'ApiError',
        code: 'invalid_grant',
        status: 400,
      }),
    );

    const login = service.signIn(SERVER);
    await flush();

    await service.handleCallback(
      `monkeyai-mobile://oauth/callback?code=BAD&state=${stateOf(opened[0])}`,
    );
    await expect(login).rejects.toMatchObject({ code: 'invalid_grant' });
    expect(store.get()).toBeNull();
    expect(service.current()).toBeNull();
  });

  it('落盘失败视为登录失败，界面不会显示假登录态', async () => {
    const { service, store, opened } = freshService();
    store.store.save = async () => {
      throw new Error('keystore unavailable');
    };

    const login = service.signIn(SERVER);
    await flush();

    await service.handleCallback(
      `monkeyai-mobile://oauth/callback?code=C&state=${stateOf(opened[0])}`,
    );
    await expect(login).rejects.toMatchObject({
      code: AuthErrorCode.secureStore,
    });
    expect(service.current()).toBeNull();
  });

  it('密钥库不可用时 signIn 直接失败，不打开浏览器', async () => {
    const store: CredentialStore = {
      async load() {
        return null;
      },
      async save() {
        throw new Error('should not be called');
      },
      async clear() {},
      async available() {
        return false;
      },
    };
    const opened: string[] = [];
    const service = createAuthService({
      store,
      pendingStore: memoryPending().store,
      linking: {
        ...fakeLinking().api,
        async openURL(url: string) {
          opened.push(url);
          return true;
        },
      },
      oauth: fakeOAuth(),
      now: () => NOW,
    });

    await expect(service.signIn(SERVER)).rejects.toMatchObject({
      code: AuthErrorCode.secureStore,
    });
    expect(opened).toHaveLength(0);
  });

  it('打不开浏览器时以 browser 失败，并清掉在途参数', async () => {
    const store = memoryStore(null);
    const pending = memoryPending();
    const service = createAuthService({
      store: store.store,
      pendingStore: pending.store,
      linking: {
        ...fakeLinking().api,
        async openURL() {
          throw new Error('no activity');
        },
      },
      oauth: fakeOAuth(),
      now: () => NOW,
    });

    await expect(service.signIn(SERVER)).rejects.toMatchObject({
      code: AuthErrorCode.browser,
    });
    expect(pending.get()).toBeNull();
  });

  it('冷启动由回调唤起：从磁盘恢复在途参数后由 getInitialURL 完成登录', async () => {
    const { service, store, pending, oauth, linking } = freshService();
    // 模拟：上次 signIn 已落盘，随后进程被杀，系统带着回调把 App 拉起
    await pending.store.save({
      state: 'PERSISTED_STATE',
      verifier: 'PERSISTED_VERIFIER',
      serverUrl: SERVER,
      startedAt: NOW - 1000,
    });
    linking.setInitial(
      'monkeyai-mobile://oauth/callback?code=C2&state=PERSISTED_STATE',
    );

    const states: Array<AuthSession | null> = [];
    service.onChange(session => states.push(session));

    const restored = await service.restore();

    expect(oauth.exchangeCode).toHaveBeenCalledWith(
      expect.objectContaining({ codeVerifier: 'PERSISTED_VERIFIER' }),
    );
    expect(restored?.accessToken).toBe('ACCESS_NEW');
    expect(store.get()?.accessToken).toBe('ACCESS_NEW');
    expect(states.at(-1)?.accessToken).toBe('ACCESS_NEW');
  });

  it('restore 时已有登录态则不重复换票', async () => {
    const oauth = fakeOAuth();
    const { service } = signedInService(baseSession(), oauth);
    await expect(service.restore()).resolves.toMatchObject({
      accessToken: 'OLD_ACCESS',
    });
    expect(oauth.exchangeCode).not.toHaveBeenCalled();
    expect(oauth.refreshToken).not.toHaveBeenCalled();
  });

  it('restore 时 token 已临近到期会先刷新一次', async () => {
    const oauth = fakeOAuth();
    oauth.refreshToken.mockResolvedValue({
      accessToken: 'NEW_ACCESS',
      refreshToken: 'NEW_REFRESH',
      tokenType: 'Bearer',
      expiresIn: 3600,
    });
    const { service } = signedInService(
      baseSession({ expiresAt: NOW + 60 * 1000 }),
      oauth,
    );
    await expect(service.restore()).resolves.toMatchObject({
      accessToken: 'NEW_ACCESS',
    });
    expect(oauth.refreshToken).toHaveBeenCalledTimes(1);
  });

  it('restore 刷新遇网络错误时保留登录态（不返回 null）', async () => {
    const oauth = fakeOAuth();
    oauth.refreshToken.mockRejectedValue(
      Object.assign(new Error('offline'), { code: 'network_error' }),
    );
    const { service, store } = signedInService(
      baseSession({ expiresAt: NOW + 60 * 1000 }),
      oauth,
    );
    await expect(service.restore()).resolves.toMatchObject({
      refreshToken: 'OLD_REFRESH',
    });
    expect(store.calls.clear).toBe(0);
  });

  it('restore 刷新遇 invalid_grant 时返回 null 并清凭据', async () => {
    const oauth = fakeOAuth();
    oauth.refreshToken.mockRejectedValue(
      Object.assign(new Error('invalid_grant'), { code: 'invalid_grant' }),
    );
    const { service, store } = signedInService(
      baseSession({ expiresAt: NOW + 60 * 1000 }),
      oauth,
    );
    await expect(service.restore()).resolves.toBeNull();
    expect(store.get()).toBeNull();
  });
});

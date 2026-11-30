/**
 * [INPUT]: 依赖 src/lib/secure-store 的账号索引读写与注入的假 AsyncStorage / keychain。
 * [OUTPUT]: 锁定索引读取/解析失败时的日志事件、原因字段与降级行为。
 * [POS]: 账号列表诊断回归；索引静默变空会让用户看起来「账号凭空消失」。
 * [PROTOCOL]: 事件契约见 docs/APP-LOGGING.md 4.9 节。
 */

import {
  createAccountStore,
  ACCOUNTS_KEY,
  CURRENT_ACCOUNT_KEY,
  CREDENTIAL_SERVICE_PREFIX,
  accountKeyOf,
  serviceOf,
} from '../src/lib/secure-store';
import type { KeychainLike, KeyValueStore } from '../src/lib/secure-store';
import type { AuthSession } from '../src/types';

const mockLogEvent = jest.fn();

jest.mock('../src/log', () => ({
  logEvent: (...args: unknown[]) => mockLogEvent(...args),
}));

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const SESSION: AuthSession = {
  serverUrl: 'https://work.example.com',
  userId: 'user-1',
  userName: 'fn ln',
  accessToken: 'ACCESS_doNotUse',
  refreshToken: 'REFRESH_doNotUse',
  expiresAt: 1792941261487,
  grantId: 'grant-1',
  scopes: [],
};

interface FakeKeychain extends KeychainLike {
  entries: Map<string, string>;
  /** getAllGenericPasswordServices 的调用次数 */
  readonly scans: number;
}

/** 内存版 keychain；记录枚举次数，用来断言「只扫一次」。 */
function fakeKeychain(): FakeKeychain {
  const entries = new Map<string, string>();
  let scans = 0;
  return {
    entries,
    get scans() {
      return scans;
    },
    async setGenericPassword(_username, password, options) {
      const service = options?.service ?? 'default';
      entries.set(service, password);
      return { service, storage: 'KeystoreAESGCM_NoAuth' };
    },
    async getGenericPassword(options) {
      const service = options?.service ?? 'default';
      const password = entries.get(service);
      return password === undefined
        ? false
        : ({ username: 'session', password, service } as never);
    },
    async resetGenericPassword(options) {
      entries.delete(options?.service ?? 'default');
      return true;
    },
    async hasGenericPassword(options) {
      return entries.has(options?.service ?? 'default');
    },
    async getAllGenericPasswordServices() {
      scans += 1;
      return [...entries.keys()];
    },
  };
}

/** 内存版 AsyncStorage；可选让读盘整体抛错，模拟库未就绪 / 损坏。 */
function fakeStorage(
  initial: Record<string, string> = {},
  options: { readError?: Error } = {},
): KeyValueStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    async getItem(key) {
      if (options.readError) throw options.readError;
      return data.get(key) ?? null;
    },
    async setItem(key, value) {
      data.set(key, value);
    },
    async removeItem(key) {
      data.delete(key);
    },
  };
}

function makeStore(storage: KeyValueStore) {
  return createAccountStore({
    platformOS: 'android',
    keychain: fakeKeychain(),
    storage,
  });
}

beforeEach(() => {
  mockLogEvent.mockClear();
});

describe('账号索引读取失败', () => {
  it('记 read.fail 并降级成空列表', async () => {
    const storage = fakeStorage({}, { readError: new Error('database is locked') });
    const store = makeStore(storage);

    await expect(store.listAccounts()).resolves.toEqual([]);

    expect(mockLogEvent).toHaveBeenCalledWith(
      'accounts.index.read.fail',
      'warn',
      expect.objectContaining({ scope: 'secure-store' }),
    );
  });

  it('clear 在读失败后写回空表时补一条 write.degraded', async () => {
    const storage = fakeStorage({}, { readError: new Error('database is locked') });
    const store = makeStore(storage);

    await store.clear('https://work.example.com#user-1');

    expect(mockLogEvent).toHaveBeenCalledWith(
      'accounts.index.write.degraded',
      'warn',
      expect.objectContaining({ op: 'clear', reason: 'read_failed' }),
    );
    // 读失败被当成空表写回，这正是索引被抹掉的路径
    expect(storage.data.get(ACCOUNTS_KEY)).toBe('[]');
  });

  it('rememberSession 在读失败后仍写入新账号，并记 write.degraded', async () => {
    const storage = fakeStorage({}, { readError: new Error('database is locked') });
    const store = makeStore(storage);

    await store.rememberSession(SESSION);

    expect(mockLogEvent).toHaveBeenCalledWith(
      'accounts.index.write.degraded',
      'warn',
      expect.objectContaining({ op: 'remember', reason: 'read_failed' }),
    );
    const written = JSON.parse(storage.data.get(ACCOUNTS_KEY) as string);
    expect(written).toHaveLength(1);
    expect(written[0].userId).toBe('user-1');
  });
});

describe('账号索引解析失败', () => {
  it('JSON 坏掉时记 invalid_json，带出长度与原始错误', async () => {
    const storage = fakeStorage({ [ACCOUNTS_KEY]: '[{"accountKey":' });
    const store = makeStore(storage);

    await expect(store.listAccounts()).resolves.toEqual([]);

    const [, level, fields] = mockLogEvent.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(mockLogEvent.mock.calls[0][0]).toBe('accounts.index.parse.fail');
    expect(level).toBe('warn');
    expect(fields.reason).toBe('invalid_json');
    expect(fields.bytes).toBe('[{"accountKey":'.length);
    expect(fields.scope).toBe('secure-store');
    // 具体是哪个字符错位，只能靠 JSON.parse 的错误消息
    expect(fields.error).toBeInstanceOf(SyntaxError);
  });

  it('内容不是数组时记 not_array', async () => {
    const storage = fakeStorage({ [ACCOUNTS_KEY]: '{"accountKey":"a"}' });
    const store = makeStore(storage);

    await expect(store.listAccounts()).resolves.toEqual([]);

    expect(mockLogEvent).toHaveBeenCalledWith(
      'accounts.index.parse.fail',
      'warn',
      expect.objectContaining({ reason: 'not_array' }),
    );
  });

  it('单条记录字段缺失时记下被丢弃的字段名', async () => {
    const good = {
      accountKey: 'https://a#1',
      serverUrl: 'https://a',
      userId: '1',
      userName: 'n',
      lastUsedAt: 1,
    };
    const bad = { ...good, accountKey: 'https://a#2', userId: '2' } as Record<string, unknown>;
    delete bad.lastUsedAt;
    const storage = fakeStorage({
      [ACCOUNTS_KEY]: JSON.stringify([good, bad]),
    });
    const store = makeStore(storage);

    const accounts = await store.listAccounts();

    expect(accounts.map(item => item.userId)).toEqual(['1']);
    expect(mockLogEvent).toHaveBeenCalledWith(
      'accounts.index.parse.fail',
      'warn',
      expect.objectContaining({
        reason: 'invalid_entry',
        dropped: 1,
        drop_reason: 'invalid_field',
        drop_field: 'lastUsedAt',
      }),
    );
  });

  it('索引里没有内容时不打日志', async () => {
    const storage = fakeStorage();
    const store = makeStore(storage);

    await expect(store.listAccounts()).resolves.toEqual([]);

    expect(mockLogEvent).not.toHaveBeenCalled();
  });
});

describe('正常索引', () => {
  it('按最近使用排序，且不产生告警', async () => {
    const storage = fakeStorage({
      [ACCOUNTS_KEY]: JSON.stringify([
        {
          accountKey: 'https://a#1',
          serverUrl: 'https://a',
          userId: '1',
          userName: 'old',
          lastUsedAt: 1,
        },
        {
          accountKey: 'https://a#2',
          serverUrl: 'https://a',
          userId: '2',
          userName: 'new',
          lastUsedAt: 2,
        },
      ]),
      [CURRENT_ACCOUNT_KEY]: 'https://a#2',
    });
    const store = makeStore(storage);

    const accounts = await store.listAccounts();

    expect(accounts.map(item => item.userId)).toEqual(['2', '1']);
    expect(mockLogEvent).not.toHaveBeenCalled();
  });
});

describe('索引为空时自动重建', () => {
  const ACCOUNT_KEY = accountKeyOf(SESSION.serverUrl, SESSION.userId);

  /** 密钥库里有凭据、索引为空：模拟索引被写坏或被清掉后的现场。 */
  async function seeded(
    storage: ReturnType<typeof fakeStorage> = fakeStorage(),
  ) {
    const keychain = fakeKeychain();
    await keychain.setGenericPassword(ACCOUNT_KEY, JSON.stringify(SESSION), {
      service: serviceOf(ACCOUNT_KEY),
    });
    const store = createAccountStore({ platformOS: 'android', keychain, storage });
    return { keychain, storage, store };
  }

  it('从密钥库恢复账号、写回索引并补上当前指针', async () => {
    const { keychain, storage, store } = await seeded();

    const accounts = await store.listAccounts();

    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      accountKey: ACCOUNT_KEY,
      userName: SESSION.userName,
    });
    expect(storage.data.get(CURRENT_ACCOUNT_KEY)).toBe(ACCOUNT_KEY);
    expect(JSON.parse(storage.data.get(ACCOUNTS_KEY) as string)).toHaveLength(1);
    expect(keychain.scans).toBe(1);
    expect(mockLogEvent).toHaveBeenCalledWith(
      'accounts.index.rebuild.result',
      'info',
      expect.objectContaining({ ok: true, found: 1 }),
    );
  });

  it('重建后 load 能直接恢复登录态', async () => {
    const { store } = await seeded();

    await expect(store.load()).resolves.toMatchObject({
      userId: SESSION.userId,
      serverUrl: SESSION.serverUrl,
    });
  });

  it('索引正常时不扫密钥库', async () => {
    const storage = fakeStorage({
      [ACCOUNTS_KEY]: JSON.stringify([
        {
          accountKey: ACCOUNT_KEY,
          serverUrl: SESSION.serverUrl,
          userId: SESSION.userId,
          userName: SESSION.userName,
          lastUsedAt: 1,
        },
      ]),
    });
    const keychain = fakeKeychain();
    const store = createAccountStore({ platformOS: 'android', keychain, storage });

    await store.listAccounts();

    expect(keychain.scans).toBe(0);
  });

  it('索引读失败时也会尝试重建（凭据还在就不算丢号）', async () => {
    const storage = fakeStorage({}, { readError: new Error('database is locked') });
    const { store } = await seeded(storage);

    const accounts = await store.listAccounts();

    expect(accounts).toHaveLength(1);
    expect(accounts[0].userId).toBe(SESSION.userId);
  });

  it('同一次进程内只扫一次密钥库', async () => {
    const { keychain, store } = await seeded();

    await store.listAccounts();
    await store.listAccounts();

    expect(keychain.scans).toBe(1);
  });

  it('并发读取共用同一次扫描，不会有一方被挡成空列表', async () => {
    const { keychain, store } = await seeded();

    const [first, second] = await Promise.all([
      store.listAccounts(),
      store.listAccounts(),
    ]);

    expect(keychain.scans).toBe(1);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
  });

  it('service 与 accountKey 对不上的残留不写进索引', async () => {
    const keychain = fakeKeychain();
    await keychain.setGenericPassword('x', JSON.stringify(SESSION), {
      service: `${CREDENTIAL_SERVICE_PREFIX}.deadbeef`,
    });
    const storage = fakeStorage();
    const store = createAccountStore({ platformOS: 'android', keychain, storage });

    await expect(store.listAccounts()).resolves.toEqual([]);
    expect(storage.data.has(ACCOUNTS_KEY)).toBe(false);
  });
});

describe('只清凭据、保留索引', () => {
  const ACCOUNT_KEY = accountKeyOf(SESSION.serverUrl, SESSION.userId);

  it('clearCredential 删掉密钥库条目，但账号仍留在列表里', async () => {
    const keychain = fakeKeychain();
    await keychain.setGenericPassword(ACCOUNT_KEY, JSON.stringify(SESSION), {
      service: serviceOf(ACCOUNT_KEY),
    });
    const storage = fakeStorage({
      [ACCOUNTS_KEY]: JSON.stringify([
        {
          accountKey: ACCOUNT_KEY,
          serverUrl: SESSION.serverUrl,
          userId: SESSION.userId,
          userName: SESSION.userName,
          lastUsedAt: 1,
        },
      ]),
      [CURRENT_ACCOUNT_KEY]: ACCOUNT_KEY,
    });
    const store = createAccountStore({ platformOS: 'android', keychain, storage });

    await store.clearCredential(ACCOUNT_KEY);

    expect(keychain.entries.has(serviceOf(ACCOUNT_KEY))).toBe(false);
    // 索引与指针保持原样：登录页能列出「已退出」的账号
    expect(JSON.parse(storage.data.get(ACCOUNTS_KEY) as string)).toHaveLength(1);
    expect(storage.data.get(CURRENT_ACCOUNT_KEY)).toBe(ACCOUNT_KEY);

    await expect(store.load()).resolves.toBeNull();
    const accounts = await store.listAccounts();
    expect(accounts).toHaveLength(1);
    expect(accounts[0].accountKey).toBe(ACCOUNT_KEY);
  });
});


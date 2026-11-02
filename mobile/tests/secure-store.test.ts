/**
 * [INPUT]: 依赖 src/lib/secure-store 与注入的假 keychain / AsyncStorage。
 * [OUTPUT]: 验证凭据往返、脏数据清理、鸿蒙明确失败，以及 serverUrl 与在途登录的存取。
 * [POS]: 凭据存储回归；这里的降级会直接把 token 落成明文，必须锁死。
 * [PROTOCOL]: 取舍依据 docs/IMPLEMENTATION-PLAN.md 第 3 节与笔记 7.1。
 */

import {
  createCredentialStore,
  createPendingLoginStore,
  CREDENTIAL_SERVICE,
  accountKeyOf,
  serviceOf,
  isUnsupportedPlatform,
  loadServerUrl,
  PENDING_LOGIN_SERVICE,
  PENDING_LOGIN_TTL_MS,
  parsePendingLogin,
  parseSession,
  saveServerUrl,
  SecureStoreUnavailableError,
  SERVER_URL_KEY,
} from '../src/lib/secure-store';
import type { KeychainLike, KeyValueStore } from '../src/lib/secure-store';
import type { AuthSession } from '../src/types';

// RN 环境下原生模块在 jest 里是 null，用官方内存 mock 顶替
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const SERVER = 'http://115.159.57.250';

const SESSION: AuthSession = {
  serverUrl: SERVER,
  userId: '877e85d6-0000-4000-8000-000000000001',
  userName: 'fn ln',
  userEmail: 'quanxuan.wu@chaitin.com',
  accessToken: 'ACCESS_doNotUse',
  refreshToken: 'REFRESH_doNotUse',
  expiresAt: 1792941261487,
  grantId: '0f6b7a52-6c6c-4f1e-9f1e-2d3c4b5a6978',
  scopes: ['device:connect', 'session:read'],
};

/** 内存版 keychain：按 service 存一条 generic password。 */
function fakeKeychain(): KeychainLike & {
  entries: Map<string, string>;
  calls: string[];
} {
  const entries = new Map<string, string>();
  const calls: string[] = [];
  return {
    entries,
    calls,
    async setGenericPassword(username, password, options) {
      calls.push('set');
      const service = options?.service ?? 'default';
      entries.set(service, password);
      return { service, storage: 'KeystoreAESGCM_NoAuth' };
    },
    async getGenericPassword(options) {
      calls.push('get');
      const service = options?.service ?? 'default';
      const password = entries.get(service);
      if (password === undefined) return false;
      return { username: 'session', password, service, storage: 'x' } as never;
    },
    async resetGenericPassword(options) {
      calls.push('reset');
      entries.delete(options?.service ?? 'default');
      return true;
    },
    async hasGenericPassword(options) {
      calls.push('has');
      return entries.has(options?.service ?? 'default');
    },
  };
}

/** 内存版 AsyncStorage。 */
function fakeStorage(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(key) {
      return data.has(key) ? (data.get(key) as string) : null;
    },
    async setItem(key, value) {
      data.set(key, value);
    },
    async removeItem(key) {
      data.delete(key);
    },
  };
}

function makeStore(platformOS = 'android') {
  const keychain = fakeKeychain();
  const storage = fakeStorage();
  const store = createCredentialStore({ platformOS, keychain, storage });
  return { store, keychain, storage };
}

describe('isUnsupportedPlatform', () => {
  /*
    鸿蒙不再算「没有密钥库」：AssetStoreKit 的 TurboModule 顶上来了
    （harmony/.../keychain/MonkeyKeychainTurboModule.ets）。
    真正不可用时是 platformKeychain() 返回 null，各方法判空后报
    SecureStoreUnavailableError，不再靠平台名一刀切。
  */
  it('三端都判为支持（具体有没有实现由 platformKeychain 决定）', () => {
    for (const os of ['ohos', 'harmony', 'harmonyos', 'android', 'ios']) {
      expect(isUnsupportedPlatform(os)).toBe(false);
    }
  });
});

describe('鸿蒙没有密钥库实现时', () => {
  it('available 为 false，save 抛 SecureStoreUnavailableError', async () => {
    // keychain: null 模拟「平台报 harmony 但原生模块没注册上」
    const store = createCredentialStore({
      platformOS: 'harmony',
      keychain: null,
      storage: fakeStorage(),
    });
    expect(await store.available()).toBe(false);
    await expect(store.save(SESSION)).rejects.toBeInstanceOf(
      SecureStoreUnavailableError,
    );
  });

  it('读不到凭据时返回 null，不抛错', async () => {
    const store = createCredentialStore({
      platformOS: 'harmony',
      keychain: null,
      storage: fakeStorage(),
    });
    await expect(store.load()).resolves.toBeNull();
  });
});

describe('凭据往返', () => {
  it('save 后 load 得到等价对象，且写进密钥库而非明文存储', async () => {
    const { store, keychain, storage } = makeStore();

    await store.save(SESSION);
    // 多账号：service 由 accountKey 派生，不再是固定名
    const expectedService = serviceOf(accountKeyOf(SESSION.serverUrl, SESSION.userId));
    expect(keychain.entries.get(expectedService)).toContain('ACCESS_doNotUse');

    const loaded = await store.load();
    expect(loaded).toEqual(SESSION);

    // serverUrl 另存一份非机密副本，供登录页预填
    expect(storage.data.get(SERVER_URL_KEY)).toBe(SERVER);
  });

  it('没有凭据时 load 返回 null', async () => {
    const { store } = makeStore();
    await expect(store.load()).resolves.toBeNull();
  });

  it('clear 删除密钥库条目但保留 serverUrl', async () => {
    const { store, keychain, storage } = makeStore();
    await store.save(SESSION);
    await store.clear();

    expect(keychain.entries.has(CREDENTIAL_SERVICE)).toBe(false);
    await expect(store.load()).resolves.toBeNull();
    expect(storage.data.get(SERVER_URL_KEY)).toBe(SERVER);
  });

  it('密钥库里的 JSON 损坏时返回 null 并清掉脏数据', async () => {
    const { store, keychain } = makeStore();
    const key = serviceOf(accountKeyOf(SESSION.serverUrl, SESSION.userId));
    // 先正常保存一次，让索引记下这个账号，再把内容改坏
    await store.save(SESSION);
    keychain.entries.set(key, '{not json');

    await expect(store.load()).resolves.toBeNull();
    expect(keychain.entries.has(key)).toBe(false);
  });

  it('缺字段的凭据视为无效，不返回半条会话', async () => {
    const { store, keychain } = makeStore();
    keychain.entries.set(
      CREDENTIAL_SERVICE,
      JSON.stringify({ ...SESSION, accessToken: undefined }),
    );
    await expect(store.load()).resolves.toBeNull();
  });

  it('密钥库读操作抛错时当作未登录，不让 App 崩在启动', async () => {
    const keychain = fakeKeychain();
    keychain.getGenericPassword = async () => {
      throw new Error('keystore locked');
    };
    const store = createCredentialStore({
      platformOS: 'android',
      keychain,
      storage: fakeStorage(),
    });
    await expect(store.load()).resolves.toBeNull();
  });
});

describe('鸿蒙：走 AssetStoreKit，同样不落明文', () => {
  /*
    鸿蒙曾经归在「没有密钥库」里（当时确实没有实现）。现在
    harmony/.../keychain/MonkeyKeychainTurboModule.ets 用 ASSET 顶上来了，
    所以这一组验证的是「有实现时行为与 Android 一致」，
    以及「实现缺失时不降级成明文」。
  */
  it('有实现时 save / load 正常往返，凭据仍在密钥库里', async () => {
    const { store, keychain, storage } = makeStore('harmony');

    await store.save(SESSION);
    expect(keychain.entries.size).toBe(1);
    // 明文存储里只有索引与 serverUrl，没有 token
    const plain = [...storage.data.values()].join('');
    expect(plain).not.toContain('access-token-1');
    await expect(store.load()).resolves.toMatchObject({ userId: SESSION.userId });
  });

  it('实现缺失时 available() 为 false、save() 抛错且一个字节都不写', async () => {
    const storage = fakeStorage();
    const store = createCredentialStore({
      platformOS: 'harmony',
      keychain: null,
      storage,
    });

    await expect(store.available()).resolves.toBe(false);
    await expect(store.save(SESSION)).rejects.toBeInstanceOf(
      SecureStoreUnavailableError,
    );
    // 连 serverUrl 也不写：这条路径根本不该被走到
    expect(storage.data.size).toBe(0);
  });

  it('实现缺失时 load() 返回 null 而不抛错', async () => {
    const store = createCredentialStore({
      platformOS: 'harmony',
      keychain: null,
      storage: fakeStorage(),
    });
    await expect(store.load()).resolves.toBeNull();
  });

  it('clear() 不抛错（退出登录在鸿蒙上也要能走完）', async () => {
    const { store } = makeStore('harmony');
    await expect(store.clear()).resolves.toBeUndefined();
  });
});

describe('available', () => {
  it('keychain 可用时为 true', async () => {
    const { store } = makeStore();
    await expect(store.available()).resolves.toBe(true);
  });

  it('原生模块未链接（hasGenericPassword 抛错）时为 false', async () => {
    const keychain = fakeKeychain();
    keychain.hasGenericPassword = async () => {
      throw new Error('TurboModule not found');
    };
    const store = createCredentialStore({
      platformOS: 'android',
      keychain,
      storage: fakeStorage(),
    });
    await expect(store.available()).resolves.toBe(false);
  });

  it('save 写失败时抛 SecureStoreUnavailableError，不静默成功', async () => {
    const keychain = fakeKeychain();
    keychain.setGenericPassword = async () => {
      throw new Error('USER_CANCELED');
    };
    const store = createCredentialStore({
      platformOS: 'android',
      keychain,
      storage: fakeStorage(),
    });
    await expect(store.save(SESSION)).rejects.toBeInstanceOf(
      SecureStoreUnavailableError,
    );
  });

  it('setGenericPassword 返回 false 也算失败', async () => {
    const keychain = fakeKeychain();
    keychain.setGenericPassword = async () => false;
    const store = createCredentialStore({
      platformOS: 'ios',
      keychain,
      storage: fakeStorage(),
    });
    await expect(store.save(SESSION)).rejects.toBeInstanceOf(
      SecureStoreUnavailableError,
    );
  });
});

describe('parseSession', () => {
  it('接受完整对象，缺失的可选字段不补 undefined', () => {
    const parsed = parseSession(JSON.stringify(SESSION));
    expect(parsed).toEqual(SESSION);
    expect('userEmail' in (parsed ?? {})).toBe(true);
  });

  it('scopes 里的非字符串被过滤掉', () => {
    const parsed = parseSession(
      JSON.stringify({ ...SESSION, scopes: ['session:read', 42, null] }),
    );
    expect(parsed?.scopes).toEqual(['session:read']);
  });

  it('expiresAt 非数字时拒绝', () => {
    expect(
      parseSession(JSON.stringify({ ...SESSION, expiresAt: '1792941261487' })),
    ).toBeNull();
    expect(
      parseSession(JSON.stringify({ ...SESSION, expiresAt: Infinity })),
    ).toBeNull();
  });

  it('非对象 / 空串 / 数组都拒绝', () => {
    expect(parseSession('')).toBeNull();
    expect(parseSession('[]')).toBeNull();
    expect(parseSession('"x"')).toBeNull();
  });
});

describe('serverUrl（非机密，走 AsyncStorage）', () => {
  it('保存与读取服务地址', async () => {
    await saveServerUrl(SERVER);
    await expect(loadServerUrl()).resolves.toBe(SERVER);
  });
});

describe('在途登录参数（进密钥库，不落明文）', () => {
  const NOW = 1_800_000_000_000;
  const RECORD = {
    state: 'STATE_x',
    verifier: 'VERIFIER_x',
    serverUrl: SERVER,
    startedAt: NOW,
  };

  it('save 后 load 得到等价对象，且写进密钥库的独立 service', async () => {
    const keychain = fakeKeychain();
    const storage = fakeStorage();
    const pending = createPendingLoginStore({
      platformOS: 'android',
      keychain,
      storage,
      now: () => NOW,
    });

    await pending.save(RECORD);

    expect(keychain.entries.get(PENDING_LOGIN_SERVICE)).toContain('VERIFIER_x');
    // 关键：verifier 不进 AsyncStorage
    expect(storage.data.size).toBe(0);
    await expect(pending.load()).resolves.toEqual(RECORD);
  });

  it('与 token 用不同 service，互不覆盖', async () => {
    const keychain = fakeKeychain();
    const make = () => createCredentialStore({ platformOS: 'android', keychain });
    const pending = createPendingLoginStore({
      platformOS: 'android',
      keychain,
      now: () => NOW,
    });

    await make().save(SESSION);
    await pending.save(RECORD);

    const key = serviceOf(accountKeyOf(SESSION.serverUrl, SESSION.userId));
    expect(keychain.entries.get(key)).toContain('ACCESS_doNotUse');
    expect(keychain.entries.get(PENDING_LOGIN_SERVICE)).toContain('VERIFIER_x');
    // token 与在途参数用不同 service，互不覆盖
    expect(key).not.toBe(PENDING_LOGIN_SERVICE);
    await expect(make().load()).resolves.toEqual(SESSION);
  });

  it('超过 TTL 的在途参数视为不存在并被清掉', async () => {
    const keychain = fakeKeychain();
    const pending = createPendingLoginStore({
      platformOS: 'android',
      keychain,
      now: () => NOW + PENDING_LOGIN_TTL_MS + 1,
    });
    keychain.entries.set(PENDING_LOGIN_SERVICE, JSON.stringify(RECORD));

    await expect(pending.load()).resolves.toBeNull();
    expect(keychain.entries.has(PENDING_LOGIN_SERVICE)).toBe(false);
  });

  it('内容损坏时返回 null 并清掉脏数据', async () => {
    const keychain = fakeKeychain();
    const pending = createPendingLoginStore({
      platformOS: 'android',
      keychain,
      now: () => NOW,
    });
    keychain.entries.set(PENDING_LOGIN_SERVICE, '{broken');

    await expect(pending.load()).resolves.toBeNull();
    expect(keychain.entries.has(PENDING_LOGIN_SERVICE)).toBe(false);
  });

  it('clear 之后再 load 为 null', async () => {
    const pending = createPendingLoginStore({
      platformOS: 'android',
      keychain: fakeKeychain(),
      now: () => NOW,
    });
    await pending.save(RECORD);
    await pending.clear();
    await expect(pending.load()).resolves.toBeNull();
  });

  it('鸿蒙有实现时在途参数也进密钥库，能读回来', async () => {
    const keychain = fakeKeychain();
    const pending = createPendingLoginStore({
      platformOS: 'harmony',
      keychain,
      now: () => NOW,
    });

    await pending.save(RECORD);
    expect(keychain.entries.size).toBe(1);
    await expect(pending.load()).resolves.toMatchObject({ state: RECORD.state });
  });

  it('鸿蒙实现缺失时 save 抛错、load 返回 null', async () => {
    const pending = createPendingLoginStore({
      platformOS: 'harmony',
      keychain: null,
      now: () => NOW,
    });

    await expect(pending.save(RECORD)).rejects.toBeInstanceOf(
      SecureStoreUnavailableError,
    );
    await expect(pending.load()).resolves.toBeNull();
  });
});

describe('parsePendingLogin', () => {
  const NOW = 1_800_000_000_000;
  const RECORD = {
    state: 'STATE_x',
    verifier: 'VERIFIER_x',
    serverUrl: SERVER,
    startedAt: NOW,
  };

  it('接受完整记录', () => {
    expect(parsePendingLogin(JSON.stringify(RECORD))).toEqual(RECORD);
  });

  it('缺字段 / 非对象 / 坏 JSON 都返回 null', () => {
    expect(parsePendingLogin('{broken')).toBeNull();
    expect(parsePendingLogin('[]')).toBeNull();
    expect(
      parsePendingLogin(JSON.stringify({ ...RECORD, verifier: '' })),
    ).toBeNull();
    expect(
      parsePendingLogin(JSON.stringify({ ...RECORD, startedAt: undefined })),
    ).toBeNull();
  });

  it('边界：正好 TTL 仍接受，多 1 毫秒就过期', async () => {
    // TTL 判定在 store.load（解析只管字段完整性），所以这里走 store
    const fresh = createPendingLoginStore({
      platformOS: 'android',
      keychain: fakeKeychain(),
      storage: fakeStorage(),
      now: () => NOW + PENDING_LOGIN_TTL_MS,
    });
    await fresh.save(RECORD);
    await expect(fresh.load()).resolves.toEqual(RECORD);

    const stale = createPendingLoginStore({
      platformOS: 'android',
      keychain: fakeKeychain(),
      storage: fakeStorage(),
      now: () => NOW + PENDING_LOGIN_TTL_MS + 1,
    });
    await stale.save(RECORD);
    await expect(stale.load()).resolves.toBeNull();
  });
});

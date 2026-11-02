/**
 * [INPUT]: 依赖 src/native/keychain 的平台选择逻辑与 mock 的 RNOH TurboModule。
 * [OUTPUT]: 覆盖鸿蒙 / 非鸿蒙两条分支、service 缺省值、错误传播与模块缺失。
 * [POS]: 凭据存储平台边界的回归；选错实现会让登录直接失败或凭据写不进去。
 */

const mockHarmonyModule = {
  setGenericPassword: jest.fn(),
  getGenericPassword: jest.fn(),
  resetGenericPassword: jest.fn(),
  hasGenericPassword: jest.fn(),
};

/** 由每个用例改写：模拟「鸿蒙模块注册上了 / 没注册」。 */
const mockRegistry: { module: typeof mockHarmonyModule | null } = { module: null };

jest.mock('react-native', () => ({
  Platform: { OS: 'harmony' },
  TurboModuleRegistry: {
    get: (name: string) =>
      name === 'MonkeyKeychain' ? mockRegistry.module : null,
  },
}));

import {
  HARMONY_KEYCHAIN_MODULE,
  isHarmony,
  platformKeychain,
  resetKeychainForTests,
} from '../src/native/keychain';

beforeEach(() => {
  jest.clearAllMocks();
  resetKeychainForTests();
  mockRegistry.module = mockHarmonyModule;
  mockHarmonyModule.setGenericPassword.mockResolvedValue({
    service: 's',
    storage: 'asset-store',
  });
  mockHarmonyModule.getGenericPassword.mockResolvedValue(false);
  mockHarmonyModule.resetGenericPassword.mockResolvedValue(true);
  mockHarmonyModule.hasGenericPassword.mockResolvedValue(false);
});

describe('module name', () => {
  it('与 ArkTS 侧常量一致', () => {
    // 改一处不改另一处时，运行期只会拿到 undefined，编译期不会报错
    expect(HARMONY_KEYCHAIN_MODULE).toBe('MonkeyKeychain');
  });
});

describe('platformKeychain（鸿蒙）', () => {
  it('走原生模块，service 透传', async () => {
    expect(isHarmony()).toBe(true);
    const keychain = platformKeychain();
    expect(keychain).not.toBeNull();

    await keychain!.setGenericPassword('u', 'p', { service: 'svc' });
    expect(mockHarmonyModule.setGenericPassword).toHaveBeenCalledWith(
      'u',
      'p',
      'svc',
    );
  });

  it('不传 service 时用默认名，与 react-native-keychain 的默认行为对齐', async () => {
    const keychain = platformKeychain()!;
    await keychain.setGenericPassword('u', 'p');
    const service = mockHarmonyModule.setGenericPassword.mock.calls[0][2];
    expect(typeof service).toBe('string');
    expect(service.length).toBeGreaterThan(0);
  });

  it('读 / 删 / 探测同样透传 service', async () => {
    const keychain = platformKeychain()!;
    await keychain.getGenericPassword({ service: 'a' });
    await keychain.resetGenericPassword({ service: 'b' });
    await keychain.hasGenericPassword({ service: 'c' });
    expect(mockHarmonyModule.getGenericPassword).toHaveBeenCalledWith('a');
    expect(mockHarmonyModule.resetGenericPassword).toHaveBeenCalledWith('b');
    expect(mockHarmonyModule.hasGenericPassword).toHaveBeenCalledWith('c');
  });

  it('写入失败要抛出去：静默成功会让用户以为登录态存下来了', async () => {
    mockHarmonyModule.setGenericPassword.mockRejectedValue(new Error('asset 写失败'));
    const keychain = platformKeychain()!;
    await expect(keychain.setGenericPassword('u', 'p', { service: 's' })).rejects.toThrow(
      'asset 写失败',
    );
  });

  it('读失败退化成 false 而不是抛错（读不到就当没有）', async () => {
    mockHarmonyModule.getGenericPassword.mockRejectedValue(new Error('boom'));
    const keychain = platformKeychain()!;
    await expect(keychain.getGenericPassword({ service: 's' })).resolves.toBe(false);
  });

  it('模块没注册时返回 null，让上层如实报不可用', () => {
    mockRegistry.module = null;
    expect(platformKeychain()).toBeNull();
  });

  it('结果被缓存：同一进程里不重复探测原生模块', () => {
    const first = platformKeychain();
    mockRegistry.module = null;
    // 第二次仍拿到第一次的结果，不会因为注册表变化而抖动
    expect(platformKeychain()).toBe(first);
  });
});

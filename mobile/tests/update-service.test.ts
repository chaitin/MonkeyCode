jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest'));
jest.mock('../src/build', () => ({ APP_VERSION: '26.1110.1', APP_RELEASE_URL: 'https://download.example.invalid/mobile/' }));
jest.mock('../src/lib/id', () => ({ uuidV4: () => 'test-request' }));
jest.mock('react', () => ({ ...jest.requireActual('react'), useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot() }));
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' }, NativeModules: { MonkeyDeviceInfo: { appVersionCode: '26111001' } }, Alert: { alert: jest.fn() },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  DeviceEventEmitter: { addListener: () => ({ remove() {} }) }, Linking: { openURL: jest.fn() },
}));

const info = { version: '26.1111.1', publishedAt: '2026-11-11T08:00:00Z', changelog: { items: ['改进手机体验。'] }, ios: { bundleId: 'com.chaitin.monkeyai', appStoreUrl: 'https://apps.apple.com/cn/app/id123' } };
const latest = { version: info.version, versionCode: 26111101 };
const updatedAt = '2026-11-11T08:00:00Z';
function mockServer(ios: boolean, detailIos = ios) {
  return jest.fn(async (url: string) => {
    if (!url.endsWith('/release-ios.json')) throw new Error('只允许读取本平台单文件快照');
    const value = { platform: 'ios', updatedAt, latest: ios ? latest : null,
      versions: { [info.version]: { ...info, ios: detailIos ? info.ios : undefined } } };
    return { url, status: 200, headers: { get: () => '' }, text: async () => JSON.stringify(value) };
  });
}
beforeEach(() => { jest.resetModules(); });
it('iOS 不使用 Android latest 提示更新，标注 iOS 后才返回候选', async () => {
  const fetchMock = mockServer(false);
  global.fetch = fetchMock as unknown as typeof fetch;
  const service = require('../src/update/service') as typeof import('../src/update/service');
  expect(await service.checkForUpdates(true, true)).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe('https://download.example.invalid/mobile/release-ios.json');
  global.fetch = mockServer(true) as unknown as typeof fetch;
  expect((await service.checkForUpdates(true, true))?.version).toBe(info.version);
});
it('latest 缺失本平台下载信息时不推荐更新', async () => {
  global.fetch = mockServer(true, false) as unknown as typeof fetch;
  const service = require('../src/update/service') as typeof import('../src/update/service');
  await expect(service.checkForUpdates(true, true)).rejects.toThrow('发布信息不完整');
});
it('日志随候选一起返回，不因本平台 latest 为空而隐藏提示', async () => {
  global.fetch = mockServer(true) as unknown as typeof fetch;
  const service = require('../src/update/service') as typeof import('../src/update/service');
  expect((await service.checkForUpdates(true, true))?.changelog.items).toEqual(info.changelog.items);
  global.fetch = mockServer(false) as unknown as typeof fetch;
  expect(await service.checkForUpdates(true, true)).toBeNull();
});

it('iOS 按实际已安装的 CFBundleVersion 比较，不从营销版本猜测；无效 build code 阻止推荐', async () => {
  const fetchMock = mockServer(true);
  global.fetch = fetchMock as unknown as typeof fetch;
  const { NativeModules } = require('react-native');
  NativeModules.MonkeyDeviceInfo.appVersionCode = '26111101';
  const service = require('../src/update/service') as typeof import('../src/update/service');
  // APP_VERSION 仍是 26.1110.1，但原生安装的 build code 已与远端相同。
  expect(await service.checkForUpdates(true, true)).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  NativeModules.MonkeyDeviceInfo.appVersionCode = '1.2.3';
  await expect(service.checkForUpdates(true, true)).rejects.toThrow('CFBundleVersion');
});

it('iOS 自动更新同样交给 sheet 展示，不调用原生 Alert，也不自动跳 App Store', async () => {
  global.fetch = mockServer(true) as unknown as typeof fetch;
  const { Alert, Linking } = require('react-native');
  const service = require('../src/update/service') as typeof import('../src/update/service');
  const prompt = jest.fn();
  const stop = service.startAutomaticUpdates(prompt);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ version: info.version }));
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(Linking.openURL).not.toHaveBeenCalled();
  stop();
});

it('只读取 versions 五版窗口，数值降序展示日志，累计不重复读取目标版', async () => {
  const intermediate = ['26.1110.2', '26.1110.3', '26.1110.4'];
  const versions = {
    [info.version]: info,
    '26.1110.1': { version: '26.1110.1', publishedAt: updatedAt, changelog: { items: [] } },
    ...Object.fromEntries(intermediate.map((version, i) => [version, {
      version, publishedAt: i ? updatedAt : null, changelog: { items: i ? [`${version} 的变化。`] : [] },
    }])),
  };
  const fetchMock = jest.fn(async (url: string) => {
    if (!url.endsWith('/release-ios.json')) throw new Error('不允许读取独立版本文件');
    return { url, status: 200, headers: { get: () => '' }, text: async () => JSON.stringify({ platform: 'ios', updatedAt, latest, versions }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  const service = require('../src/update/service') as typeof import('../src/update/service');
  await service.checkForUpdates(true, true);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(service.useAppUpdate().upgradeNotes.map(record => record.version)).toEqual([info.version, ...intermediate.slice().reverse()]);
  expect(fetchMock.mock.calls.every(([url]) => url.endsWith('/release-ios.json'))).toBe(true);
});

it('错误平台的完整快照被拒绝，不借用 Android 版本推荐更新', async () => {
  const base = mockServer(true);
  const fetchMock = jest.fn(async (url: string) => {
    const result = await base(url);
    return { ...result, text: async () => JSON.stringify({ ...JSON.parse(await result.text()), platform: 'android' }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  const service = require('../src/update/service') as typeof import('../src/update/service');
  await expect(service.checkForUpdates(true, true)).rejects.toThrow('当前平台不一致');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('平台 latest 即使不在最近五版中也能独立检查，不借用其他平台的更新', async () => {
  const base = mockServer(true);
  const fetchMock = jest.fn(async (url: string) => {
    const result = await base(url);
    const recentVersions = ['26.1111.6', '26.1111.5', '26.1111.4', '26.1111.3', '26.1111.2'];
    return { ...result, text: async () => JSON.stringify({ platform: 'ios', updatedAt, latest,
      versions: { [info.version]: info, ...Object.fromEntries(recentVersions.map(version => [version, { version, publishedAt: null, changelog: { items: [] } }])) },
    }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  const service = require('../src/update/service') as typeof import('../src/update/service');
  expect((await service.checkForUpdates(true, true))?.version).toBe(info.version);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['https://download.example.invalid/mobile/release-ios.json']);
});

it('TestFlight 渠道打开内测邀请链接，而不是 App Store', async () => {
  const beta = { ...info, ios: { bundleId: 'com.chaitin.monkeyai', channel: 'testflight', testFlightUrl: 'https://testflight.apple.com/join/AbCd1234' } };
  global.fetch = (async (url: string) => ({
    url, status: 200, headers: { get: () => '' },
    text: async () => JSON.stringify({ platform: 'ios', updatedAt, latest, versions: { [info.version]: beta } }),
  })) as unknown as typeof fetch;
  const service = require('../src/update/service') as typeof import('../src/update/service');
  const { Linking } = require('react-native');
  expect((await service.checkForUpdates(true, true))?.version).toBe(info.version);
  await service.beginUpdate();
  expect(Linking.openURL).toHaveBeenCalledWith('https://testflight.apple.com/join/AbCd1234');
});

it('完整平台快照支持 ETag/304，直接复用包含日志与下载信息的缓存', async () => {
  const base = mockServer(true);
  const fetchMock = jest.fn(async (url: string) => ({ ...await base(url), headers: { get: () => '"snapshot-v1"' } }));
  global.fetch = fetchMock as unknown as typeof fetch;
  const service = require('../src/update/service') as typeof import('../src/update/service');
  await service.checkForUpdates(true, true);
  const revalidate = jest.fn(async (url: string) => ({ url, status: 304, headers: { get: () => '"snapshot-v1"' }, text: async () => { throw new Error('304 不应读取正文'); } }));
  global.fetch = revalidate as unknown as typeof fetch;
  expect((await service.checkForUpdates(true, true))?.changelog.items).toEqual(info.changelog.items);
  expect(revalidate).toHaveBeenCalledWith('https://download.example.invalid/mobile/release-ios.json', expect.objectContaining({ headers: expect.objectContaining({ 'If-None-Match': '"snapshot-v1"' }) }));
});

it('offline 实例不为 iOS 商店链接推荐更新，也不读取公网快照', async () => {
  const fetchMock = jest.fn(async (url: string) => {
    expect(url).toBe('https://server.test/api/auth/v1/branding');
    return {
      url, status: 200, ok: true, headers: { get: () => '' },
      text: async () => JSON.stringify({ client_updates: { mode: 'offline', feed_urls: {} } }),
    };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  const service = require('../src/update/service') as typeof import('../src/update/service');
  service.setUpdateServer('https://server.test');
  expect(await service.checkForUpdates(true, true)).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

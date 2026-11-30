export {};

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest'));
jest.mock('../src/build', () => ({ APP_VERSION: '26.1110.1', APP_RELEASE_URL: 'https://download.example.invalid/mobile/' }));
jest.mock('../src/lib/id', () => ({ uuidV4: () => 'android-test-request' }));
jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  NativeModules: { MonkeyAppUpdate: {
    version: '26.1110.1', versionCode: 26111001, sdkVersion: 36, abis: ['arm64-v8a'],
    fetchMetadata: jest.fn(), download: jest.fn(), cancelDownload: jest.fn(),
    canInstall: jest.fn(async () => true), installDownloaded: jest.fn(async () => 'installer'),
  } },
  Alert: { alert: jest.fn() }, AppState: { currentState: 'active', addEventListener: jest.fn(() => ({ remove() {} })) },
  DeviceEventEmitter: { addListener: jest.fn(() => ({ remove: jest.fn() })) }, Linking: { openURL: jest.fn() },
}));

const info = {
  version: '26.1111.1',
  publishedAt: '2026-11-11T08:00:00Z',
  changelog: { items: ['手机更新说明。'] },
  android: { applicationId: 'com.chaitin.monkeyai', versionCode: 26111101, minSdk: 24,
    artifacts: [{ abi: 'arm64-v8a', path: 'apk/app.apk', size: 42, sha256: 'a'.repeat(64) }] },
};
function setup() {
  const { NativeModules, AppState } = require('react-native');
  const native = NativeModules.MonkeyAppUpdate;
  let published = true;
  native.fetchMetadata.mockImplementation(async (url: string) => ({
    status: url.endsWith('/release-android.json') ? 200 : 404, etag: '', body: JSON.stringify({
      platform: 'android', updatedAt: '2026-11-11T08:00:00Z',
      latest: published ? { version: info.version, versionCode: 26111101 } : null,
      versions: { [info.version]: info },
    }),
  }));
  native.download.mockResolvedValue('downloaded-apk');
  const service = require('../src/update/service') as typeof import('../src/update/service');
  return { native, service, AppState, withdraw: () => { published = false; } };
}
beforeEach(() => { jest.resetModules(); });
afterEach(() => { jest.restoreAllMocks(); });

it('Android 合并重复下载动作，第一次只下载，第二次才交给原生安装器', async () => {
  const { native, service } = setup();
  await service.checkForUpdates(true, true);
  const first = service.beginUpdate();
  expect(service.beginUpdate()).toBe(first);
  await first;
  expect(native.download).toHaveBeenCalledTimes(1);
  expect(native.download).toHaveBeenCalledWith({ requestId: 'android-test-request', url: 'https://download.example.invalid/mobile/apk/app.apk', size: 42, sha256: 'a'.repeat(64), version: info.version, versionCode: 26111101 });
  // 下载完成不等于开始安装：安装由用户再点一次「安装新版本」触发。
  expect(native.installDownloaded).not.toHaveBeenCalled();
  await service.beginUpdate();
  expect(native.installDownloaded).toHaveBeenCalledWith('downloaded-apk');
  expect(native.download).toHaveBeenCalledTimes(1);
  // 下载前一次 + 安装前一次，都只读本平台单文件。
  expect(native.fetchMetadata.mock.calls.map(([url]: [string]) => url)).toEqual(Array(4).fill('https://download.example.invalid/mobile/release-android.json'));
});

it('已撤回的版本在下载前被拒绝，不使用上次检查的候选', async () => {
  const { native, service, withdraw } = setup();
  await service.checkForUpdates(true, true);
  withdraw();
  await expect(service.beginUpdate()).rejects.toThrow('目标版本已变化');
  expect(native.download).not.toHaveBeenCalled();
  expect(native.installDownloaded).not.toHaveBeenCalled();
});

it('未知来源授权返回前台后复用已校验的下载，不重复下载 APK', async () => {
  const { native, service, AppState } = setup();
  native.installDownloaded.mockResolvedValueOnce('permission');
  await service.beginUpdate();
  await service.beginUpdate();
  const stop = service.startAutomaticUpdates(() => {});
  // 等待前台授权核验与安装前的三层元数据读取。
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(native.canInstall).toHaveBeenCalled();
  expect(native.installDownloaded).toHaveBeenCalledTimes(2);
  expect(native.download).toHaveBeenCalledTimes(1);
  expect(AppState.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
  stop();
});

it('取消动作只交给当前原生下载，失败后不会启动安装器', async () => {
  const { native, service } = setup();
  let rejectDownload!: (reason: Error) => void;
  native.download.mockImplementation(() => new Promise((_resolve, reject) => { rejectDownload = reject; }));
  const operation = service.beginUpdate();
  const outcome = operation.then(() => null, error => error);
  await new Promise<void>(resolve => setImmediate(resolve));
  service.cancelUpdateDownload();
  expect(native.cancelDownload).toHaveBeenCalledWith('android-test-request');
  rejectDownload(new Error('已取消下载'));
  expect(await outcome).toEqual(new Error('已取消下载'));
  expect(native.installDownloaded).not.toHaveBeenCalled();
});

const settleAutomaticUpdate = () => new Promise<void>(resolve => setImmediate(resolve));

it('同版自动提示改为 12 小时，冷启动和前台事件共享持久限频，不再调用 Alert', async () => {
  const { native, service, AppState } = setup();
  const { Alert } = require('react-native');
  const storage = require('@react-native-async-storage/async-storage').default;
  const firstAt = Date.UTC(2026, 10, 12);
  let now = firstAt;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  const prompt = jest.fn();
  const stop = service.startAutomaticUpdates(prompt);
  await settleAutomaticUpdate();
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ version: info.version }));
  expect(Alert.alert).not.toHaveBeenCalled();
  const foreground = AppState.addEventListener.mock.calls[0][1];
  now = firstAt + 12 * 60 * 60 * 1000 - 1;
  foreground('active');
  await settleAutomaticUpdate();
  expect(prompt).toHaveBeenCalledTimes(1);
  now++;
  foreground('active');
  await settleAutomaticUpdate();
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(JSON.parse(await storage.getItem('mobile-ota-v1')).lastPrompt[info.version]).toBe(now);
  expect(native.download).not.toHaveBeenCalled();
  stop();
});

it('读取旧提示记录：12 小时内不提示，满 12 小时的冷启动允许提示', async () => {
  const { service } = setup();
  const storage = require('@react-native-async-storage/async-storage').default;
  const now = Date.UTC(2026, 10, 12, 12);
  jest.spyOn(Date, 'now').mockReturnValue(now);
  await storage.setItem('mobile-ota-v1', JSON.stringify({ lastPrompt: { [info.version]: now - 11 * 60 * 60 * 1000 } }));
  const prompt = jest.fn();
  const stop = service.startAutomaticUpdates(prompt);
  await settleAutomaticUpdate();
  expect(prompt).not.toHaveBeenCalled();
  stop();
  jest.spyOn(Date, 'now').mockReturnValue(now + 60 * 60 * 1000);
  const stopAgain = service.startAutomaticUpdates(prompt);
  await settleAutomaticUpdate();
  expect(prompt).toHaveBeenCalledTimes(1);
  stopAgain();
});

it('其他 sheet 占用时跳过提示、不消耗 12 小时额度，下次前台可重试', async () => {
  const { service, AppState } = setup();
  const storage = require('@react-native-async-storage/async-storage').default;
  const prompt = jest.fn().mockReturnValueOnce(false).mockReturnValue(true);
  const stop = service.startAutomaticUpdates(prompt);
  await settleAutomaticUpdate();
  expect(JSON.parse(await storage.getItem('mobile-ota-v1')).lastPrompt[info.version]).toBeUndefined();
  AppState.addEventListener.mock.calls[0][1]('active');
  await settleAutomaticUpdate();
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(JSON.parse(await storage.getItem('mobile-ota-v1')).lastPrompt[info.version]).toEqual(expect.any(Number));
  stop();
});

it('另一个新版本不受上一版本的 12 小时记录限制', async () => {
  const { service } = setup();
  const storage = require('@react-native-async-storage/async-storage').default;
  await storage.setItem('mobile-ota-v1', JSON.stringify({ lastPrompt: { '26.1110.2': Date.now() } }));
  const prompt = jest.fn();
  const stop = service.startAutomaticUpdates(prompt);
  await settleAutomaticUpdate();
  expect(prompt).toHaveBeenCalledTimes(1);
  stop();
});

it('后台或已注销的检查不显示更新提示', async () => {
  const { service, AppState } = setup();
  AppState.currentState = 'background';
  const prompt = jest.fn();
  const stop = service.startAutomaticUpdates(prompt);
  await settleAutomaticUpdate();
  expect(prompt).not.toHaveBeenCalled();
  stop();
  AppState.currentState = 'active';
  const stopAgain = service.startAutomaticUpdates(prompt);
  stopAgain();
  await settleAutomaticUpdate();
  expect(prompt).not.toHaveBeenCalled();
});

it('按当前登录服务器的 offline 配置从实例 /client-dl/ 读取 APK 快照', async () => {
  const { native, service } = setup();
  global.fetch = jest.fn(async (url: string) => {
    expect(url).toBe('https://server.test/api/auth/v1/branding');
    return {
      url, status: 200, ok: true, headers: { get: () => '' },
      text: async () => JSON.stringify({ client_updates: { mode: 'offline', feed_urls: {} } }),
    };
  }) as unknown as typeof fetch;
  service.setUpdateServer('https://server.test');
  await service.checkForUpdates(true, true);
  expect(native.fetchMetadata.mock.calls.map(([url]: [string]) => url)).toContain(
    'https://server.test/client-dl/mobile/release-android.json',
  );
});

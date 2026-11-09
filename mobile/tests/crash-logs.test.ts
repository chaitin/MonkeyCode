import { NativeModules, Platform } from 'react-native';
import { crashStack, crashLogsSupported, listCrashArchives, shareCrashArchive, installCrashCapture } from '../src/native/crash-logs';

const capture = jest.fn();
const list = jest.fn();
const share = jest.fn();
beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'android');
  NativeModules.MonkeyCrashLogs = { captureJS: capture, list, share };
  jest.clearAllMocks();
});
afterEach(() => {
  delete NativeModules.MonkeyCrashLogs;
  jest.restoreAllMocks();
});

it('仅支持有原生模块的 Android 和 iOS，鸿蒙不注册采集', async () => {
  expect(crashLogsSupported()).toBe(true);
  jest.replaceProperty(Platform, 'OS', 'ios');
  expect(crashLogsSupported()).toBe(true);
  jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
  expect(crashLogsSupported()).toBe(false);
  expect(await listCrashArchives()).toEqual([]);
  await expect(shareCrashArchive('a.zip')).rejects.toThrow('不支持');
  jest.replaceProperty(Platform, 'OS', 'android');
  delete NativeModules.MonkeyCrashLogs;
  expect(crashLogsSupported()).toBe(false);
});

it('读取本机归档、分享仅传文件名，原生失败交由界面处理', async () => {
  const archives = [{ name: 'crash-1-abc.zip', timestamp: 1, size: 20 }];
  list.mockResolvedValue(archives);
  expect(await listCrashArchives()).toEqual(archives);
  await shareCrashArchive(archives[0].name);
  expect(share).toHaveBeenCalledWith(archives[0].name);
  list.mockRejectedValue(new Error('disk'));
  await expect(listCrashArchives()).rejects.toThrow('disk');
});

it('不保存异常正文和带查询参数的 URL，只保留有界堆栈', () => {
  const error = new Error('secret conversation');
  error.stack = 'Error: secret conversation\n    at foo (https://app.test/index.bundle?token=secret:1:2)\n    at bar (index:2:3)';
  expect(crashStack(error)).not.toMatch(/secret|token|https/);
  expect(crashStack(error)).toContain('at bar');
  expect(crashStack('secret')).not.toContain('secret');
});

it('采集失败仍执行原错误处理器，安装幂等', () => {
  const previous = jest.fn();
  const setGlobalHandler = jest.fn();
  const target = globalThis as typeof globalThis & { ErrorUtils?: unknown };
  const original = target.ErrorUtils;
  target.ErrorUtils = { getGlobalHandler: () => previous, setGlobalHandler };
  try {
    installCrashCapture();
    installCrashCapture();
    expect(setGlobalHandler).toHaveBeenCalledTimes(1);
    capture.mockImplementation(() => { throw new Error('disk'); });
    const error = new Error('test');
    setGlobalHandler.mock.calls[0][0](error, true);
    expect(previous).toHaveBeenCalledWith(error, true);
  } finally {
    target.ErrorUtils = original;
  }
});

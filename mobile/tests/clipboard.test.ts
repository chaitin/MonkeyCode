/**
 * [INPUT]: 依赖 src/lib/clipboard 的 copyText / readClipboard 与原生模块探测。
 * [OUTPUT]: 覆盖「鸿蒙走原生模块」与「模块缺失必须报错」两条边界。
 * [POS]: 剪贴板的回归；静默失败会让界面弹出「已复制」而实际没写进去。
 * [PROTOCOL]: 鸿蒙不能用 RN 的 Clipboard——RNOH 没实现那个 TurboModule。
 */

import { Clipboard, Platform, TurboModuleRegistry } from 'react-native';

import { copyText, HARMONY_CLIPBOARD_MODULE, readClipboard } from '../src/lib/clipboard';

describe('copyText', () => {
  const originalOS = Platform.OS;
  const originalGet = TurboModuleRegistry.get;

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
    (TurboModuleRegistry as { get: unknown }).get = originalGet;
    jest.restoreAllMocks();
  });

  it('鸿蒙走原生 MonkeyClipboard，不碰 RN 的 Clipboard', () => {
    (Platform as { OS: string }).OS = 'harmony';
    const setString = jest.fn();
    (TurboModuleRegistry as { get: unknown }).get = (name: string) =>
      name === HARMONY_CLIPBOARD_MODULE ? { setString, getString: async () => '' } : null;
    const rnSetString = jest.spyOn(Clipboard, 'setString').mockImplementation(() => undefined);

    copyText('hello');

    expect(setString).toHaveBeenCalledWith('hello');
    // RN 的实现在鸿蒙上不生效，绝不能回退到它
    expect(rnSetString).not.toHaveBeenCalled();
  });

  it('鸿蒙缺原生模块时抛错，而不是静默假装成功', () => {
    (Platform as { OS: string }).OS = 'harmony';
    (TurboModuleRegistry as { get: unknown }).get = () => null;

    expect(() => copyText('hello')).toThrow('clipboard_unavailable');
  });

  it('iOS / Android 继续用 RN 的 Clipboard', () => {
    (Platform as { OS: string }).OS = 'ios';
    const rnSetString = jest.spyOn(Clipboard, 'setString').mockImplementation(() => undefined);

    copyText('hello');

    expect(rnSetString).toHaveBeenCalledWith('hello');
  });
});

describe('readClipboard', () => {
  const originalOS = Platform.OS;
  const originalGet = TurboModuleRegistry.get;

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
    (TurboModuleRegistry as { get: unknown }).get = originalGet;
    jest.restoreAllMocks();
  });

  it('鸿蒙读原生模块', async () => {
    (Platform as { OS: string }).OS = 'harmony';
    (TurboModuleRegistry as { get: unknown }).get = () => ({
      setString: () => undefined,
      getString: async () => 'from-harmony',
    });

    expect(await readClipboard()).toBe('from-harmony');
  });

  it('鸿蒙缺模块时返回空串，不抛错', async () => {
    (Platform as { OS: string }).OS = 'harmony';
    (TurboModuleRegistry as { get: unknown }).get = () => null;

    expect(await readClipboard()).toBe('');
  });
});

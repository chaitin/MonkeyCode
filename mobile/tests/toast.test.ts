/**
 * [INPUT]: 依赖 ui/toast 的分平台派发与兜底 host。
 * [OUTPUT]: 覆盖 Android 走 ToastAndroid、鸿蒙走原生 TurboModule、都不可用时回落到 host。
 * [POS]: 轻提示通道的回归；分派出错会让提示在某个平台静默消失。
 * [PROTOCOL]: 系统通道优先，兜底只在前两者都不可用时启用。
 */

import { Platform, ToastAndroid, TurboModuleRegistry } from 'react-native';

import { setToastHost, showToast } from '../src/ui/toast';

jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  ToastAndroid: { SHORT: 0, show: jest.fn() },
  TurboModuleRegistry: { get: jest.fn(() => null) },
}));

const platform = Platform as unknown as { OS: string };
const toastAndroid = ToastAndroid as unknown as { show: jest.Mock };
const registry = TurboModuleRegistry as unknown as { get: jest.Mock };

afterEach(() => {
  jest.clearAllMocks();
  setToastHost(null);
  platform.OS = 'android';
  registry.get.mockReturnValue(null);
});

describe('showToast', () => {
  it('Android 走 ToastAndroid', () => {
    showToast('再按一次退出');
    expect(toastAndroid.show).toHaveBeenCalledWith('再按一次退出', 0);
    expect(registry.get).not.toHaveBeenCalled();
  });

  it('鸿蒙走原生 ToastAndroid 模块（promptAction 的封装）', () => {
    platform.OS = 'harmony';
    const nativeShow = jest.fn();
    registry.get.mockReturnValue({ show: nativeShow });

    showToast('再按一次退出');

    expect(registry.get).toHaveBeenCalledWith('ToastAndroid');
    expect(nativeShow).toHaveBeenCalledWith('再按一次退出', 2000);
    // 鸿蒙不走 RN 的 JS 封装：那边是自引用的占位文件
    expect(toastAndroid.show).not.toHaveBeenCalled();
  });

  it('鸿蒙模块缺失时回落到应用内兜底', () => {
    platform.OS = 'harmony';
    registry.get.mockReturnValue(null);
    const host = jest.fn();
    setToastHost(host);

    showToast('再按一次退出');

    expect(host).toHaveBeenCalledWith('再按一次退出');
  });

  it('鸿蒙模块抛错时也回落到兜底，不把异常抛给调用方', () => {
    platform.OS = 'harmony';
    registry.get.mockReturnValue({
      show: () => {
        throw new Error('boom');
      },
    });
    const host = jest.fn();
    setToastHost(host);

    expect(() => showToast('再按一次退出')).not.toThrow();
    expect(host).toHaveBeenCalled();
  });

  it('取模块本身抛错时同样回落到兜底', () => {
    platform.OS = 'harmony';
    registry.get.mockImplementation(() => {
      throw new Error('no such module');
    });
    const host = jest.fn();
    setToastHost(host);

    expect(() => showToast('x')).not.toThrow();
    expect(host).toHaveBeenCalled();
  });

  it('没有系统通道也没有 host 时不抛错', () => {
    platform.OS = 'ios';
    expect(() => showToast('x')).not.toThrow();
  });

  it('Android 上不会误走兜底', () => {
    const host = jest.fn();
    setToastHost(host);
    showToast('x');
    expect(host).not.toHaveBeenCalled();
  });

  it('setToastHost(null) 之后不再回落到旧 host', () => {
    platform.OS = 'ios';
    const host = jest.fn();
    setToastHost(host);
    setToastHost(null);
    showToast('x');
    expect(host).not.toHaveBeenCalled();
  });
});

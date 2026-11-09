/**
 * [INPUT]: 依赖 src/lib/harmony-device-info 与 mock 掉的 TurboModuleRegistry。
 * [OUTPUT]: 覆盖鸿蒙版本串解析、模块缺失时的兜底与平台判定。
 * [POS]: 鸿蒙设备信息回归；版本解析规则必须与桌面端 os-info.ts 逐字一致。
 */

import { Platform, TurboModuleRegistry } from 'react-native';

import {
  HARMONY_DEVICE_INFO_MODULE,
  parseOhosVersion,
  readHarmonyDeviceInfo,
  resetHarmonyDeviceInfoForTests,
} from '../src/lib/harmony-device-info';

describe('鸿蒙版本串解析', () => {
  // 样本来自真机 const.product.software.version
  it('取出用户可见的版本号并拼上 SP 补丁号', () => {
    expect(parseOhosVersion('MNT-W54 6.1.0.135(SP57ENTC302E111R1P3)', 'x')).toBe(
      '6.1.0.135 SP57',
    );
  });

  it('没有 SP 时只给版本号', () => {
    expect(parseOhosVersion('ALN-AL00 5.0.0.123', 'x')).toBe('5.0.0.123');
  });

  it('三段版本号也认', () => {
    expect(parseOhosVersion('6.1.0', 'x')).toBe('6.1.0');
  });

  it('解析不出来时退回兜底值', () => {
    expect(parseOhosVersion('', '6.1.1.125')).toBe('6.1.1.125');
    expect(parseOhosVersion('unknown', 'ok')).toBe('ok');
  });
});

describe('鸿蒙设备信息', () => {
  const originalOS = Platform.OS;
  const originalGet = TurboModuleRegistry.get;

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    TurboModuleRegistry.get = originalGet;
    resetHarmonyDeviceInfoForTests();
  });

  function setOS(next: string): void {
    Object.defineProperty(Platform, 'OS', { value: next, configurable: true });
  }

  function mockModule(module: unknown): void {
    TurboModuleRegistry.get = ((name: string) =>
      name === HARMONY_DEVICE_INFO_MODULE ? module : null) as typeof TurboModuleRegistry.get;
  }

  it('非鸿蒙平台返回 null', () => {
    setOS('ios');
    expect(readHarmonyDeviceInfo()).toBeNull();
  });

  it('模块可用时取原生给的系统版本与设备名，并在进程内缓存', () => {
    setOS('harmony');
    const getInfo = jest.fn(() => ({
      platform: 'harmonyos',
      osVersion: '6.1.0.135 SP57',
      deviceName: 'yro3sc83的擎云 HM740',
      marketName: 'HUAWEI MateBook Pro',
      productModel: 'MNT-W54',
      brand: 'HUAWEI',
    }));
    mockModule({ getInfo });

    const first = readHarmonyDeviceInfo();
    const second = readHarmonyDeviceInfo();
    expect(first).toEqual({
      platform: 'harmonyos',
      osVersion: '6.1.0.135 SP57',
      deviceName: 'yro3sc83的擎云 HM740',
      marketName: 'HUAWEI MateBook Pro',
      productModel: 'MNT-W54',
      brand: 'HUAWEI',
    });
    expect(second).toBe(first);
    expect(getInfo).toHaveBeenCalledTimes(1);
  });

  it('模块里名字为空时退到传播名，再退到型号', () => {
    setOS('harmony');
    mockModule({
      getInfo: () => ({
        platform: '',
        osVersion: '',
        deviceName: '',
        marketName: 'HUAWEI Mate 60 Pro',
        productModel: 'ALN-AL00',
        brand: 'HUAWEI',
      }),
    });
    const info = readHarmonyDeviceInfo();
    expect(info?.deviceName).toBe('HUAWEI Mate 60 Pro');
    // 系统名与版本不能是空串：服务端按非空校验
    expect(info?.platform).toBe('harmonyos');
    expect(info?.osVersion).toBe('unknown');
  });

  it('模块缺失时退回 Platform 常量，不留空设备名', () => {
    setOS('harmony');
    mockModule(null);
    const info = readHarmonyDeviceInfo();
    expect(info?.platform).toBe('harmonyos');
    expect(info?.deviceName).toBeTruthy();
  });

  it('模块抛错时同样退回兜底值', () => {
    setOS('harmony');
    mockModule({
      getInfo: () => {
        throw new Error('boom');
      },
    });
    const info = readHarmonyDeviceInfo();
    expect(info?.platform).toBe('harmonyos');
    expect(info?.deviceName).toBeTruthy();
  });
});

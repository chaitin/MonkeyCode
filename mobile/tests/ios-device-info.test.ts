import { NativeModules, Platform } from 'react-native';
import { readIOSAppVersionCode, readIOSDeviceInfo } from '../src/lib/ios-device-info';
const originalOS = Platform.OS;
const originalModule = NativeModules.MonkeyDeviceInfo;
afterEach(() => {
  Object.defineProperty(Platform, 'OS', {
    value: originalOS,
    configurable: true,
  });
  NativeModules.MonkeyDeviceInfo = originalModule;
});
test('reads native iOS device name and version without guessing a model', () => {
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  NativeModules.MonkeyDeviceInfo = {
    getConstants: () => ({ deviceName: ' iPhone 17 Pro ', osVersion: '26.5' }),
  };
  expect(readIOSDeviceInfo()).toEqual({
    deviceName: 'iPhone 17 Pro',
    osVersion: '26.5',
  });
});
test('older builds with no module or malformed constants fall back safely', () => {
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  for (const module of [
    undefined,
    {},
    { deviceName: 42 },
    {
      getConstants() {
        throw new Error('unavailable');
      },
    },
  ]) {
    NativeModules.MonkeyDeviceInfo = module;
    expect(readIOSDeviceInfo()).toBeNull();
  }
});
test('does not use the iOS module on Android', () => {
  Object.defineProperty(Platform, 'OS', {
    value: 'android',
    configurable: true,
  });
  NativeModules.MonkeyDeviceInfo = {
    deviceName: 'Wrong platform',
    osVersion: '26.5',
  };
  expect(readIOSDeviceInfo()).toBeNull();
  expect(readIOSAppVersionCode()).toBeNull();
});

test('更新版本码来自原生 CFBundleVersion，支持常量与 getConstants 两种桥接形态', () => {
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  NativeModules.MonkeyDeviceInfo = { appVersionCode: '26111101' };
  expect(readIOSAppVersionCode()).toBe(26111101);
  NativeModules.MonkeyDeviceInfo = { getConstants: () => ({ appVersionCode: '26111102' }) };
  expect(readIOSAppVersionCode()).toBe(26111102);
});

test('缺失、非整数或无效 CFBundleVersion 不能被当作有效更新比较基准', () => {
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  for (const code of [undefined, '', '1.2.3', '0', '-1', '26111101.5', '26111101abc', '9007199254740992']) {
    NativeModules.MonkeyDeviceInfo = { appVersionCode: code };
    expect(readIOSAppVersionCode()).toBeNull();
  }
});

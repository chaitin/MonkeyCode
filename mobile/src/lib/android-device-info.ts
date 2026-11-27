/**
 * [INPUT]: 依赖 RN 的 TurboModuleRegistry 与 Android 侧的 MonkeyDeviceInfo 模块。
 * [OUTPUT]: 提供 Android 的真实 ABI、机型与系统版本，结果在进程内缓存。
 * [POS]: Android 平台身份的唯一来源；src/lib/client-info.ts 只从这里取。
 * [PROTOCOL]: 原生侧见 android/.../DeviceInfoModule.kt。RN 的 Platform 常量里
 *             没有 ABI，而服务端 /endpoints 把 arch 当必填，只能问原生。
 */

import { Platform, TurboModuleRegistry } from 'react-native';

import { createLogger } from './log';

const log = createLogger('android-info');

/** 与 Kotlin 侧 getName() 一致。 */
export const ANDROID_DEVICE_INFO_MODULE = 'MonkeyDeviceInfo';

export interface AndroidDeviceInfo {
  /** 非正式签名构建；Debug 参数入口默认展开 */
  devBuild: boolean;
  /** 首选 ABI，例如 arm64-v8a / x86_64 */
  arch: string;
  /** 品牌 + 型号，型号自带品牌时不重复拼 */
  deviceName: string;
  /** Android 版本，例如 14 */
  osVersion: string;
}

interface AndroidDeviceInfoModule {
  /** ReactContextBaseJavaModule 的常量表 */
  getConstants(): Partial<AndroidDeviceInfo> & { sdkVersion?: string };
}

function readText(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === 'string' ? value.trim() : '';
}

export function isAndroid(): boolean {
  return String(Platform.OS) === 'android';
}

/** 非正式签名构建；无法读取原生常量时按正式包处理。 */
export function isDevBuild(): boolean {
  return readAndroidDeviceInfo()?.devBuild === true;
}

/** 模块缺失时的兜底：Platform 常量里只有机型与版本，没有 ABI。 */
function fallbackInfo(): AndroidDeviceInfo {
  const constants = (Platform.constants ?? {}) as Record<string, unknown>;
  const brand = readText(constants, 'Brand');
  const model = readText(constants, 'Model');
  const name =
    !model || !brand || model.toLowerCase().startsWith(brand.toLowerCase())
      ? model || brand || 'Android Device'
      : `${brand} ${model}`;
  return {
    devBuild: false,
    // 猜不出来就明说：服务端只要求非空，猜一个错的反而更难排查
    arch: 'unknown',
    deviceName: name,
    osVersion: readText(constants, 'Release') || String(Platform.Version),
  };
}

let cached: AndroidDeviceInfo | undefined;

/** Android 设备信息；非 Android 平台返回 null。 */
export function readAndroidDeviceInfo(): AndroidDeviceInfo | null {
  if (!isAndroid()) return null;
  if (cached) return cached;

  try {
    const module = TurboModuleRegistry.get(ANDROID_DEVICE_INFO_MODULE) as
      | AndroidDeviceInfoModule
      | null;
    const constants = module?.getConstants?.();
    if (!constants) {
      log.warn('Android 设备信息模块不可用，退回 Platform 常量');
      cached = fallbackInfo();
      return cached;
    }
    const resolved: AndroidDeviceInfo = {
      devBuild: constants.devBuild === true,
      arch: (constants.arch || '').trim() || 'unknown',
      deviceName: (constants.deviceName || '').trim() || fallbackInfo().deviceName,
      osVersion: (constants.osVersion || '').trim() || String(Platform.Version),
    };
    log.info('Android 设备信息', resolved);
    cached = resolved;
  } catch (error) {
    log.warn('读取 Android 设备信息失败', { error: String(error) });
    cached = fallbackInfo();
  }
  return cached;
}

/** 测试用：清掉进程内缓存。 */
export function resetAndroidDeviceInfoForTests(): void {
  cached = undefined;
}

/**
 * [INPUT]: 依赖 RNOH 的 MonkeyDeviceInfo TurboModule 与 React Native 的 Platform 常量。
 * [OUTPUT]: 提供鸿蒙的系统版本、设备名等设备信息，结果在进程内缓存。
 * [POS]: 鸿蒙平台身份的唯一来源；src/lib/client-info.ts 只从这里取。
 * [PROTOCOL]: 原生侧取值与回退顺序见 harmony/entry/src/main/ets/deviceinfo/
 *             MonkeyDeviceInfoTurboModule.ets（对齐桌面端 os-info.ts）。
 *             模块缺失时退回 Platform 常量，绝不返回空设备名。
 */

import { Platform, TurboModuleRegistry } from 'react-native';

import { createLogger } from './log';

const log = createLogger('ohos-info');

/** 原生模块的名字；必须与 ArkTS 侧 MonkeyDeviceInfoTurboModule.NAME 逐字一致。 */
export const HARMONY_DEVICE_INFO_MODULE = 'MonkeyDeviceInfo';

export interface HarmonyDeviceInfo {
  /** harmonyos / openharmony */
  platform: string;
  /** 用户可见的系统版本，如 6.1.0.135 SP57 */
  osVersion: string;
  deviceName: string;
  marketName: string;
  productModel: string;
  brand: string;
  /** 首选 ABI，例如 arm64-v8a */
  arch?: string;
}

interface HarmonyDeviceInfoModule {
  getInfo(): HarmonyDeviceInfo;
}

function readText(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Platform.OS 的类型里没有 'harmony'，取成字符串再比较，避免 TS 收窄成不可能。 */
export function isHarmony(): boolean {
  return String(Platform.OS) === 'harmony';
}

/**
 * 从 `const.product.software.version` 里取出用户看到的版本。
 *
 * 与 ArkTS 侧、桌面端 parseOhosVersion 逐字一致：只有模块缺失、
 * 只能拿到 Platform 常量时才用到这里的兜底解析。
 */
export function parseOhosVersion(displayVersion: string, fallback: string): string {
  const match = /(\d+(?:\.\d+){2,3})\s*(?:\(SP(\d+))?/.exec(displayVersion);
  if (!match) return fallback;
  return match[2] ? `${match[1]} SP${match[2]}` : match[1];
}

/** 原生模块；拿不到返回 null。 */
function nativeModule(): HarmonyDeviceInfoModule | null {
  try {
    const module = TurboModuleRegistry.get(HARMONY_DEVICE_INFO_MODULE) as
      | HarmonyDeviceInfoModule
      | null;
    return module && typeof module.getInfo === 'function' ? module : null;
  } catch (error) {
    log.warn('取鸿蒙设备信息模块失败', { error: String(error) });
    return null;
  }
}

/**
 * 模块缺失时的兜底。
 *
 * Platform.constants 在 RNOH 上带 Model / osFullName / deviceType，
 * 系统版本拿不到「关于本机」那份（没有 SP 补丁号），但至少不是空值。
 */
function fallbackInfo(): HarmonyDeviceInfo {
  const constants = (Platform.constants ?? {}) as Record<string, unknown>;
  const model = readText(constants, 'Model');
  const osFullName = readText(constants, 'osFullName');
  return {
    platform: 'harmonyos',
    osVersion: parseOhosVersion(osFullName, osFullName || 'unknown'),
    deviceName: model || 'HarmonyOS Device',
    marketName: '',
    productModel: model,
    brand: '',
  };
}

let cached: HarmonyDeviceInfo | undefined;

/** 鸿蒙设备信息；非鸿蒙平台返回 null，调用方据此走别的分支。 */
export function readHarmonyDeviceInfo(): HarmonyDeviceInfo | null {
  if (!isHarmony()) return null;
  if (cached) return cached;

  const module = nativeModule();
  if (!module) {
    log.warn('鸿蒙设备信息模块不可用，退回 Platform 常量');
    cached = fallbackInfo();
    return cached;
  }

  try {
    const info = module.getInfo();
    const resolved: HarmonyDeviceInfo = {
      platform: (info.platform || 'harmonyos').toLowerCase(),
      osVersion: info.osVersion || 'unknown',
      deviceName: info.deviceName || info.marketName || info.productModel || 'HarmonyOS Device',
      marketName: info.marketName ?? '',
      productModel: info.productModel ?? '',
      brand: info.brand ?? '',
      arch: info.arch,
    };
    log.info('鸿蒙设备信息', {
      platform: resolved.platform,
      osVersion: resolved.osVersion,
      deviceName: resolved.deviceName,
    });
    cached = resolved;
  } catch (error) {
    log.warn('读取鸿蒙设备信息失败', { error: String(error) });
    cached = fallbackInfo();
  }
  return cached;
}

/** 测试用：清掉进程内缓存。 */
export function resetHarmonyDeviceInfoForTests(): void {
  cached = undefined;
}

/**
 * [INPUT]: 依赖 RN 的 Platform 常量、src/lib/android-device-info、src/lib/harmony-device-info
 *          与 src/config 的版本号。
 * [OUTPUT]: 提供设备注册所需的客户端描述（机型、系统、架构、版本、语言、时区）。
 * [POS]: 设备上报的字段来源；界面与网络层都不自己拼这些值。
 * [PROTOCOL]: platform 取 ios / android / harmonyos（均小写）。
 *             device_name / os_version / arch 是服务端 /endpoints 的必填项
 *             （internal/endpoint/register.go 的 text() 校验会拒绝空串），
 *             取不到时用 'unknown' 占位，绝不省略。
 */

import { Platform } from 'react-native';

import { CLIENT_NAME, CLIENT_VERSION } from '../config';
import { readAndroidDeviceInfo } from './android-device-info';
import { readIOSDeviceInfo, type IOSDeviceInfo } from './ios-device-info';
import {
  readHarmonyDeviceInfo,
  type HarmonyDeviceInfo,
} from './harmony-device-info';

/** 上报用的平台取值，服务端按小写比较。 */
export type MobilePlatform = 'ios' | 'android' | 'harmonyos';

/**
 * 运行时与引擎版本。
 *
 * App 自己既不是执行端也没有内嵌引擎，这两个字段没有实际含义；
 * 服务端要求字段存在，用单个短横线占位，后台一眼能看出「App 侧不适用」。
 */
export const UNREPORTED_VERSION = '-';

/** 取不到实际值时的占位：服务端只校验非空，编一个错的更难排查。 */
export const UNKNOWN = 'unknown';

export interface MobileClientInfo {
  device_name: string;
  platform: MobilePlatform;
  os_version: string;
  arch: string;
  client_version: string;
  client_type: 'mobile';
  client_name: string;
  channel?: string;
  locale?: string;
  system_locale?: string;
  timezone?: string;
  runtime_version: string;
  engine_version: string;
}

export interface ClientInfoOptions {
  /** 覆盖 Platform.OS，测试用。 */
  os?: string;
  version?: string;
  /** 覆盖 Intl 的结果，测试用。 */
  locale?: string;
  timezone?: string;
  /** 覆盖鸿蒙设备信息，测试用；不传就向原生模块要。 */
  harmony?: HarmonyDeviceInfo | null;
  /** 覆盖 Android 设备信息，测试用；不传就向原生模块要。 */
  android?: { arch: string; deviceName: string; osVersion: string } | null;
  ios?: IOSDeviceInfo | null;
}

function platformConstants(): Record<string, unknown> {
  // Platform 是联合类型，直接取 constants 上的平台字段会报错，统一按 record 读
  return (Platform.constants ?? {}) as Record<string, unknown>;
}

function readText(
  source: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = source[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** 系统语言与时区。Intl 缺失（极简引擎）时返回 undefined，由调用方省略字段。 */
function readIntl(): { locale?: string; timezone?: string } {
  try {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    return {
      locale: resolved.locale || undefined,
      timezone: resolved.timeZone || undefined,
    };
  } catch {
    return {};
  }
}

/** iOS 拿不到具体机型名，用设备类别代替。 */
function iosDeviceName(constants: Record<string, unknown>): string {
  const idiom = readText(constants, 'interfaceIdiom');
  if (idiom === 'pad') return 'iPad';
  if (idiom === 'tv') return 'Apple TV';
  if (idiom === 'vision') return 'Apple Vision';
  return 'iPhone';
}

/** 鸿蒙的渠道：应用市场分发。侧载调试包也报这个，后台不区分。 */
const HARMONY_CHANNEL = 'appgallery';

function isHarmonyOS(os: string): boolean {
  return os === 'harmony' || os === 'harmonyos' || os === 'ohos';
}

/**
 * 当前安装的客户端描述。
 *
 * 返回 null 表示这个平台不能作为 mobile 设备上报（桌面 Web 等）。
 * 不抛错：上报是旁路能力，不能因为取不到机型就让 App 启动失败。
 */
export function describeMobileClient(
  options: ClientInfoOptions = {},
): MobileClientInfo | null {
  const os = options.os ?? String(Platform.OS);
  const intl = readIntl();
  const locale = options.locale ?? intl.locale;
  const timezone = options.timezone ?? intl.timezone;
  const version = options.version ?? CLIENT_VERSION;

  const base = {
    client_version: version,
    client_type: 'mobile' as const,
    client_name: CLIENT_NAME,
    // App 自身没有运行时与引擎版本，用占位符而不是编一个号
    runtime_version: UNREPORTED_VERSION,
    engine_version: UNREPORTED_VERSION,
  };

  let info: MobileClientInfo;
  if (os === 'ios') {
    const ios = options.ios !== undefined ? options.ios : readIOSDeviceInfo();
    info = {
      ...base,
      device_name: ios?.deviceName || iosDeviceName(platformConstants()),
      platform: 'ios',
      // iOS 只有 arm64（arm64e 也是 arm64 家族），服务端只要一个短标签
      arch: 'arm64',
      os_version:
        ios?.osVersion ||
        readText(platformConstants(), 'osVersion') ||
        String(Platform.Version) ||
        UNKNOWN,
      channel: 'appstore',
    };
  } else if (os === 'android') {
    const android =
      options.android !== undefined ? options.android : readAndroidDeviceInfo();
    info = {
      ...base,
      device_name: android?.deviceName || 'Android Device',
      platform: 'android',
      arch: android?.arch || UNKNOWN,
      os_version: android?.osVersion || String(Platform.Version) || UNKNOWN,
      channel: 'playstore',
    };
  } else if (isHarmonyOS(os)) {
    // 系统版本、设备名来自原生模块；取不到时模块内部已退到 Platform 常量
    const harmony =
      options.harmony !== undefined ? options.harmony : readHarmonyDeviceInfo();
    info = {
      ...base,
      device_name: harmony?.deviceName || 'HarmonyOS Device',
      platform: 'harmonyos',
      arch: harmony?.arch || UNKNOWN,
      os_version: harmony?.osVersion || UNKNOWN,
      channel: HARMONY_CHANNEL,
    };
  } else {
    return null;
  }

  if (locale) {
    info.locale = locale;
    info.system_locale = locale.replace(/-/g, '_');
  }
  if (timezone) info.timezone = timezone;

  return info;
}

/** 该平台是否会作为 mobile 设备上报。 */
export function supportsMobileReporting(
  os: string = String(Platform.OS),
): boolean {
  return os === 'ios' || os === 'android' || isHarmonyOS(os);
}

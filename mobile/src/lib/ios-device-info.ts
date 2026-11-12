/** Read actual iOS device identity; native access remains optional for older builds. */
import { NativeModules, Platform } from 'react-native';

export interface IOSDeviceInfo {
  deviceName: string;
  osVersion: string;
}

export function readIOSDeviceInfo(): IOSDeviceInfo | null {
  if (Platform.OS !== 'ios') return null;
  try {
    const module = NativeModules.MonkeyDeviceInfo;
    const constants = module?.getConstants?.() ?? module;
    if (!constants || typeof constants !== 'object') return null;
    const deviceName = constants.deviceName;
    const osVersion = constants.osVersion;
    if (typeof deviceName !== 'string' || !deviceName.trim()) return null;
    return {
      deviceName: deviceName.trim(),
      osVersion: typeof osVersion === 'string' ? osVersion.trim() : '',
    };
  } catch {
    return null;
  }
}

/** 更新比较使用实际包内 CFBundleVersion；缺失或不是正整数时不猜测。 */
export function readIOSAppVersionCode(): number | null {
  if (Platform.OS !== 'ios') return null;
  try {
    const module = NativeModules.MonkeyDeviceInfo;
    const constants = module?.getConstants?.() ?? module;
    const raw = constants?.appVersionCode;
    if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;
    const code = Number(raw);
    return Number.isSafeInteger(code) ? code : null;
  } catch {
    return null;
  }
}

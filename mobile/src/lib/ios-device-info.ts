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

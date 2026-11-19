/** Device-reported OS identity; never infer a remote platform from its display name. */

import { t } from '../i18n';
export type DevicePlatform =
  | 'macos'
  | 'windows'
  | 'linux'
  | 'harmonyos'
  | 'android'
  | 'ios'
  | 'unknown';
export function devicePlatform(platform?: string): DevicePlatform {
  switch (platform?.trim().toLowerCase()) {
    case 'darwin':
    case 'macos':
    case 'mac':
    case 'osx':
      return 'macos';
    case 'win32':
    case 'windows':
      return 'windows';
    case 'linux':
      return 'linux';
    case 'ohos':
    case 'harmonyos':
      return 'harmonyos';
    case 'android':
      return 'android';
    case 'ios':
      return 'ios';
    default:
      return 'unknown';
  }
}
const NAMES: Record<DevicePlatform, string> = {
  macos: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
  harmonyos: 'HarmonyOS',
  android: 'Android',
  ios: 'iOS',
  unknown: t('c7.unknownPlatform'),
};
export function devicePlatformName(
  platform?: string,
  cloud?: boolean,
): string {
  // 云电脑的系统由平台提供，不是设备上报的操作系统
  if (cloud) return t('comp.cloudComputer');
  const os = devicePlatform(platform);
  return os === 'unknown' ? platform?.trim() || NAMES.unknown : NAMES[os];
}

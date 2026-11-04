/** Device-reported OS identity; never infer a remote platform from its display name. */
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
  unknown: '未知系统',
};
export function devicePlatformName(platform?: string): string {
  const os = devicePlatform(platform);
  return os === 'unknown' ? platform?.trim() || NAMES.unknown : NAMES[os];
}

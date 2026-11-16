import { t } from '../i18n';
/** 更新协议的运行时边界；版本号与根目录相对路径不能仅靠类型断言信任。 */
export type UpdatePlatform = 'android' | 'ios' | 'harmonyos';
export interface LatestVersion {
  version: string;
  versionCode: number;
}
export interface ReleaseIndex {
  platform: UpdatePlatform;
  updatedAt: string;
  latest: LatestVersion | null;
  versions: Record<string, VersionInfo>;
}
export interface ApkArtifact {
  abi: string;
  path: string;
  size: number;
  sha256: string;
}
export type IosChannel = 'app-store' | 'testflight';
export interface IosUpdate {
  bundleId: string;
  /** 旧快照没有该字段，按 app-store 处理。 */
  channel: IosChannel;
  /** 尚未上架时可能只有 TestFlight 链接。 */
  appStoreUrl?: string;
  testFlightUrl?: string;
}
export interface VersionInfo {
  version: string;
  publishedAt: string | null;
  changelog: { items: string[] };
  android?: {
    applicationId: string;
    versionCode: number;
    minSdk: number;
    artifacts: ApkArtifact[];
  };
  /** iOS 没有安装产物：按渠道跳 App Store 或 TestFlight。 */
  ios?: IosUpdate;
  /** 鸿蒙没有应用内安装：只跳应用市场，链接由发布 JSON 提供。 */
  harmonyos?: { downloadUrl: string };
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(t('vx.badUpdateInfo'));
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(t('vx.missingTextFields'));
  return value;
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(t('vx.invalidNumber'));
  return value;
}
/** iOS 只接受官方商店或 TestFlight 邀请链接，其他域名一律拒绝。 */
function appleUrl(value: unknown, kind: IosChannel): string {
  const url = new URL(text(value));
  const host = kind === 'testflight' ? 'testflight.apple.com' : 'apps.apple.com';
  const pattern = kind === 'testflight' ? /^\/join\/[A-Za-z0-9]+$/ : /\/id\d+/;
  if (url.protocol !== 'https:' || url.hostname !== host || url.username || url.password || !pattern.test(url.pathname)) {
    throw new Error(kind === 'testflight' ? t('vx.badTestFlightUrl') : t('vx.badAppStoreUrl'));
  }
  return text(value);
}
export function versionCode(versionName: string): number {
  const match = /^([1-9]\d)\.([1-9]\d{2,3})\.([1-9]\d?)$/.exec(versionName);
  if (!match) throw new Error(t('vx.badVersionFormat'));
  const date = Number(match[2]);
  const year = 2000 + Number(match[1]);
  const month = Math.floor(date / 100);
  const day = date % 100;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) throw new Error(t('vx.badVersionDate'));
  return Number(match[1]) * 1000000 + month * 10000 + day * 100 + Number(match[3]);
}
function version(value: unknown): string { const result = text(value); versionCode(result); return result; }
function timestamp(value: unknown): string {
  const result = text(value);
  if (!Number.isFinite(Date.parse(result))) throw new Error(t('vx.badIndexTime'));
  return result;
}
function path(value: unknown): string {
  const result = text(value);
  if (result.split('/').some(part => !part || part === '.' || part === '..' || !/^[a-zA-Z0-9._-]+$/.test(part))) throw new Error(t('vx.pathOutsideDist'));
  return result;
}
export function releaseFileUrl(baseUrl: string, relativePath: string): string {
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:' || !base.hostname || base.username || base.password || base.search || base.hash || /\/release(?:-(?:android|ios|harmonyos))?\.json\/?$/.test(base.pathname)) throw new Error(t('vx.mustHttps'));
  // RN 自带 URL 会把相对路径追加到文件名之后，不支持 WHATWG 的目录解析。
  // 构建配置统一为目录；直接追加白名单路径，同时兼容缺少末尾斜杠的输入。
  return (baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`) + path(relativePath);
}
export function decodeRelease(value: unknown, expectedPlatform: UpdatePlatform): ReleaseIndex {
  const root = object(value);
  if (root.platform !== expectedPlatform) throw new Error(t('vx.platformMismatch'));
  let latest: LatestVersion | null = null;
  if (root.latest !== null) {
    const entry = object(root.latest);
    const current = version(entry.version);
    const code = integer(entry.versionCode);
    if (code !== versionCode(current)) throw new Error(t('vx.versionCodeMismatch'));
    latest = { version: current, versionCode: code };
  }
  const source = object(root.versions);
  const names = Object.keys(source).map(version).sort((a, b) => versionCode(b) - versionCode(a));
  if (names.length > 6 || (names.length === 6 && names[5] !== latest?.version)) throw new Error(t('vx.embeddedOutOfWindow'));
  const versions: Record<string, VersionInfo> = {};
  for (const name of names) versions[name] = decodeVersionInfo(source[name], name);
  if (latest) {
    const info = versions[latest.version];
    const platformReady =
      expectedPlatform === 'android' ? Boolean(info?.android)
      : expectedPlatform === 'ios' ? Boolean(info?.ios)
      : Boolean(info?.harmonyos);
    if (!info?.publishedAt || !platformReady) throw new Error(t('vx.missingLatest'));
  }
  return { platform: expectedPlatform, updatedAt: timestamp(root.updatedAt), latest, versions };
}
export function decodeVersionInfo(value: unknown, expectedVersion: string): VersionInfo {
  const root = object(value);
  if (version(root.version) !== expectedVersion) throw new Error(t('vx.detailsMismatch'));
  const changelog = object(root.changelog);
  if (!Array.isArray(changelog.items) || changelog.items.some(item => typeof item !== 'string' || !item.trim() || item.length > 4000)) throw new Error(t('vx.badChangelog'));
  const publishedAt = root.publishedAt === null ? null : timestamp(root.publishedAt);
  const result: VersionInfo = { version: expectedVersion, publishedAt, changelog: { items: changelog.items.map(text) } };
  if (root.android !== undefined) {
    const android = object(root.android);
    if (android.applicationId !== 'com.chaitin.monkeyai' || integer(android.versionCode) !== versionCode(expectedVersion) || !Array.isArray(android.artifacts) || !android.artifacts.length) throw new Error(t('vx.androidMismatch'));
    result.android = {
      applicationId: android.applicationId, versionCode: integer(android.versionCode), minSdk: integer(android.minSdk),
      artifacts: android.artifacts.map(data => {
        const artifact = object(data);
        const digest = text(artifact.sha256);
        const size = integer(artifact.size);
        if (!/^[a-f\d]{64}$/.test(digest) || size < 1 || size > 1024 ** 3) throw new Error(t('vx.badApkChecksum'));
        return { abi: text(artifact.abi), path: path(artifact.path), size, sha256: digest };
      }),
    };
  }
  if (root.ios !== undefined) {
    const ios = object(root.ios);
    const channel = ios.channel === undefined ? 'app-store' : ios.channel;
    if (channel !== 'app-store' && channel !== 'testflight') throw new Error(t('vx.badIosChannel'));
    const appStoreUrl = ios.appStoreUrl === undefined ? undefined : appleUrl(ios.appStoreUrl, 'app-store');
    const testFlightUrl = ios.testFlightUrl === undefined ? undefined : appleUrl(ios.testFlightUrl, 'testflight');
    if (channel === 'testflight' ? !testFlightUrl : !appStoreUrl) throw new Error(t('vx.missingIosUrl'));
    result.ios = {
      bundleId: text(ios.bundleId), channel,
      ...(appStoreUrl ? { appStoreUrl } : {}),
      ...(testFlightUrl ? { testFlightUrl } : {}),
    };
  }
  if (root.harmonyos !== undefined) {
    const harmonyos = object(root.harmonyos);
    const downloadUrl = text(harmonyos.downloadUrl);
    const url = new URL(downloadUrl);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw new Error(t('vx.badMarketUrl'));
    result.harmonyos = { downloadUrl };
  }
  return result;
}

/** 按渠道取实际跳转地址；校验已在 decodeVersionInfo 完成。 */
export function iosDownloadUrl(ios: IosUpdate): string {
  const url = ios.channel === 'testflight' ? ios.testFlightUrl : ios.appStoreUrl;
  if (!url) throw new Error(t('vx.missingIosUrl'));
  return url;
}

export function selectArtifact(info: VersionInfo, abis: string[], sdkVersion: number): ApkArtifact | null {
  if (!info.android || sdkVersion < info.android.minSdk) return null;
  for (const abi of abis) {
    const artifact = info.android.artifacts.find(item => item.abi === abi);
    if (artifact) return artifact;
  }
  return null;
}

/** 更新检查跟随当前登录服务器的 client_updates，未登录时使用构建内嵌目录；网络结果必须通过 protocol 的运行时校验。 */
import { useSyncExternalStore } from 'react';
import { AppState, DeviceEventEmitter, Linking, NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { APP_RELEASE_URL, APP_VERSION } from '../build';
import { uuidV4 } from '../lib/id';
import { readIOSAppVersionCode } from '../lib/ios-device-info';
import { logEvent } from '../log';
import { bytesBucket } from '../log/redact';
import { t } from '../i18n';
import {
  decodeRelease, iosDownloadUrl, releaseFileUrl, selectArtifact, versionCode,
  type ApkArtifact, type VersionInfo, type UpdatePlatform,
} from './protocol';
import { canDiscoverOfflineFeed, resolveUpdateSource, setUpdateServer as setSourceServer } from './source';

interface AndroidUpdater {
  version: string;
  versionCode: number;
  sdkVersion: number;
  abis: string[];
  fetchMetadata(url: string, etag: string): Promise<{ status: number; body: string; etag: string }>;
  download(options: { requestId: string; url: string; size: number; sha256: string; version: string; versionCode: number }): Promise<string>;
  cancelDownload(requestId: string): void;
  canInstall(): Promise<boolean>;
  installDownloaded(id: string): Promise<'permission' | 'installer'>;
}
const native: AndroidUpdater | undefined = NativeModules.MonkeyAppUpdate;
const platform: UpdatePlatform | null =
  Platform.OS === 'android' ? 'android'
  : Platform.OS === 'ios' ? 'ios'
  // RNOH 运行时返回 'harmony'，类型里没有，取成字符串比较。
  : String(Platform.OS) === 'harmony' ? 'harmonyos'
  : null;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const PROMPT_INTERVAL = 12 * 60 * 60 * 1000;
const STORAGE_KEY = 'mobile-ota-v1';

export interface UpdateState {
  enabled: boolean;
  checking: boolean;
  available: VersionInfo | null;
  upgradeNotes: VersionInfo[];
  artifact: ApkArtifact | null;
  downloading: boolean;
  progress: number;
  downloadedId: string | null;
  permissionPending: boolean;
  error: string | null;
  notice: string | null;
  lastCheckedAt: number;
}
let state: UpdateState = { enabled: Boolean(APP_RELEASE_URL && platform), checking: false, available: null, upgradeNotes: [], artifact: null, downloading: false, progress: 0, downloadedId: null, permissionPending: false, error: null, notice: null, lastCheckedAt: 0 };
const listeners = new Set<() => void>();
const cache = new Map<string, { etag: string; body: string }>();
let inFlight: Promise<VersionInfo | null> | null = null;
let activeDownload: string | null = null;
let lastPrompt: Record<string, number> = {};
let loaded = false;
let installedVersion = APP_VERSION;
let updateOperation: Promise<void> | null = null;
let releaseBase = APP_RELEASE_URL;
function set(patch: Partial<UpdateState>) { state = { ...state, ...patch }; listeners.forEach(listener => listener()); }
export function useAppUpdate(): UpdateState {
  return useSyncExternalStore(callback => { listeners.add(callback); return () => { listeners.delete(callback); }; }, () => state);
}
/** App 在 restore 和登录态变化时写入；设置页据此决定是否显示可用的检查入口。 */
export function setUpdateServer(url: string | null) {
  setSourceServer(url);
  set({
    enabled: Boolean(platform && (url || APP_RELEASE_URL)),
    ...(url ? {} : { available: null, upgradeNotes: [], artifact: null, downloadedId: null, permissionPending: false }),
  });
}
async function load() {
  if (loaded) return;
  loaded = true;
  try {
    const raw: unknown = JSON.parse((await AsyncStorage.getItem(STORAGE_KEY)) || '{}');
    if (raw && typeof raw === 'object' && 'lastCheckedAt' in raw && typeof raw.lastCheckedAt === 'number' && raw.lastCheckedAt <= Date.now()) set({ lastCheckedAt: raw.lastCheckedAt });
    if (raw && typeof raw === 'object' && 'lastPrompt' in raw && raw.lastPrompt && typeof raw.lastPrompt === 'object') {
      for (const [version, at] of Object.entries(raw.lastPrompt)) if (typeof at === 'number' && Number.isFinite(at)) lastPrompt[version] = at;
    }
  } catch { /* 缓存损坏不阻塞启动。 */ }
}
async function persist() { await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ lastCheckedAt: state.lastCheckedAt, lastPrompt })).catch(() => undefined); }

async function json(url: string): Promise<unknown> {
  const cached = cache.get(url);
  let result: { status: number; body: string; etag: string };
  if (Platform.OS === 'android') {
    if (!native) throw new Error(t('upd.missingModule'));
    result = await native.fetchMetadata(url, cached?.etag || '');
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(url, { signal: controller.signal, headers: { 'Cache-Control': 'no-cache', ...(cached?.etag ? { 'If-None-Match': cached.etag } : {}) } });
      if (response.url && response.url !== url) throw new Error(t('upd.noRedirect'));
      result = { status: response.status, etag: response.headers.get('etag') || '', body: response.status === 304 ? '' : await response.text() };
    } finally { clearTimeout(timer); }
  }
  if (result.status === 304 && cached) return JSON.parse(cached.body);
  if (result.status !== 200 || result.body.length > 4 * 1024 * 1024) throw new Error(t('upd.serviceUnavailable'));
  const value: unknown = JSON.parse(result.body);
  if (cache.size > 40) cache.clear();
  cache.set(url, { etag: result.etag, body: result.body });
  return value;
}
async function release(base: string) {
  if (!platform) throw new Error(t('upd.unsupported'));
  return decodeRelease(await json(releaseFileUrl(base, `release-${platform}.json`)), platform);
}

async function check(): Promise<VersionInfo | null> {
  if (!platform) throw new Error(t('upd.unsupported'));
  const source = await resolveUpdateSource();
  if (!source.base) {
    set({ enabled: canDiscoverOfflineFeed(), available: null, upgradeNotes: [], artifact: null, downloadedId: null, permissionPending: false, notice: t('upd.unsupported') });
    return null;
  }
  set({ enabled: true });
  // 离线实例里 iOS/鸿蒙只有商店信息，没有本地包；不把公网商店当成离线更新。
  if (source.mode === 'offline' && platform !== 'android') {
    set({ available: null, upgradeNotes: [], artifact: null, downloadedId: null, permissionPending: false, notice: t('upd.unsupported') });
    return null;
  }
  releaseBase = source.base;
  const index = await release(source.base);
  const latest = index.latest;
  const current = Platform.OS === 'android' && native ? native.versionCode : Platform.OS === 'ios' ? readIOSAppVersionCode() : versionCode(installedVersion);
  if (current === null) throw new Error(t('upd.noBundleVersion'));
  if (!latest || latest.versionCode <= current) {
    set({ available: null, upgradeNotes: [], artifact: null, notice: t('upd.latest'), downloadedId: null, permissionPending: false });
    return null;
  }
  const info = index.versions[latest.version];
  const artifact = Platform.OS === 'android' && native ? selectArtifact(info, native.abis, native.sdkVersion) : null;
  if (Platform.OS === 'android' && (!artifact || info.android?.versionCode !== latest.versionCode)) {
    set({ available: null, upgradeNotes: [], artifact: null, downloadedId: null, notice: t('upd.archUnsupported'), permissionPending: false });
    return null;
  }
  if (Platform.OS === 'ios' && !info.ios) throw new Error(t('upd.noIosInfo'));
  if (String(Platform.OS) === 'harmony' && !info.harmonyos) throw new Error(t('upd.noMarketInfo'));
  const upgradeNotes = [info];
  for (const version of Object.keys(index.versions).sort((a, b) => versionCode(b) - versionCode(a)).slice(0, 5)) {
    const code = versionCode(version);
    if (code > current && code < latest.versionCode) upgradeNotes.push(index.versions[version]);
  }
  const sameVersion = state.available?.version === info.version;
  set({ available: info, upgradeNotes, artifact, notice: null, ...(sameVersion ? {} : { downloadedId: null, permissionPending: false }) });
  return info;
}

export async function checkForUpdates(manual = false, force = false): Promise<VersionInfo | null> {
  await load();
  if (!state.enabled) return null;
  if (inFlight) return inFlight;
  if (!force && Date.now() - state.lastCheckedAt < (manual ? 30000 : CHECK_INTERVAL)) {
    if (manual) set({ notice: t('upd.checkedRecently') });
    return state.available;
  }
  set({ checking: true, error: null, notice: null });
  const startedAt = Date.now();
  inFlight = check().then(async info => {
    set({ lastCheckedAt: Date.now() });
    await persist();
    logEvent('update.check.result', 'info', {
      scope: 'update',
      ok: true,
      latest: info?.version,
      current: installedVersion,
      ms: Date.now() - startedAt,
    });
    return info;
  }).catch(error => {
    set({ error: error instanceof Error ? error.message : t('upd.checkFailed') });
    logEvent('update.check.result', 'warn', {
      scope: 'update',
      ok: false,
      manual,
      ms: Date.now() - startedAt,
      error,
    });
    if (manual) throw error;
    return null;
  }).finally(() => { set({ checking: false }); inFlight = null; });
  return inFlight;
}

export async function installDownloadedUpdate(): Promise<void> {
  if (!native || !state.downloadedId) return;
  // 安装动作前重新核验发布状态，避免使用已经撤回的缓存。
  const version = state.available?.version;
  const info = await check();
  if (!info || info.version !== version || !state.downloadedId) throw new Error(t('upd.targetChanged'));
  try {
    const result = await native.installDownloaded(state.downloadedId);
    logEvent('update.install.result', 'info', {
      scope: 'update',
      ok: true,
      permission: result === 'permission',
    });
    set({ permissionPending: result === 'permission', notice: result === 'permission' ? t('upd.permissionHint') : t('upd.openedInstaller') });
  } catch (error) {
    logEvent('update.install.result', 'error', { scope: 'update', ok: false, error });
    throw error;
  }
}

export function beginUpdate(): Promise<void> {
  if (updateOperation) return updateOperation;
  updateOperation = performUpdate().finally(() => { updateOperation = null; });
  return updateOperation;
}
async function performUpdate(): Promise<void> {
  if (state.downloading) return;
  set({ error: null, notice: null });
  const previousVersion = state.available?.version;
  const info = await check();
  if (!info || (previousVersion && info.version !== previousVersion))
    throw new Error(t('uiX.targetChanged'));
  if (Platform.OS === 'ios' && info.ios) { await Linking.openURL(iosDownloadUrl(info.ios)); return; }
  if (info.harmonyos) { await Linking.openURL(info.harmonyos.downloadUrl); return; }
  const artifact = state.artifact;
  if (!native || !artifact || !info.android)
    throw new Error(t('uiX.downloadUnsupported'));
  // 已下载好就直接拉起安装器；否则只下载，由用户再点一次「安装新版本」。
  if (state.downloadedId) { await installDownloadedUpdate(); return; }
  const requestId = uuidV4();
  activeDownload = requestId;
  set({ downloading: true, progress: 0 });
  const progress = DeviceEventEmitter.addListener('MonkeyAppUpdateProgress', (event: { requestId: string; received: number; total: number }) => {
    if (event.requestId === requestId && Number.isFinite(event.received) && event.total > 0) set({ progress: Math.min(1, event.received / event.total) });
  });
  const downloadStartedAt = Date.now();
  try {
    const id = await native.download({ requestId, url: releaseFileUrl(releaseBase, artifact.path), size: artifact.size, sha256: artifact.sha256, version: info.version, versionCode: info.android.versionCode });
    logEvent('update.download.result', 'info', {
      scope: 'update',
      ok: true,
      version: info.version,
      bytes_bucket: bytesBucket(artifact.size),
      ms: Date.now() - downloadStartedAt,
    });
    // 只落盘，不自动拉起安装器：提示里下载完成后由用户点「安装新版本」。
    set({ downloadedId: id, progress: 1, notice: t('upd.downloaded') });
  } catch (error) {
    logEvent('update.download.result', 'warn', {
      scope: 'update',
      ok: false,
      version: info.version,
      bytes_bucket: bytesBucket(artifact.size),
      ms: Date.now() - downloadStartedAt,
      error,
    });
    set({ error: error instanceof Error ? error.message : t('upd.updateFailed') });
    throw error;
  } finally { progress.remove(); activeDownload = null; set({ downloading: false }); }
}
export function cancelUpdateDownload() { if (activeDownload && native) native.cancelDownload(activeDownload); }

/** AppShell 首屏就绪后注册；自动失败静默，手动页保留可见错误。 */
export function startAutomaticUpdates(onPrompt: (info: VersionInfo) => boolean | void, actualVersion?: string): () => void {
  installedVersion = actualVersion || APP_VERSION;
  let disposed = false;
  const run = async (force = false) => {
    if (state.permissionPending && native && await native.canInstall()) {
      await installDownloadedUpdate().catch(error => set({ error: error instanceof Error ? error.message : t('upd.cannotOpenInstaller') }));
      return;
    }
    const info = await checkForUpdates(false, force);
    if (disposed || AppState.currentState !== 'active' || !info || state.downloading || Date.now() - (lastPrompt[info.version] || 0) < PROMPT_INTERVAL) return;
    // 展示交给应用的统一 sheet；其他弹层占用时返回 false，不消耗提示额度。
    if (onPrompt(info) === false) return;
    lastPrompt[info.version] = Date.now();
    await persist();
  };
  run(true).catch(() => undefined);
  const subscription = AppState.addEventListener('change', value => { if (value === 'active') run().catch(() => undefined); });
  return () => { disposed = true; subscription.remove(); };
}

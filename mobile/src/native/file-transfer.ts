/**
 * [INPUT]: 依赖原生的 MonkeyFileTransfer 模块，三端各一份：
 *          Android android/app/.../FileTransferModule.kt，
 *          鸿蒙 harmony/entry/src/main/ets/filetransfer/MonkeyFileTransferTurboModule.ets，
 *          iOS ios/MonkeyFileTransfer/MonkeyFileTransfer.swift（本地 pod）。
 * [OUTPUT]: 提供系统文件选择、SHA-256 与分块 PUT 三个能力，以及上传进度事件。
 * [POS]: 上传链路的平台边界；上层的 uploads 编排只调这里，不碰 NativeModules。
 * [PROTOCOL]: 字节走 HTTP PUT {httpBase}uploads/{uploadId}，header 为
 *             Authorization / Upload-Session-ID / Upload-Offset；见调研文档 §8.8.2。
 */

import { DeviceEventEmitter, NativeEventEmitter, NativeModules, Platform } from 'react-native';

import { logEvent } from '../log';
import { bytesBucket } from '../log/redact';
import { t } from '../i18n';

/** 与 runtime upload.MaxFileBytes 一致；超出时本地就拦，别等传完才报错。 */
export const MAX_UPLOAD_FILE_BYTES = 64 * 1024 * 1024;
/** 与 runtime upload.MaxChunkBytes 一致；单块上限 1 MiB。 */
export const MAX_UPLOAD_CHUNK_BYTES = 1024 * 1024;
/** 手机网络下 512 KiB 一块：进度足够细，又不至于把请求数拉得太高。 */
export const DEFAULT_UPLOAD_CHUNK_BYTES = 512 * 1024;

export interface PickedFile {
  /** 系统文档选择器给出的 content:// 地址 */
  uri: string;
  name: string;
  size: number;
}

export interface UploadProgress {
  uploadId: string;
  sent: number;
  total: number;
}

export interface UploadChunkOptions {
  uri: string;
  /** 完整的上传数据面地址：{httpBase}uploads/{uploadId} */
  url: string;
  ticket: string;
  sessionId: string;
  uploadId: string;
  size: number;
  /** 服务端已接收的字节数；断点续传从这里继续 */
  offset: number;
  chunkBytes?: number;
}

/** 原生上传失败。code 与 error-text 的 upload_* 码表对应。 */
export class FileTransferError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
    this.name = 'FileTransferError';
  }
}

/** 本地文件缓存的类目；与原生侧目录一一对应。 */
export type CacheCategory =
  | 'images'   // 远程图片副本（内容寻址）
  | 'opened'   // 「打开」用的临时副本
  | 'logs'     // 运行日志
  | 'crashes'  // 崩溃日志
  | 'updates'  // 已下载的更新包
  | 'avatars'; // 头像副本

/** 一类缓存的占用量。 */
export interface CacheCategoryUsage {
  category: CacheCategory;
  bytes: number;
  /** 该目录下的文件数；清理前告诉用户会删掉多少东西 */
  files: number;
}

export interface CacheUsage {
  categories: CacheCategoryUsage[];
  /** 所有类目之和 */
  total: number;
  /** 有目录读不到，界面据此显示「≥」 */
  partial: boolean;
}

interface NativeFileTransfer {
  /**
   * 下载到用户选定的保存位置。
   *
   * `authorization` 是远程模式下的设备票据（`Bearer <ticket>`）；本地 runtime
   * 的签名链接不需要它，传空字符串。三端都只把它放进请求头，不参与其他逻辑。
   */
  downloadDocument(name: string, url: string, transferId: string, authorization: string): Promise<SavedDocument | null>;
  /**
   * 下载到缓存并返回可直接交给 <Image> 的地址。
   *
   * 远程图片不能靠 <Image source={{uri, headers}}>：跨请求认证头在各端
   * Image 实现里支持不一，失败时只表现成空白。走这条下载路径后 <Image>
   * 只读本地文件，三端一致。
   */
  cacheRemoteImage(name: string, url: string, transferId: string, authorization: string, cacheKey: string): Promise<string>;
  /**
   * 把文件下到应用缓存目录，再用系统里能处理它的应用打开。
   *
   * 与 downloadDocument 的区别：不弹保存位置选择器，用户点「打开」就该直接
   * 看到内容。失败时 reject，缓存副本由原生按 TTL 自行清理。
   */
  openRemoteDocument(name: string, url: string, transferId: string, authorization: string): Promise<void>;
  documentAction(uri:string,share:boolean):Promise<void>;
  /**
   * 按类目统计本地文件缓存占用。
   *
   * 与会话正文归档（AsyncStorage）分开：那边由 accountArchiveUsage 统计，
   * 这边只算文件系统里的副本。
   */
  cacheUsage(): Promise<CacheUsage>;
  /** 删除指定类目的缓存文件；传空数组表示全部。 */
  clearCache(categories: CacheCategory[]): Promise<void>;
  /** iOS data-container root for this launch; it can change on app updates. */
  documentsDirectory?: string;
  waitForAttachmentSheetDismissal?(): Promise<void>;
  pick(): Promise<PickedFile | null>;
  /** 相册选图；返回的是已复制到应用私有目录的 file:// 路径。 */
  pickImage(): Promise<PickedFile | null>;
  digest(uri: string): Promise<string>;
  upload(
    options: NativeUploadOptions,
  ): Promise<{ offset: number; total: number }>;
}

/**
 * 原生侧认的字段名。
 *
 * 原生模块（FileTransferModule.kt）里读的是 `token`，而 JS 这边这份参数叫
 * `ticket`。之前直接把 UploadChunkOptions 原样丢过去，原生拿到的 `token`
 * 是 null，一路 reject "invalid_upload_request / 缺少上传参数"——
 * 上层又把非 ApiError 的错误码统一压成 upload_transfer_failed，
 * 于是所有附件上传都只显示「上传中断」。
 *
 * 名字对齐在边界这一层做：调用方继续用 `ticket`（它确实是票据），
 * 原生侧继续保持 `token`（它确实是 Bearer token），映射只此一处。
 */
type NativeUploadOptions = UploadChunkOptions & { token: string };

function native(): NativeFileTransfer | null {
  const module = NativeModules.MonkeyFileTransfer as
    | NativeFileTransfer
    | undefined;
  return module && typeof module.pick === 'function' ? module : null;
}

/**
 * 哪些平台有原生实现。
 *
 * 判据是「平台 + 模块存在」两者都满足：模块没注册上时（比如鸿蒙侧
 * Package 漏配、iOS 忘了 pod install）也要如实报告不支持，
 * 界面据此把附件入口藏起来并给一句说明，而不是让用户点了按钮才看到报错。
 *
 * `Platform.OS` 的类型是联合类型，没有 'harmony'，所以取成字符串比较。
 */
export function fileTransferSupported(): boolean {
  return isSupportedPlatform() && native() !== null;
}

/** 三端都有实现；新增平台时改这里一处即可。 */
function isSupportedPlatform(): boolean {
  const os = String(Platform.OS);
  return os === 'android' || os === 'ios' || os === 'harmony';
}

export function required(): NativeFileTransfer {
  const module = native();
  if (!isSupportedPlatform() || !module) {
    throw new FileTransferError(
      'uploads_unavailable',
      t('c5.noAttachmentSupport'),
    );
  }
  return module;
}

/** 仅在选定保存位置后开始报告进度；取消选择返回 false。 */
export interface SavedDocument {uri:string;path:string}
export const documentAction=(uri:string,share:boolean)=>required().documentAction(uri,share);

/** 下载进度事件的订阅；两个下载入口（保存 / 打开）共用同一条事件。 */
function subscribeProgress(id: string, progress: (received: number, total: number, phase: 'download'|'saving') => void) {
  const emitter = Platform.OS === 'ios' ? new NativeEventEmitter(NativeModules.MonkeyFileTransfer) : DeviceEventEmitter;
  return emitter.addListener('MonkeyDocumentProgress', event => { if (event.id === id) progress(event.received, event.total, event.phase === 'saving' ? 'saving' : 'download'); });
}

function assertRemote(name: string, url: string): void {
  if (!/^https?:\/\//i.test(url) || !name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) throw new Error('invalid_file');
}

export async function downloadDocument(name: string, url: string, id: string, progress: (received: number, total: number,phase:'download'|'saving') => void, authorization = ''): Promise<SavedDocument|null> {
  assertRemote(name, url);
  const sub = subscribeProgress(id, progress);
  try { return await required().downloadDocument(name, url, id, authorization); } finally { sub.remove(); }
}

/**
 * 下载到缓存目录后直接交给外部应用打开。
 *
 * 不弹保存位置选择器：用户点「打开」是想立刻看到内容，多一次选目录只是阻碍。
 * 缓存副本由原生侧按 TTL 清理，不需要用户关心它存在哪。
 */
export async function openRemoteDocument(name: string, url: string, id: string, progress: (received: number, total: number) => void, authorization = ''): Promise<void> {
  assertRemote(name, url);
  const sub = subscribeProgress(id, progress);
  try { await required().openRemoteDocument(name, url, id, authorization); } finally { sub.remove(); }
}

/**
 * 把远程图片下到本地缓存，返回本地 URI。
 *
 * `cacheKey` 是内容寻址的键（见 lib/file-cache）：同一份文件再次请求时原生
 * 直接返回已有副本，不再走网络。键里含大小与修改时间，文件一改键就变，
 * 不会拿旧内容冒充新版。
 *
 * 传空串表示这次不缓存 —— 服务端没给大小/时间时只能这样，退化成每次都下载。
 */
export async function cacheRemoteImage(name: string, url: string, id: string, progress: (received: number, total: number) => void, authorization = '', cacheKey = ''): Promise<string> {
  assertRemote(name, url);
  const sub = subscribeProgress(id, progress);
  try { return await required().cacheRemoteImage(name, url, id, authorization, cacheKey); } finally { sub.remove(); }
}

export async function pickFile(): Promise<PickedFile | null> {
  return reportPick('file', async () => normalizePick(await required().pick(), 'file'));
}

export async function waitForAttachmentSheetDismissal(): Promise<void> {
  if (Platform.OS === 'ios') await required().waitForAttachmentSheetDismissal?.();
}

/**
 * 记录一次选择结果。
 *
 * 失败（无权限、选择器不可用）时界面往往只是「没反应」，
 * 没有这条日志就分不清是用户取消还是原生报错。
 */
async function reportPick(
  source: 'file' | 'image',
  run: () => Promise<PickedFile | null>,
): Promise<PickedFile | null> {
  const startedAt = Date.now();
  try {
    const picked = await run();
    logEvent('file.pick.result', 'info', {
      scope: 'file-transfer',
      source,
      kind: picked ? 'picked' : 'cancelled',
      bytes_bucket: picked ? bytesBucket(picked.size) : undefined,
      ms: Date.now() - startedAt,
    });
    return picked;
  } catch (error) {
    logEvent('file.pick.result', 'warn', {
      scope: 'file-transfer',
      source,
      kind: 'failed',
      ms: Date.now() - startedAt,
      error,
    });
    throw error;
  }
}

/**
 * 打开相册选一张图片；用户取消时返回 null。
 *
 * 与 pickFile 的区别只在选择器：一个是文档（Files / 文件管理），
 * 一个是相册。返回的 uri 已经**复制进应用私有目录**——相册授权是临时的、
 * 也可能原图被用户删掉，头像这类需要长期显示的场景不能直接存相册路径。
 *
 * 角色头像、对话背景和从相册添加的图片附件共用此入口。
 */
export async function pickImage(): Promise<PickedFile | null> {
  return reportPick('image', async () => normalizePick(await required().pickImage(), 'image'));
}

/** Rebase copied iOS photos after a data-container relocation, including old saved URIs. */
export function resolvePrivateImageUri(uri: string | null): string | null {
  if (!uri || Platform.OS !== 'ios') return uri;
  const documents = native()?.documentsDirectory;
  // Only our own copied photos have this layout; leave other file/remote URIs alone.
  const photo =
    /^file:\/\/.*\/Containers\/Data\/Application\/[^/]+\/Documents\/avatars\/([^/]+)$/.exec(
      uri,
    );
  if (!documents || !photo || /^(?:\.|%2e){1,2}$/i.test(photo[1])) return uri;
  return `${documents.replace(/\/+$/, '')}/avatars/${photo[1]}`;
}

/** 两个选择器的返回形状相同，校验与兜底只写一次。 */
function normalizePick(
  picked: PickedFile | null,
  fallbackName: string,
): PickedFile | null {
  if (!picked) return null;
  if (!picked.uri || !Number.isFinite(picked.size) || picked.size < 0) {
    throw new FileTransferError('upload_source_unavailable', t('c5.fileUnreadable'));
  }
  return {
    uri: picked.uri,
    name: picked.name || fallbackName,
    size: picked.size,
  };
}

/** 流式摘要；create 上传槽位前必须拿到。 */
export async function digestFile(uri: string): Promise<string> {
  const value = await required().digest(uri);
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw new FileTransferError(
      'upload_source_unavailable',
      t('c5.digestFailed'),
    );
  }
  return value;
}

/**
 * 从 offset 开始分块上传到 size。
 *
 * 原生一次传完整个文件，进度通过 MonkeyFileUploadProgress 事件回报；
 * 事件里带 uploadId，多个附件排队时也能对上号。
 */
export async function uploadFile(
  options: UploadChunkOptions,
  onProgress?: (event: UploadProgress) => void,
): Promise<{ offset: number; total: number }> {
  const module = required();
  const uploadId = options.uploadId;
  const subscription = onProgress
    ? DeviceEventEmitter.addListener(
        'MonkeyFileUploadProgress',
        (event: UploadProgress) => {
          if (event?.uploadId === uploadId) onProgress(event);
        },
      )
    : null;
  try {
    return await module.upload({
      ...options,
      token: options.ticket,
      chunkBytes: options.chunkBytes ?? DEFAULT_UPLOAD_CHUNK_BYTES,
    });
  } finally {
    subscription?.remove();
  }
}

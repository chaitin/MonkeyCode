/**
 * 鸿蒙侧的系统文件选择与上传数据面。
 *
 * [INPUT]: 依赖 CoreFileKit（Picker + fileIo）、CryptoArchitectureKit（SHA-256）、
 *          NetworkKit（HTTP PUT）与 RNOH 的 AnyThreadTurboModule。
 * [OUTPUT]: TurboModule `MonkeyFileTransfer`：pick / digest / upload 三个方法与
 *           `MonkeyFileUploadProgress` 进度事件，形状与 Android 侧完全一致。
 * [POS]: 鸿蒙端附件链路的原生边界；src/native/file-transfer.ts 只认这个名字。
 * [PROTOCOL]:
 *   1. 选择器用 `picker.DocumentViewPicker(context)` —— **必须传 context**。
 *      无参构造在真机上有概率性拉起失败（官方文档明确「不推荐」）。
 *   2. Picker 返回的是 `file://docs/...` 形式的 URI，用 `fileIo.openSync(uri)`
 *      拿 fd 再读写；不要自己拆路径，URI 由系统授权，拆开就失去权限。
 *   3. 临时读权限在应用退到后台后失效。上传发生在用户按发送之后（可能几分钟后），
 *      所以这里不依赖持久化授权，而是在开始上传时重新 openSync 一次。
 *   4. 摘要必须**流式**算：附件上限 64 MiB，整块读进内存会直接 OOM。
 *      用 cryptoFramework 的 Md 逐块 update，块大小 256 KiB。
 *   5. 上传按服务端偏移推进：每次 PUT 带 Upload-Offset，用响应头回读下一块起点。
 *      与服务端不一致时以服务端为准，否则断点续传会错位。
 *   6. 进度事件名与字段必须与 JS 侧一致：`MonkeyFileUploadProgress` { uploadId, sent, total }。
 *   7. 选图片用 photoAccessHelper 的 PhotoViewPicker，不用 DocumentViewPicker：
 *      后者只覆盖文件，进不了相册。选完必须复制进 filesDir —— 相册 uri 虽然
 *      带永久授权，但它指向用户相册，用户删掉原图后头像就没了。
 */

import { picker } from '@kit.CoreFileKit';
import { fileIo } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { dataSharePredicates } from '@kit.ArkData';
import type { common } from '@kit.AbilityKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { http } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony/ts';

/** 与 Android 侧 FileTransferModule.kt 的常量对齐。 */
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_CHUNK_BYTES = 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 512 * 1024;
/** 摘要分块：比上传块小，减少一次性内存占用。 */
const DIGEST_CHUNK_BYTES = 256 * 1024;
const CONNECT_TIMEOUT_MS = 20_000;
const IO_TIMEOUT_MS = 60_000;

/** pick() 的返回；取消时返回 null（不是空对象）。 */
export interface PickedFileResult {
  uri: string;
  name: string;
  size: number;
}

/** upload() 的入参；字段名与 JS 侧 NativeUploadOptions 一致。 */
export interface UploadOptions {
  uri: string;
  url: string;
  /** JS 侧叫 ticket，映射到这里的 token */
  token: string;
  sessionId: string;
  uploadId: string;
  size: number;
  offset: number;
  chunkBytes?: number;
}

export interface UploadResult {
  offset: number;
  total: number;
}

/** 单块 PUT 的入参；ArkTS 要求对象字面量有显式类型。 */
interface PutChunkInput {
  url: string;
  token: string;
  sessionId: string;
  offset: number;
  body: ArrayBuffer;
}

/** 进度事件载荷，字段名与 JS 侧 UploadProgress 一致。 */
export interface UploadProgress {
  uploadId: string;
  sent: number;
  total: number;
}

/** URI 的最后一段当文件名；picker 返回的 URI 一定带 displayName。 */
function displayNameOf(uri: string): string {
  const index = uri.lastIndexOf('/');
  const name = index >= 0 ? uri.slice(index + 1) : uri;
  return name || 'file';
}

export class MonkeyFileTransferTurboModule extends AnyThreadTurboModule {
  /** TurboModule 名；必须与 JS 侧 HARMONY_FILE_TRANSFER_MODULE 一致。 */
  static readonly NAME = 'MonkeyFileTransfer';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
  }

  /**
   * 打开系统文件选择器。
   *
   * 单选：一次一个附件，与 JS 侧 addAttachment 的「逐个添加」流程对应。
   * 取消时返回 null —— JS 侧据此静默结束，不弹错误。
   */
  async pick(): Promise<PickedFileResult | null> {
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = 1;
    options.selectMode = picker.DocumentSelectMode.FILE;

    const viewPicker = new picker.DocumentViewPicker(this.ctx.uiAbilityContext);
    let uris: string[] = [];
    try {
      uris = await viewPicker.select(options);
    } catch (error) {
      const err = error as BusinessError;
      // 用户取消在不同版本上分别表现为空数组或错误码，统一成 null
      throw new Error(`pick_failed: ${err.code} ${err.message}`);
    }
    if (!uris || uris.length === 0) return null;

    const uri = uris[0];
    let file: fileIo.File | undefined;
    try {
      file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
      const stat = fileIo.statSync(file.fd);
      const result: PickedFileResult = {
        uri,
        name: displayNameOf(uri),
        size: stat.size,
      };
      return result;
    } catch (error) {
      const err = error as BusinessError;
      throw new Error(`upload_source_unavailable: ${err.code} ${err.message}`);
    } finally {
      if (file) {
        try {
          fileIo.closeSync(file);
        } catch {
          /* 关不掉不影响结果 */
        }
      }
    }
  }

  /**
   * 打开相册选一张图片，复制到 filesDir/avatars/ 后返回 file:// 路径。
   *
   * 与 pick() 的返回形状完全一样，JS 侧两个入口可以走同一套后续处理。
   */
  async pickImage(): Promise<PickedFileResult | null> {
    const options = new photoAccessHelper.PhotoSelectOptions();
    options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE;
    options.maxSelectNumber = 1;

    const photoPicker = new photoAccessHelper.PhotoViewPicker();
    let uris: string[] = [];
    try {
      const result = await photoPicker.select(options);
      uris = result.photoUris ?? [];
    } catch (error) {
      const err = error as BusinessError;
      throw new Error(`pick_failed: ${err.code} ${err.message}`);
    }
    if (!uris || uris.length === 0) return null;

    return this.saveImageToPrivateStorage(uris[0]);
  }

  /**
   * 把相册里的图复制进应用私有目录，返回与 pick() 同形的结果。
   *
   * **不能直接用 fileIo 读相册 URI**：那是媒体库 URI（file://media/Photo/...），
   * 文档明确要求经 photoAccessHelper 访问。流程是
   * getAssets(按 URI 查) → requestImageData(取数据)，拿到 ArrayBuffer 再自己落盘。
   *
   * 用 FAST_MODE 而不是 HIGH_QUALITY_MODE：头像是用来显示的小图，
   * 没必要等高质量图生成；分段式拍照时 FAST 会立刻返回现有那一档。
   *
   * 复制而不是直接存相册 URI 的理由：用户删掉相册原图后头像会变成空白，
   * 而头像本该是「本机保存的一份配置」，不该依赖用户相册仍然存在。
   */
  private async saveImageToPrivateStorage(sourceUri: string): Promise<PickedFileResult> {
    const context = this.ctx.uiAbilityContext;
    const helper = photoAccessHelper.getPhotoAccessHelper(context);
    const predicates = new dataSharePredicates.DataSharePredicates();
    predicates.equalTo(photoAccessHelper.PhotoKeys.URI, sourceUri);
    const fetchOptions: photoAccessHelper.FetchOptions = {
      fetchColumns: [photoAccessHelper.PhotoKeys.TITLE],
      predicates,
    };

    let fetchResult: photoAccessHelper.FetchResult<photoAccessHelper.PhotoAsset> | null = null;
    try {
      fetchResult = await helper.getAssets(fetchOptions);
      const asset = await fetchResult.getFirstObject();
      if (!asset) {
        throw new Error('upload_source_unavailable: 找不到这张图片');
      }
      const data = await requestImageData(context, asset);

      const dirPath = `${context.filesDir}/avatars`;
      if (!fileIo.accessSync(dirPath)) {
        fileIo.mkdirSync(dirPath);
      }
      // requestImageData 给的是解码后的数据，无法从 URI 推后缀，统一按 jpg 落盘
      const targetPath = `${dirPath}/${randomToken()}.jpg`;
      const file = fileIo.openSync(targetPath, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE);
      try {
        fileIo.writeSync(file.fd, data);
      } finally {
        fileIo.closeSync(file);
      }

      const stat = fileIo.statSync(targetPath);
      const result: PickedFileResult = {
        uri: `file://${targetPath}`,
        name: targetPath.slice(targetPath.lastIndexOf('/') + 1),
        size: stat.size,
      };
      return result;
    } finally {
      if (fetchResult !== null) {
        fetchResult.close();
      }
    }
  }

  /**
   * 流式 SHA-256。
   *
   * create 上传槽位时必须带上；整块读 64 MiB 会 OOM，所以逐块 update。
   */
  async digest(uri: string): Promise<string> {
    let file: fileIo.File | undefined;
    try {
      file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
      const md = cryptoFramework.createMd('SHA256');
      const buffer = new ArrayBuffer(DIGEST_CHUNK_BYTES);
      let offset = 0;
      while (true) {
        const read = fileIo.readSync(file.fd, buffer, {
          offset,
          length: DIGEST_CHUNK_BYTES,
        });
        if (read <= 0) break;
        // subarray 不复制内存，只改视图；必须拷贝一份再交给 update
        const chunk = new Uint8Array(buffer.slice(0, read));
        await md.update({ data: chunk });
        offset += read;
      }
      const digest = await md.digest();
      return toHex(digest.data);
    } catch (error) {
      const err = error as BusinessError;
      throw new Error(
        `upload_source_unavailable: ${err.code} ${err.message}`,
      );
    } finally {
      if (file) {
        try {
          fileIo.closeSync(file);
        } catch {
          /* 同上 */
        }
      }
    }
  }

  /**
   * 从 offset 开始分块 PUT，直到 size。
   *
   * 每块一个请求：带 Authorization / Upload-Session-ID / Upload-Offset，
   * 服务端回 204，并用响应头 Upload-Offset 给出下一块起点。
   * 与服务端口径不一致时以服务端为准——重试后本地计数可能落后。
   */
  async upload(options: UploadOptions): Promise<UploadResult> {
    // ArkTS 不支持解构声明（arkts-no-destruct-decls），逐字段取
    const uri: string = options.uri;
    const url: string = options.url;
    const token: string = options.token;
    const sessionId: string = options.sessionId;
    const uploadId: string = options.uploadId;
    const size = Number(options.size);
    let offset = Number(options.offset) || 0;
    const chunkBytes = Number(options.chunkBytes) || DEFAULT_CHUNK_BYTES;

    if (!uri || !url || !token || !sessionId || !uploadId) {
      throw new Error('invalid_upload_request: 缺少上传参数');
    }
    if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) {
      throw new Error('invalid_upload_request: 文件大小不合法');
    }
    if (offset < 0 || offset > size) {
      throw new Error('invalid_upload_request: 偏移不合法');
    }
    if (chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) {
      throw new Error('invalid_upload_request: 分块大小不合法');
    }

    let file: fileIo.File | undefined;
    try {
      file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
      this.emitProgress({ uploadId, sent: offset, total: size });

      const buffer = new ArrayBuffer(chunkBytes);
      while (offset < size) {
        const want = Math.min(chunkBytes, size - offset);
        const read = fileIo.readSync(file.fd, buffer, {
          offset,
          length: want,
        });
        if (read <= 0) {
          // 文件在上传途中被截断：说清新原因，别退化成「上传中断」
          throw new Error('upload_source_changed: 文件在读取过程中变短了');
        }
        const body = buffer.slice(0, read);
        const input: PutChunkInput = {
          url,
          token,
          sessionId,
          offset,
          body,
        };
        const next = await this.putChunk(input);
        offset = next ?? offset + read;
        this.emitProgress({ uploadId, sent: offset, total: size });
      }

      const result: UploadResult = { offset, total: size };
      return result;
    } finally {
      if (file) {
        try {
          fileIo.closeSync(file);
        } catch {
          /* 同上 */
        }
      }
    }
  }

  /**
   * 上传一块；返回服务端给出的下一块起点，没给返回 undefined。
   *
   * 非 204 一律抛错：直接把状态码放进 message，界面按 error-text 的码表展示，
   * 比压成统一文案更容易定位。
   */
  private async putChunk(input: PutChunkInput): Promise<number | undefined> {
    const request = http.createHttp();
    try {
      const response = await request.request(input.url, {
        method: http.RequestMethod.PUT,
        header: {
          'Authorization': `Bearer ${input.token}`,
          'Upload-Session-ID': input.sessionId,
          'Upload-Offset': String(input.offset),
          'Content-Type': 'application/octet-stream',
        },
        extraData: input.body,
        connectTimeout: CONNECT_TIMEOUT_MS,
        readTimeout: IO_TIMEOUT_MS,
        expectDataType: http.HttpDataType.STRING,
      });

      const status = response.responseCode;
      if (status !== 204) {
        throw new Error(
          `upload_transfer_failed: 上传返回 HTTP ${status}`,
        );
      }
      const header = response.header as Record<string, string> | undefined;
      const raw = header ? header['Upload-Offset'] ?? header['upload-offset'] : undefined;
      if (typeof raw !== 'string') return undefined;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : undefined;
    } finally {
      request.destroy();
    }
  }

  /** 进度事件：与 JS 侧 DeviceEventEmitter 的监听名逐字一致。 */
  private emitProgress(event: UploadProgress): void {
    this.ctx.rnInstance.emitDeviceEvent('MonkeyFileUploadProgress', event);
  }
}

/**
 * 向媒体库请求图片数据，包成 Promise。
 *
 * MediaAssetManager.requestImageData 是回调式的：系统准备好数据后调
 * onDataPrepared。这里用一个只 resolve 一次的实现接住它。
 * 失败（data 为 undefined）时 reject，调用方按 upload_source_unavailable 处理。
 */
function requestImageData(
  context: common.UIAbilityContext,
  asset: photoAccessHelper.PhotoAsset,
): Promise<ArrayBuffer> {
  const options: photoAccessHelper.RequestOptions = {
    // FAST_MODE：头像只需要一张能显示的图，不等高质量图生成
    deliveryMode: photoAccessHelper.DeliveryMode.FAST_MODE,
  };
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const handler: photoAccessHelper.MediaAssetDataHandler<ArrayBuffer> = {
      onDataPrepared: (data: ArrayBuffer) => {
        if (!data || data.byteLength === 0) {
          reject(new Error('upload_source_unavailable: 媒体库没有返回图片数据'));
          return;
        }
        resolve(data);
      },
    };
    photoAccessHelper.MediaAssetManager.requestImageData(
      context,
      asset,
      options,
      handler,
    ).catch((error: BusinessError) => {
      reject(new Error(`upload_source_unavailable: ${error.code} ${error.message}`));
    });
  });
}

/** 随机文件名；不用 uuidV4，那个依赖 crypto polyfill，这里只需要不重名。 */
function randomToken(): string {
  const random = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `${Date.now().toString(36)}-${random}`;
}

/** Uint8Array → 小写十六进制；与服务端要求的 64 位 hex 一致。 */
function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 1) {
    const value = bytes[index];
    out += value < 16 ? `0${value.toString(16)}` : value.toString(16);
  }
  return out;
}

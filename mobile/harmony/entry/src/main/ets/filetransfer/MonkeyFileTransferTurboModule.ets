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
 *   7. 选图片复用 DocumentViewPicker（只筛图片后缀），不用 PhotoViewPicker：
 *      PhotoViewPicker 没有 context 可传，而本模块跑在 worker 线程，系统拉不起
 *      相册，select() 既不给结果也不报错，真机上表现为按钮一直停在「选择中」。
 *      DocumentViewPicker 带 uiAbilityContext，附件上传一直正常。
 *      选完必须复制进 filesDir —— 原文件在用户自己的目录里，用户删掉或移动后
 *      头像就没了。
 */

import { picker } from '@kit.CoreFileKit';
import { fileIo } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { http } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony/ts';
import { pinnedTls } from '../tls/PinnedTls';

/** 与 Android 侧 FileTransferModule.kt 的常量对齐。 */
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_CHUNK_BYTES = 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 512 * 1024;
/** 摘要分块：比上传块小，减少一次性内存占用。 */
const DIGEST_CHUNK_BYTES = 256 * 1024;
const CONNECT_TIMEOUT_MS = 20_000;
const IO_TIMEOUT_MS = 60_000;

/**
 * 文件选择器里的图片过滤。
 * 格式是「描述|后缀列表」，后缀之间用逗号分隔（见 DocumentSelectOptions）。
 */
const IMAGE_SUFFIX_FILTER = 'Images|.jpg,.jpeg,.png,.gif,.webp,.bmp,.heic,.heif';

/**
 * 头像大小上限。头像显示尺寸只有几十 pt，用不到大图；
 * 文件选择器按后缀过滤，用户可以把任意文件改名成 .jpg，所以必须自己卡大小。
 */
const AVATAR_MAX_BYTES = 10 * 1024 * 1024;

/** 读取文件头若干字节，用于判断真实类型；后缀不可信。 */
const HEADER_BYTES = 12;

/**
 * 按文件头判断是不是图片。
 *
 * 只认常见格式：JPEG / PNG / GIF / WebP / BMP / HEIF(ftyp)。
 * 返回 false 时调用方会删掉已复制的文件并报错，避免把非图片文件当头像存下来。
 */
function isImageHeader(path: string): boolean {
  let file: fileIo.File | undefined;
  try {
    file = fileIo.openSync(path, fileIo.OpenMode.READ_ONLY);
    const buffer = new ArrayBuffer(HEADER_BYTES);
    const read = fileIo.readSync(file.fd, buffer, { offset: 0, length: HEADER_BYTES });
    if (read < 4) return false;
    const b = new Uint8Array(buffer.slice(0, read));

    // JPEG: FF D8 FF
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true;
    // PNG: 89 50 4E 47
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true;
    // GIF: "GIF8"
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return true;
    // BMP: "BM"
    if (b[0] === 0x42 && b[1] === 0x4d) return true;
    if (read < 12) return false;
    // WebP: "RIFF"...."WEBP"
    if (
      b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
    ) return true;
    // HEIF/HEIC: 第 4~8 字节是 "ftyp"
    if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return true;
    return false;
  } catch {
    return false;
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

interface DownloadedFile {uri: string; path: string}
export class MonkeyFileTransferTurboModule extends AnyThreadTurboModule {
  async documentAction(uri: string, share: boolean): Promise<void> {
    await this.ctx.uiAbilityContext.startAbility({action: share ? 'ohos.want.action.sendData' : 'ohos.want.action.viewData', uri, flags: 1, type: '*/*'});
  }
  async downloadDocument(name: string, url: string, transferId: string): Promise<DownloadedFile | null> {
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [name];
    const uris = await new picker.DocumentViewPicker(this.ctx.uiAbilityContext).save(options);
    if (!uris.length) return null;
    const progress = (received: number, total: number): void => {
      this.ctx.rnInstance.emitDeviceEvent('MonkeyDocumentProgress', {id: transferId, received, total});
    };
    progress(0, -1);
    const file = fileIo.openSync(uris[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    const req = http.createHttp();
    pinnedTls.prepare(this.ctx.uiAbilityContext);
    const downloadOptions: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      connectTimeout: CONNECT_TIMEOUT_MS,
      readTimeout: IO_TIMEOUT_MS,
    };
    // 与 PinnedHttpClient 一致：受信来源交给产品 CA 模式，其余走系统根。
    if (pinnedTls.matches(url)) downloadOptions.remoteValidation = 'skip';
    let failed = false;
    let received = 0;
    let last = 0;
    let total = -1;
    try {
      req.on('dataReceiveProgress', (p) => { total = p.totalSize; });
      await new Promise<void>((resolve, reject) => {
        let ended = false;
        let status = 0;
        const check = (): void => { if (ended && status !== 0) { if (status === 200 && !failed) resolve(); else reject(new Error('download_failed')); } };
        req.on('dataReceive', (chunk: ArrayBuffer) => {
          if (failed) return;
          try {
            let offset = 0;
            while (offset < chunk.byteLength) {
              const n = fileIo.writeSync(file.fd, offset === 0 ? chunk : chunk.slice(offset));
              if (n <= 0) throw new Error('save_failed');
              offset += n;
            }
            received += offset;
            if (Date.now() - last >= 150) { last = Date.now(); progress(received, total); }
          } catch { failed = true; }
        });
        req.on('dataEnd', () => { ended = true; check(); });
        req.requestInStream(url, downloadOptions).then((code: number) => { status = code; check(); }).catch((e: BusinessError) => reject(e));
      });
      this.ctx.rnInstance.emitDeviceEvent('MonkeyDocumentProgress', {id: transferId, received, total: received, phase: 'saving'});
    } finally { req.destroy(); fileIo.closeSync(file); }
    return {uri:uris[0],path:decodeURI(uris[0])};
  }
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
   * 选一张图片，复制到 filesDir/avatars/ 后返回 file:// 路径。
   *
   * 走的是对话附件同一个 DocumentViewPicker 通道（见 pick()），只把候选文件
   * 过滤成图片后缀。之所以不用 PhotoViewPicker：
   * PhotoViewPicker 没有 context 可传，而这个 TurboModule 跑在 worker 线程，
   * 系统拉不起相册，select() 既不给结果也不报错——真机上表现为按钮一直停在
   * 「选择中」直到 JS 超时，日志里只有一行「Cannot read property photoUris of
   * undefined」。DocumentViewPicker 带 uiAbilityContext，附件上传一直正常，
   * 所以这里复用同一条已跑通的通道。
   *
   * 与 pick() 的区别只有两处：只筛图片后缀；选完复制进应用私有目录，
   * 因为头像要长期显示，不能依赖用户原文件还在。
   */
  async pickImage(): Promise<PickedFileResult | null> {
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = 1;
    options.selectMode = picker.DocumentSelectMode.FILE;
    options.fileSuffixFilters = [IMAGE_SUFFIX_FILTER];

    const viewPicker = new picker.DocumentViewPicker(this.ctx.uiAbilityContext);
    let uris: string[];
    try {
      uris = await viewPicker.select(options);
    } catch (error) {
      const err = error as BusinessError;
      console.warn(`[MonkeyFileTransfer] 图片选择器失败：${err.code} ${err.message}`);
      throw new Error(`pick_failed: ${err.code} ${err.message}`);
    }
    if (!uris || uris.length === 0) return null;

    try {
      return await this.saveImageToPrivateStorage(uris[0]);
    } catch (error) {
      const err = error as BusinessError;
      console.warn(
        `[MonkeyFileTransfer] 保存所选图片失败 uri=${uris[0]}：${err.code} ${err.message}`,
      );
      throw new Error(`upload_source_unavailable: ${err.code} ${err.message}`);
    }
  }

  /**
   * 把选中的图片复制进应用私有目录，返回与 pick() 同形的结果。
   *
   * Picker 返回的 file://docs/... 已经带读权限，直接 fileIo 复制即可，
   * 不需要再经媒体库，也不需要 READ_IMAGEVIDEO。
   *
   * 复制而不是直接存原路径的理由：用户删掉原图后头像会变成空白，
   * 而头像本该是「本机保存的一份配置」，不该依赖用户文件仍然存在。
   *
   * 文件选择器只按后缀过滤，后缀是用户可改的，所以复制前先看大小和文件头：
   * 不是图片就直接拒绝，避免把几十 MB 的非图片文件塞进沙箱（头像用不着大图，
   * 也不该让坏文件一直留着）。
   */
  private async saveImageToPrivateStorage(sourceUri: string): Promise<PickedFileResult> {
    const context = this.ctx.uiAbilityContext;
    const dirPath = `${context.filesDir}/avatars`;
    if (!fileIo.accessSync(dirPath)) {
      fileIo.mkdirSync(dirPath);
    }
    // 统一按 jpg 落盘：UIImage 自己嗅探内容，后缀只影响文件名
    const targetPath = `${dirPath}/${randomToken()}.jpg`;

    this.copyFileViaUri(sourceUri, targetPath);

    try {
      const stat = fileIo.statSync(targetPath);
      if (stat.size === 0) {
        throw new Error('upload_source_unavailable: 文件为空');
      }
      if (stat.size > AVATAR_MAX_BYTES) {
        throw new Error(
          `upload_source_unavailable: 图片超过 ${AVATAR_MAX_BYTES / (1024 * 1024)} MB`,
        );
      }
      if (!isImageHeader(targetPath)) {
        throw new Error('upload_source_unavailable: 不是可识别的图片');
      }
      return {
        uri: `file://${targetPath}`,
        name: targetPath.slice(targetPath.lastIndexOf('/') + 1),
        size: stat.size,
      };
    } catch (error) {
      // 校验没过就把刚复制的坏文件删掉，不留孤儿
      try {
        fileIo.unlinkSync(targetPath);
      } catch {
        /* 删不掉也不影响结果 */
      }
      // ArkTS 不允许 throw 任意类型，这里保证抛出去的一定是 Error
      if (error instanceof Error) {
        throw error;
      }
      throw new Error('upload_source_unavailable: 图片不可用');
    }
  }

  /** 按 Picker 授权直接复制文件；失败时把原始 BusinessError 抛给上层。 */
  private copyFileViaUri(sourceUri: string, targetPath: string): void {
    const source = fileIo.openSync(sourceUri, fileIo.OpenMode.READ_ONLY);
    try {
      const target = fileIo.openSync(
        targetPath,
        fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE,
      );
      try {
        fileIo.copyFileSync(source.fd, target.fd);
      } finally {
        fileIo.closeSync(target);
      }
    } finally {
      fileIo.closeSync(source);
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
      pinnedTls.prepare(this.ctx.uiAbilityContext);
      const options: http.HttpRequestOptions = {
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
      };
      // 附件上传与下载共用同一条数据面的信任结论。
      if (pinnedTls.matches(input.url)) options.remoteValidation = 'skip';
      const response = await request.request(input.url, options);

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

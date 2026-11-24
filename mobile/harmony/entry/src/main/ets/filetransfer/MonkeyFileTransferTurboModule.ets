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
 *   8. 分享 / 打开已下载文件（documentAction）必须先把文件复制进沙箱：
 *      应用间分享只认 el1/el2 base 与 distributedfiles 下的
 *      `file://<bundleName>/...`（share-app-file.md），picker 给的
 *      `file://docs/...` 授权转授不出去。want.type 也不能传 `* / *`
 *      （不支持），要按后缀查 UTD；查不到就省略 type 让系统按后缀判断。
 *   9. 只授予接收方**读**权限。副本在沙箱里，写权限只会让第三方改写我们的
 *      文件，改动也回不到用户选定的原文件，没有收益。副本按操作分目录、
 *      保留 24 小时，不做「每次清空」——那会删掉接收方正在读的上一份。
 */

import { picker } from '@kit.CoreFileKit';
import { fileIo } from '@kit.CoreFileKit';
import { fileUri } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { http } from '@kit.NetworkKit';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { systemShare } from '@kit.ShareKit';
import { OpenLinkOptions, Want, wantConstant } from '@kit.AbilityKit';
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

/**
 * 分享 / 打开用的临时副本保留多久。
 *
 * 短了会把接收方还没打开的副本删掉；长了会在缓存目录里堆积。
 * 一天足够覆盖「分享出去、隔一会儿再点开」的常见路径。
 */
const STAGED_TTL_MS = 24 * 60 * 60 * 1000;

/** 隐式启动找不到匹配的 Ability（见 errorcode-ability.md 16000019）。 */
const NO_MATCHING_ABILITY = 16000019;
/** 显式指定的 Ability 不存在；这里一并当「没人能打开」处理。 */
const ABILITY_NOT_FOUND = 16000001;

/** 这两个码都表示「系统里没有能处理该文件的 Ability」。 */
function isNoMatchingAbility(code: number): boolean {
  return code === NO_MATCHING_ABILITY || code === ABILITY_NOT_FOUND;
}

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

/**
 * 系统「没有可打开方式」时会退回的通用类型。
 *
 * 只是兜底：能查到预置类型就走具体类型，目标应用才能按类型匹配上
 * （见 utdOf）。
 */
const GENERAL_FILE_TYPE = 'general.file';

/**
 * 后缀 → 标准化数据类型（UTD）。
 *
 * 为什么必须给具体类型：startAbility 的 type 传 `* / *` 是**不支持**的
 * （见 file-processing-apps-startup.md 表 1），系统匹配不到任何应用，直接弹出
 * 「暂无可用打开方式」——之前分享和打开都失败就是这个原因。
 *
 * `getUniformDataTypeByFilenameExtension` 对没预置的后缀返回 `flex.` 开头的
 * 动态类型，任何应用都不会声明它，传下去同样等于「没有可打开方式」。这种情况
 * 返回 undefined，让调用方**不带 type**：不带时系统按 URI 后缀自行判断。
 */
function utdOf(name: string): string | undefined {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return undefined;
  try {
    const type = uniformTypeDescriptor.getUniformDataTypeByFilenameExtension(
      name.slice(dot).toLowerCase(),
    );
    return type && !type.startsWith('flex.') ? type : undefined;
  } catch (error) {
    const err = error as BusinessError;
    console.warn(`[MonkeyFileTransfer] 推断文件类型失败：${err.code} ${err.message}`);
    return undefined;
  }
}

/** 暂存到沙箱、准备交给其他应用的文件。 */
interface StagedFile {
  /** file://<bundleName>/... 形式，见 fileUri.getUriFromPath */
  uri: string;
  name: string;
  /** 推断不出时为空，调用方据此决定是否省略 want.type */
  utd?: string;
}

/**
 * 文件管理器「在文件夹中显示」的 deep link。
 *
 * 与项目里 web_engine 的 FileManagerAdapter 用的是同一个入口：
 * filemanager://openDirectory + parameters.fileUri。传文件 URI，文件管理器会
 * 打开它所在目录并选中该文件；这是系统应用提供的公开能力，比隐式 startAbility
 * 猜哪个应用能「查看」一个文件可靠得多。
 */
const OPEN_IN_FOLDER_LINK = 'filemanager://openDirectory';

/**
 * 「让用户选打开方式」的参数。
 *
 * 不传时系统按默认应用或自身策略决定，可能出现「点了打开却没有任何反应」
 * （默认应用未设置）。显式要求弹选择框，与 Android 的 createChooser 一致。
 */
function showPickerParameters(): Record<string, Object> {
  const parameters: Record<string, Object> = {};
  parameters['ohos.ability.params.showDefaultPicker'] = true;
  return parameters;
}

/**
 * 文件名净化。
 *
 * 名字最终会拼进 cacheDir 下的路径，`../` 或分隔符会把文件写到目录之外，
 * 控制字符则会让部分应用打不开。只在沙箱内，仍然要挡住。
 */
function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '_')
    .trim();
  const limited = cleaned.slice(0, 120);
  return limited || 'file';
}

interface DownloadedFile {uri: string; path: string}

/** 缓存类目；与 JS 侧 CacheCategory 一一对应。 */
interface CacheCategoryUsage {
  category: string;
  bytes: number;
  files: number;
}

interface CacheUsageResult {
  categories: CacheCategoryUsage[];
  total: number;
  partial: boolean;
}

interface CacheDirEntry {
  category: string;
  dir: string;
}

interface DirUsage {
  bytes: number;
  files: number;
}
export class MonkeyFileTransferTurboModule extends AnyThreadTurboModule {
  /**
   * 分享 / 在文件管理器中定位已保存的文件。
   *
   * 两个动作差别很大，原先合成一条 `startAbility(type='* *')` 是错的：
   *
   *   1. `* *` 不是合法的 want.type（file-processing-apps-startup.md 表 1
   *      明确不支持），系统匹配不到任何应用，弹出「暂无可用打开方式」。
   *   2. 分享只能授出**本应用沙箱内**的 URI（share-app-file.md 的可分享目录是
   *      el1/el2 的 base 与 distributedfiles），picker 给的 `file://docs/...`
   *      属主是文件管理，转授不出去，目标应用读不到文件。
   *
   * 所以拆成两条：分享复制进 cacheDir 交给系统分享面板；定位直接用文件管理器
   * 的 deep link 打开文件所在目录并选中它。
   *
   * 想直接看内容请走 openRemoteDocument：那是「下载到缓存再交给外部应用」，
   * 与这里「文件已经保存在用户选定的位置」是两件事。
   */
  async documentAction(uri: string, share: boolean): Promise<void> {
    if (share) {
      await this.shareFile(this.stageForAction(uri));
      return;
    }
    await this.openInFolder(uri);
  }

  /**
   * 在文件管理器中定位文件。
   *
   * 传 picker 返回的原始 URI 时，定位的是用户自己选定的位置；
   * 打开失败后兜底调用时，传的是我们缓存里的副本——两种都能定位。
   */
  private async openInFolder(uri: string): Promise<void> {
    const context = this.ctx.uiAbilityContext;
    // ArkTS 不允许未声明类型的对象字面量，先声明再赋值
    const parameters: Record<string, Object> = {};
    parameters['fileUri'] = decodeURI(uri);
    const options: OpenLinkOptions = { parameters };
    try {
      await context.openLink(OPEN_IN_FOLDER_LINK, options);
    } catch (error) {
      const err = error as BusinessError;
      console.warn(`[MonkeyFileTransfer] 文件管理器定位失败：${err.code} ${err.message}`);
      /*
        设备上没有文件管理器、或该 deep link 不被支持时，用 URI 所在目录发一个
        目录类型的 viewData 兜底。仍然失败就继续抛出，让 JS 层看到失败并提示，
        而不是静默什么都不发生。
      */
      const directory = uri.slice(0, uri.lastIndexOf('/'));
      const want: Want = {
        action: 'ohos.want.action.viewData',
        uri: directory,
        type: 'general.folder',
        flags: wantConstant.Flags.FLAG_AUTH_READ_URI_PERMISSION,
      };
      try {
        await context.startAbility(want);
      } catch (fallback) {
        const detail = fallback as BusinessError;
        // 兜底也失败：把两个错误码都带上，便于定位是 deep link 不支持还是没应用
        throw new Error(
          `unavailable: 无法定位文件（openLink ${err.code} / startAbility ${detail.code}）`,
        );
      }
    }
  }

  /** 把待分享的文件复制进缓存目录，返回沙箱 URI 与推断出的类型。 */
  private stageForAction(sourceUri: string): StagedFile {
    const context = this.ctx.uiAbilityContext;
    const root = `${context.cacheDir}/file-actions`;
    if (!fileIo.accessSync(root)) {
      fileIo.mkdirSync(root);
    }
    this.pruneStaged(root);
    const name = safeFileName(decodeURI(displayNameOf(sourceUri)));
    /*
      每次操作一个独立子目录。

      不能像早先那样每次清空整个目录：接收方还在预览文件 A 时，用户回 App
      分享了文件 B，清空会把 A 一起删掉，对方读的就是一个已经消失的路径。
    */
    const dir = `${root}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    fileIo.mkdirSync(dir);
    const targetPath = `${dir}/${name}`;
    this.copyFileViaUri(sourceUri, targetPath);
    return { uri: fileUri.getUriFromPath(targetPath), name, utd: utdOf(name) };
  }

  /**
   * 清掉超过保留期的旧副本。
   *
   * 目录名以十进制创建时间开头（见 stageForAction），按名字判断年龄就够了，
   * 不必逐个 stat。命中不了就跳过：清理失败不该影响这一次分享。
   */
  private pruneStaged(root: string): void {
    let names: string[] = [];
    try {
      names = fileIo.listFileSync(root);
    } catch {
      return;
    }
    const cutoff = Date.now() - STAGED_TTL_MS;
    for (const entry of names) {
      const separator = entry.indexOf('-');
      if (separator <= 0) continue;
      const created = Number(entry.slice(0, separator));
      if (!Number.isFinite(created) || created > cutoff) continue;
      try {
        fileIo.rmdirSync(`${root}/${entry}`);
      } catch {
        /* 删不掉也不影响本次分享 */
      }
    }
  }

  /**
   * 拉起系统分享面板。
   *
   * HarmonyOS 上「分享」的默认入口是 Share Kit 的系统面板（等同 Android 的
   * ACTION_SEND 选择器、iOS 的 UIActivityViewController）。个别设备没有这个
   * 系统能力时退回 sendData 走普通 startAbility 匹配。
   */
  private async shareFile(staged: StagedFile): Promise<void> {
    const context = this.ctx.uiAbilityContext;
    if (canIUse('SystemCapability.Collaboration.SystemShare')) {
      try {
        const record: systemShare.SharedRecord = {
          // 分享面板要求必填 utd；推断不出时用通用文件类型
          utd: staged.utd ?? GENERAL_FILE_TYPE,
          uri: staged.uri,
          title: staged.name,
        };
        await new systemShare.ShareController(new systemShare.SharedData(record)).show(
          context,
          {},
        );
        return;
      } catch (error) {
        const err = error as BusinessError;
        console.warn(`[MonkeyFileTransfer] 系统分享面板不可用：${err.code} ${err.message}`);
      }
    }
    const want: Want = {
      action: 'ohos.want.action.sendData',
      uri: staged.uri,
      flags: wantConstant.Flags.FLAG_AUTH_READ_URI_PERMISSION,
      parameters: showPickerParameters(),
    };
    if (staged.utd) want.type = staged.utd;
    await context.startAbility(want);
  }
  async downloadDocument(name: string, url: string, transferId: string, authorization: string): Promise<DownloadedFile | null> {
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [name];
    const uris = await new picker.DocumentViewPicker(this.ctx.uiAbilityContext).save(options);
    if (!uris.length) return null;
    // 用户选定位置后才会走到这里，失败即整体失败
    await this.fetchTo(uris[0], url, transferId, true, authorization);
    return {uri:uris[0],path:decodeURI(uris[0])};
  }

  /**
   * 按类目统计本地文件缓存占用。
   *
   * 与会话正文归档分开：那边在 AsyncStorage 里由 JS 统计，这边是文件系统
   * 里的副本。单个目录读不到只记 0 并置 partial，不让整页空掉。
   */
  async cacheUsage(): Promise<CacheUsageResult> {
    const categories: CacheCategoryUsage[] = [];
    let total = 0;
    let partial = false;
    for (const entry of this.cacheDirs()) {
      let bytes = 0;
      let files = 0;
      try {
        const usage = this.dirUsage(entry.dir);
        bytes = usage.bytes;
        files = usage.files;
      } catch (error) {
        const err = error as BusinessError;
        console.warn(`[MonkeyFileTransfer] 统计缓存失败 ${entry.category}：${err.code} ${err.message}`);
        partial = true;
      }
      categories.push({ category: entry.category, bytes, files });
      total += bytes;
    }
    return { categories, total, partial };
  }

  /** 删除指定类目的缓存；空数组表示全部。只删内容不删目录本身。 */
  async clearCache(categories: string[]): Promise<void> {
    for (const entry of this.cacheDirs()) {
      if (categories.length > 0 && categories.indexOf(entry.category) < 0) continue;
      try {
        if (!fileIo.accessSync(entry.dir)) continue;
        for (const name of fileIo.listFileSync(entry.dir)) {
          const path = `${entry.dir}/${name}`;
          try {
            if (fileIo.lstatSync(path).isDirectory()) {
              fileIo.rmdirSync(path);
            } else {
              fileIo.unlinkSync(path);
            }
          } catch {
            /* 单个条目删不掉不影响其余 */
          }
        }
      } catch {
        /* 目录本身读不到就跳过 */
      }
    }
  }

  /**
   * 类目 → 实际目录。顺序即界面顺序；新增目录要同时改三端。
   *
   * 鸿蒙的图片副本（cache/images）与「打开」副本（cache/opened）是分开的
   * 两个目录，Android 同样，iOS 因共用 opened/ 只列一条。
   */
  private cacheDirs(): CacheDirEntry[] {
    const context = this.ctx.uiAbilityContext;
    return [
      { category: 'images', dir: `${context.cacheDir}/images` },
      { category: 'opened', dir: `${context.cacheDir}/opened` },
      { category: 'logs', dir: `${context.filesDir}/app-logs` },
      { category: 'crashes', dir: `${context.filesDir}/crash-logs` },
      { category: 'updates', dir: `${context.filesDir}/app-updates` },
      { category: 'avatars', dir: `${context.filesDir}/avatars` },
    ];
  }

  /** 目录占用：字节数 + 文件数；目录不存在时是 0，不算异常。 */
  private dirUsage(dir: string): DirUsage {
    if (!fileIo.accessSync(dir)) return { bytes: 0, files: 0 };
    let bytes = 0;
    let files = 0;
    const walk = (path: string): void => {
      for (const name of fileIo.listFileSync(path)) {
        const child = `${path}/${name}`;
        const stat = fileIo.lstatSync(child);
        if (stat.isDirectory()) {
          walk(child);
        } else if (stat.isFile()) {
          bytes += stat.size;
          files += 1;
        }
      }
    };
    walk(dir);
    return { bytes, files };
  }

  /**
   * 下载到缓存并返回可交给 <Image> 的地址。
   *
   * 不走 <Image source={{uri, headers}}>：RNOH 的 Image 对自定义请求头的
   * 支持不确定，失败时只表现成一块空白。这条下载路径已被「打开」验证可用。
   */
  async cacheRemoteImage(name: string, url: string, transferId: string, authorization: string, cacheKey: string): Promise<string> {
    const context = this.ctx.uiAbilityContext;
    const root = `${context.cacheDir}/images`;
    if (!fileIo.accessSync(root)) {
      fileIo.mkdirSync(root);
    }
    this.pruneDirectory(root);
    /*
      cacheKey 非空时是内容寻址的缓存：同一个键复用已有文件，不再下载。
      键由 JS 按「账号+机器+路径+大小+修改时间」算出，文件一改键就变，
      不会拿旧内容冒充新版。空串表示不缓存（老服务端没给大小/时间）。
    */
    const targetPath = cacheKey.length > 0
      ? `${root}/${this.cacheFileName(cacheKey, name)}`
      : `${root}/${Date.now()}-${safeFileName(decodeURI(name))}`;
    if (cacheKey.length > 0 && fileIo.accessSync(targetPath)) {
      try {
        if (fileIo.statSync(targetPath).size > 0) {
          return fileUri.getUriFromPath(targetPath);
        }
      } catch {
        /* 读不到就当没命中，往下重新下载 */
      }
    }
    await this.fetchTo(targetPath, url, transferId, false, authorization);
    return fileUri.getUriFromPath(targetPath);
  }

  /**
   * 内容寻址的缓存文件名：`<cacheKey>.<ext>`。
   *
   * 键是十六进制，天然是合法文件名。保留扩展名是因为部分解码路径会按后缀
   * 猜格式，丢了后缀只能靠内容嗅探。
   */
  private cacheFileName(cacheKey: string, name: string): string {
    const dot = name.lastIndexOf('.');
    const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
    const safe = ext.length > 0 && ext.length <= 8 && /^[a-z0-9]+$/.test(ext);
    return safe ? `${cacheKey}.${ext}` : cacheKey;
  }

  /**
   * 下载到缓存目录再用外部应用打开。
   *
   * 与 downloadDocument 的区别：不弹保存位置选择器。用户点「打开」是想立刻
   * 看到内容，多一次选目录只是阻碍。副本放 cacheDir/opened/，按 TTL 清理。
   */
  /**
   * 下载到缓存目录再用外部应用打开。
   *
   * 与 downloadDocument 的区别：不弹保存位置选择器。用户点「打开」是想立刻
   * 看到内容，多一次选目录只是阻碍。副本放 cacheDir/opened/，按 TTL 清理。
   *
   * 没有应用能打开时的兜底：文件已经下载好了，不能白下。退回文件管理器定位
   * 到这个副本（filemanager://openDirectory），用户至少能看到它、也能再分享。
   * 鸿蒙上这尤其重要——图库只声明了 photoPicker，文件管理的 FileOpen 只覆盖
   * 压缩包，图片走 startAbility 本来就是无匹配。
   */
  async openRemoteDocument(name: string, url: string, transferId: string, authorization: string): Promise<void> {
    const context = this.ctx.uiAbilityContext;
    const utd = utdOf(name);
    const root = `${context.cacheDir}/opened`;
    if (!fileIo.accessSync(root)) {
      fileIo.mkdirSync(root);
    }
    this.pruneDirectory(root);
    const targetPath = `${root}/${Date.now()}-${safeFileName(decodeURI(name))}`;
    await this.fetchTo(targetPath, url, transferId, false, authorization);
    const uri = fileUri.getUriFromPath(targetPath);
    /*
      先不带 type 试一次：文档明确说「如果不传 type，系统会尝试根据 uri 后缀名
      判断文件类型进行匹配」，而且「如果传入 type，必须确保与 uri 的文件类型
      一致，否则会导致无法匹配到合适的应用」。

      我们只能按后缀查 UTD（getUniformDataTypeByFilenameExtension），如果目标
      应用声明的是 MIME（image/jpeg）或更宽泛的类型（image/*、general.image），
      传 general.jpeg 反而匹配不上。
    */
    try {
      await context.startAbility({
        action: 'ohos.want.action.viewData',
        uri,
        flags: wantConstant.Flags.FLAG_AUTH_READ_URI_PERMISSION,
        parameters: showPickerParameters(),
      });
      return;
    } catch (error) {
      const first = error as BusinessError;
      if (!isNoMatchingAbility(first.code)) {
        try { fileIo.unlinkSync(targetPath); } catch { /* 删不掉也不影响结果 */ }
        throw new Error(`open_failed: ${first.code} ${first.message}`);
      }
      console.warn(`[MonkeyFileTransfer] 按后缀打开无匹配应用（${first.code}）`);
    }
    // 第二次：用 UTD 再试，覆盖目标只声明 UTD 的少数情况
    if (utd) {
      try {
        await context.startAbility({
          action: 'ohos.want.action.viewData',
          uri,
          type: utd,
          flags: wantConstant.Flags.FLAG_AUTH_READ_URI_PERMISSION,
          parameters: showPickerParameters(),
        });
        return;
      } catch (error) {
        const second = error as BusinessError;
        if (!isNoMatchingAbility(second.code)) {
          try { fileIo.unlinkSync(targetPath); } catch { /* 删不掉也不影响结果 */ }
          throw new Error(`open_failed: ${second.code} ${second.message}`);
        }
        console.warn(`[MonkeyFileTransfer] 按 UTD(${utd}) 打开无匹配应用（${second.code}）`);
      }
    }
    /*
      两种尝试都是「没有应用能打开」：文件已经下载好了，不要删。
      退回文件管理器定位这份副本，用户能看到它、能自己分享或另存。
    */
    await this.openInFolder(uri);
  }

  /**
   * HTTP 下载并写入目标路径（URI 或沙箱路径）。
   *
   * `uri` 为 true 时目标是 picker 给的 URI，用 openSync 打开；false 时是沙箱
   * 路径。两者都接受 fileIo.openSync，所以不分开写。
   */
  private async fetchTo(target: string, url: string, transferId: string, emitSaving: boolean, authorization: string): Promise<void> {
    const progress = (received: number, total: number): void => {
      this.ctx.rnInstance.emitDeviceEvent('MonkeyDocumentProgress', {id: transferId, received, total});
    };
    progress(0, -1);
    /*
      必须带 CREATE：这个函数同时服务两条路径 —— downloadDocument 的 target 是
      picker 返回的 URI（文件已存在，TRUNC 足够），而 openRemoteDocument /
      cacheRemoteImage 的 target 是沙箱里的新路径（文件还不存在）。少了 CREATE
      前者正常、后者直接抛错，表现就是「下载能用、打开和预览全失败」。
    */
    const file = fileIo.openSync(
      target,
      fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC,
    );
    const req = http.createHttp();
    pinnedTls.prepare(this.ctx.uiAbilityContext);
    const downloadOptions: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      connectTimeout: CONNECT_TIMEOUT_MS,
      readTimeout: IO_TIMEOUT_MS,
    };
    /*
      远程执行设备的 grant 必须带设备票据才能读到；本地 runtime 的签名链接
      由路径里的 HMAC 授权，传空串就不加这个头。三端行为一致。

      ArkTS 不允许未声明类型的对象字面量，请求头要先声明成 Record 再赋给 options。
    */
    if (authorization.length > 0) {
      const headers: Record<string, string> = {};
      headers['Authorization'] = authorization;
      downloadOptions.header = headers;
    }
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
      if (emitSaving) {
        this.ctx.rnInstance.emitDeviceEvent('MonkeyDocumentProgress', {id: transferId, received, total: received, phase: 'saving'});
      }
    } finally { req.destroy(); fileIo.closeSync(file); }
  }

  /** 删除目录里超过 TTL 的条目；目录名以毫秒时间戳开头。 */
  private pruneDirectory(root: string): void {
    let names: string[] = [];
    try {
      names = fileIo.listFileSync(root);
    } catch {
      return;
    }
    const cutoff = Date.now() - STAGED_TTL_MS;
    for (const entry of names) {
      const separator = entry.indexOf('-');
      if (separator <= 0) continue;
      const created = Number(entry.slice(0, separator));
      if (!Number.isFinite(created) || created > cutoff) continue;
      const path = `${root}/${entry}`;
      try {
        /*
          这个目录同时装文件和子目录：openRemoteDocument / cacheRemoteImage 存
          单个文件，stageForAction 存「时间戳-随机」子目录。rmdirSync 只能删目录，
          对文件会抛错，所以先看类型再选删除方式，否则缓存永远清不掉。
        */
        if (fileIo.lstatSync(path).isDirectory()) {
          fileIo.rmdirSync(path);
        } else {
          fileIo.unlinkSync(path);
        }
      } catch {
        /* 删不掉不影响本次操作 */
      }
    }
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
        fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC,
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

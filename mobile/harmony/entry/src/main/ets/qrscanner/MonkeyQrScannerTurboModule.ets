/**
 * [INPUT]: 依赖 HarmonyOS 的 ScanKit（系统扫码页）与 cameraPicker + Image Kit（兜底），
 *          以及 RNOH 的 AnyThreadTurboModule。
 * [OUTPUT]: 向 JS 暴露 scan()：返回扫到的字符串，或（兜底路径）RGBA 像素帧，null 表示用户取消。
 * [POS]: 鸿蒙侧扫码配对的边界；主路径由系统扫码页完成识别，JS 只在兜底路径上用 jsQR。
 * [PROTOCOL]:
 *   1. **主路径用 @kit.ScanKit 的 scanBarcode.startScanForResult**：它的系统级相机
 *      权限是预授予的，不需要我们申请 CAMERA，也不需要自绘预览。识别、对焦、闪光灯、
 *      从相册选图都由系统页处理，返回 `originalValue` 就是二维码原文。
 *   2. **兜底路径仍是 cameraPicker + Image Kit + jsQR**：老设备或没有 HMS 的
 *      OpenHarmony 设备上 ScanKit 会抛错（1000500001 等），此时退回拍照取像素，
 *      识别在 JS 侧用纯 JS 的 jsQR 完成。这条路径要保证正确，见 PROTOCOL 3/4。
 *   3. **解码用沙盒路径，不用 resultUri**：image.createImageSource 的文档写明
 *      「图片路径，当前仅支持应用沙箱路径」。resultUri 是 file://<bundle>/... 形式，
 *      喂进去会返回 undefined（不报错），后续 createPixelMap 抛异常。
 *   4. **行跨距按紧密排列处理**：readPixelsToBuffer 的文档写明「不包含内存对齐填充
 *      字节」，缓冲区大小取 getPixelBytesNumber()。把 ImageInfo.stride 直接传给 JS
 *      会让每行错位，二维码歪斜到 jsQR 一个都解不出来（已用真实位图复现）。
 *   5. 失败必须能被界面区分：用户取消 resolve(null)；其余按 camera_denied /
 *      decode_failed / picker_failed reject。全部 resolve(null) 会让界面把
 *      「解不出来」当成「用户取消」，表现就是拍完照片什么都不发生。
 */

import { scanBarcode, scanCore } from '@kit.ScanKit';
import { cameraPicker } from '@kit.CameraKit';
import { camera } from '@kit.CameraKit';
import { fileIo } from '@kit.CoreFileKit';
import { fileUri } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony/ts';

/** 兜底路径返回的像素帧；主路径直接给字符串，不再需要它。 */
export interface QrFrame {
  data: ArrayBuffer;
  width: number;
  height: number;
  stride: number;
}

/** 解码前把原图降到这个最长边；二维码在 1280 像素下足够识别。 */
const MAX_SIDE = 1280;

const LOG_TAG = '[MonkeyQrScanner]';

/** ScanKit 的用户取消错误码（@hms.core.scan.scanBarcode 文档 5.0.0(12) 起）。 */
const KIT_CANCELLED = 1000500002;

/**
 * ScanKit 的调用结果。
 *
 * 用类而不是联合类型：ArkTS 的严格模式不喜欢「字符串字面量 | 结构体」这种混合返回值，
 * 拆成 available / cancelled / value 三个字段读起来也更直接。
 */
class KitOutcome {
  /** false 表示这台设备没有 ScanKit，调用方应退回拍照路径 */
  available: boolean = false;
  /** 用户主动退出系统扫码页 */
  cancelled: boolean = false;
  /** 扫到的原文 */
  value: string = '';
}

export class MonkeyQrScannerTurboModule extends AnyThreadTurboModule {
  static readonly NAME = 'MonkeyQrScanner';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
  }

  /** Decode downloaded bytes without opening ScanKit or the camera picker. */
  async decodeImage(base64: string): Promise<QrFrame> {
    const bytes = new util.Base64Helper().decodeSync(base64);
    const source = image.createImageSource(bytes.buffer);
    if (source === undefined) throw new Error('createImageSource');
    return this.decodeImageSource(source);
  }

  /**
   * 先走系统扫码页，不可用时退回拍照 + jsQR。
   *
   * 返回值：string（主路径）/ QrFrame（兜底路径）/ null（用户取消）。
   */
  async scan(): Promise<string | QrFrame | null> {
    const context = this.ctx.uiAbilityContext as common.UIAbilityContext;
    if (context === undefined) {
      console.error(`${LOG_TAG} 没有 uiAbilityContext`);
      throw new Error('unavailable');
    }

    const kit = await this.scanWithKit(context);
    if (kit.available) {
      if (kit.cancelled) return null;
      console.info(`${LOG_TAG} ScanKit 扫到内容，长度 ${kit.value.length}`);
      return kit.value;
    }

    console.info(`${LOG_TAG} ScanKit 不可用，退回拍照识别`);
    return this.scanWithCamera(context);
  }

  /**
   * 系统扫码页：不需要相机权限，识别由系统完成。
   *
   * 任何非「用户取消」的失败都标记为 available=false，交给拍照路径兜底——
   * 在这类设备上继续纠缠错误码没有意义，能扫出结果才是目的。
   */
  private async scanWithKit(context: common.UIAbilityContext): Promise<KitOutcome> {
    const outcome = new KitOutcome();
    const options: scanBarcode.ScanOptions = {
      scanTypes: [scanCore.ScanType.QR_CODE],
    };
    try {
      const result = await scanBarcode.startScanForResult(context, options);
      outcome.available = true;
      outcome.value = result.originalValue;
      return outcome;
    } catch (error) {
      const code = (error as BusinessError).code;
      if (code === KIT_CANCELLED) {
        outcome.available = true;
        outcome.cancelled = true;
        return outcome;
      }
      console.warn(
        `${LOG_TAG} ScanKit 失败 code=${code} msg=${(error as BusinessError).message}`,
      );
      return outcome;
    }
  }

  /** 兜底：系统相机拍照 → 读 RGBA → 交给 JS 的 jsQR。 */
  private scanWithCamera(context: common.UIAbilityContext): Promise<QrFrame | null> {
    return new Promise<QrFrame | null>((resolve, reject) => {
      /*
        saveUri 要求文件已存在且可写；系统相机拍完会覆盖写入。
        句柄不参与后续读写，创建后立刻关闭，避免一直占着一个 fd。
      */
      const targetPath = `${context.filesDir}/pair-${Date.now()}.jpg`;
      try {
        const file = fileIo.openSync(
          targetPath,
          fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE,
        );
        fileIo.closeSync(file);
      } catch (error) {
        console.error(`${LOG_TAG} 建临时文件失败 ${describe(error)}`);
        reject(new Error('unavailable'));
        return;
      }

      const profile: cameraPicker.PickerProfile = {
        cameraPosition: camera.CameraPosition.CAMERA_POSITION_BACK,
        saveUri: fileUri.getUriFromPath(targetPath),
      };
      const options: cameraPicker.PickerMediaType[] = [
        cameraPicker.PickerMediaType.PHOTO,
      ];

      cameraPicker
        .pick(context, options, profile)
        .then(async (result: cameraPicker.PickerResult) => {
          console.info(`${LOG_TAG} pick 返回 resultCode=${result.resultCode}`);
          // resultCode：成功 0，失败 -1（用户点取消也走这里，按取消处理）。
          if (result.resultCode !== 0) {
            resolve(null);
            return;
          }
          try {
            resolve(await this.decodePixels(targetPath));
          } catch (error) {
            console.error(`${LOG_TAG} 解码失败 ${describe(error)}`);
            reject(new Error(`decode_failed:${describe(error)}`));
          }
        })
        .catch((error: BusinessError) => {
          console.error(`${LOG_TAG} pick 失败 code=${error.code} msg=${error.message}`);
          // 201 是权限被拒；其余按拍照失败处理，界面提示重试。
          reject(new Error(error.code === 201 ? 'camera_denied' : 'picker_failed'));
        })
        .finally(() => {
          try {
            fileIo.unlinkSync(targetPath);
          } catch (error) {
            // 临时文件删不掉只会多占一点沙盒空间，不阻塞配对。
          }
        });
    });
  }

  /**
   * 读沙盒里的照片，降采样后取出紧密排列的 RGBA。
   *
   * @param path 应用沙盒内的绝对路径（不是 file:// uri，见文件头 PROTOCOL 3）
   */
  private async decodePixels(path: string): Promise<QrFrame> {
    const source = image.createImageSource(path);
    if (source === undefined) {
      throw new Error('createImageSource');
    }
    return this.decodeImageSource(source);
  }

  private async decodeImageSource(source: image.ImageSource): Promise<QrFrame> {
    try {
      const origin = await source.getImageInfo();
      const longest = Math.max(origin.size.width, origin.size.height);
      const options: image.DecodingOptions = {
        desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
      };
      if (longest > MAX_SIDE) {
        const scale = MAX_SIDE / longest;
        options.desiredSize = {
          width: Math.max(1, Math.round(origin.size.width * scale)),
          height: Math.max(1, Math.round(origin.size.height * scale)),
        };
      }

      const pixelMap = await source.createPixelMap(options);
      try {
        const info = await pixelMap.getImageInfo();
        const width = info.size.width;
        const height = info.size.height;
        const rowBytes = pixelMap.getBytesNumberPerRow();
        const pixelBytes = pixelMap.getPixelBytesNumber();
        /*
          readPixelsToBuffer 写的是紧密像素（文档：不包含内存对齐填充字节），
          但个体实现可能按行对齐。用两个 API 的数值关系判定实际布局，
          两种布局都能正确交给 JS，不必赌哪一边。
        */
        const padded = rowBytes > width * 4 && pixelBytes >= rowBytes * height;
        const stride = padded ? rowBytes : width * 4;
        const capacity = Math.max(pixelBytes, stride * height);
        const buffer = new ArrayBuffer(capacity);
        await pixelMap.readPixelsToBuffer(buffer);
        console.info(
          `${LOG_TAG} 帧 ${width}x${height} stride=${stride} bytes=${pixelBytes} rowBytes=${rowBytes} padded=${padded}`,
        );
        return { data: buffer, width, height, stride };
      } finally {
        try {
          await pixelMap.release();
        } catch (error) {
          // release 失败不影响已经读出的像素。
        }
      }
    } finally {
      try {
        await source.release();
      } catch (error) {
        // 同上。
      }
    }
  }
}

/** BusinessError / Error 归一成一句可写进日志的文本。 */
function describe(error: Object): string {
  const code = (error as BusinessError).code;
  const message = (error as BusinessError).message;
  if (code !== undefined) return `${code}:${message ?? ''}`;
  return error instanceof Error ? error.message : String(error);
}

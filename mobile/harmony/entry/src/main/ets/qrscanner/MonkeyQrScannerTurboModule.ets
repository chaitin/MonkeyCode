/**
 * [INPUT]: 依赖 HarmonyOS 的 cameraPicker、Image Kit 与 RNOH 的 AnyThreadTurboModule。
 * [OUTPUT]: 向 JS 暴露 scan()：拉起系统相机拍照，返回解码后的 RGBA 像素帧。
 * [POS]: 鸿蒙侧扫码配对的边界；识别交给 JS 的 jsQR，原生只负责取像素。
 * [PROTOCOL]:
 *   1. **不用 @kit.ScanKit**：它是 HarmonyOS 闭源 Kit，OpenHarmony SDK 里没有声明，
 *      在纯 OpenHarmony 工具链下编译不过。这里用 OpenHarmony 自带的
 *      cameraPicker + Image Kit，识别在 JS 侧用纯 JS 的 jsQR 完成。
 *   2. 照片写进应用沙盒（filesDir），不污染用户相册；解码后立即删除。
 *   3. 返回 stride：PixelMap 的行跨度可能大于 width*4（按行对齐），
 *      JS 侧必须按 stride 切行，不能直接当连续 RGBA 用。
 *   4. 用户取消拍照时 resolve(null)，不让 JS 把「取消」显示成失败。
 */

import { cameraPicker } from '@kit.CameraKit';
import { camera } from '@kit.CameraKit';
import { fileIo } from '@kit.CoreFileKit';
import { fileUri } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony/ts';

export interface QrFrame {
  data: ArrayBuffer;
  width: number;
  height: number;
  stride: number;
}

export class MonkeyQrScannerTurboModule extends AnyThreadTurboModule {
  static readonly NAME = 'MonkeyQrScanner';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
  }

  scan(): Promise<QrFrame | null> {
    return new Promise<QrFrame | null>((resolve, reject) => {
      const context = this.ctx.uiAbilityContext as common.UIAbilityContext;
      if (context === undefined) {
        reject(new Error('unavailable'));
        return;
      }
      const targetPath = `${context.filesDir}/pair-${Date.now()}.jpg`;
      let file: fileIo.File | undefined = undefined;
      try {
        file = fileIo.openSync(targetPath, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE);
      } catch (error) {
        reject(new Error('unavailable'));
        return;
      }
      const profile: cameraPicker.PickerProfile = {
        cameraPosition: camera.CameraPosition.CAMERA_POSITION_BACK,
        saveUri: fileUri.getUriFromPath(targetPath),
      };
      const options: cameraPicker.PickerMediaType[] = [cameraPicker.PickerMediaType.PHOTO];
      cameraPicker
        .pick(context, options, profile)
        .then(async (result: cameraPicker.PickerResult) => {
          if (result.resultCode !== 0 || result.resultUri === undefined) {
            resolve(null);
            return;
          }
          const frame = await this.decodePixels(result.resultUri);
          resolve(frame);
        })
        .catch((error: BusinessError) => {
          // 201 是权限被拒；其余按取消或失败处理，界面会退到粘贴链接。
          if (error.code === 201) {
            reject(new Error('camera_denied'));
            return;
          }
          resolve(null);
        })
        .finally(() => {
          try {
            // fileIo 的关闭是模块级函数，File 上没有 close 方法。
            if (file !== undefined) {
              fileIo.closeSync(file);
            }
          } catch (error) {
            // 关闭失败不影响结果，文件在下面照常删除。
          }
          try {
            fileIo.unlinkSync(targetPath);
          } catch (error) {
            // 临时文件删不掉只会多占一点沙盒空间，不阻塞配对。
          }
        });
    });
  }

  private async decodePixels(uri: string): Promise<QrFrame> {
    const source = image.createImageSource(uri);
    try {
      const pixelMap = await source.createPixelMap({
        desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
      });
      try {
        const info = await pixelMap.getImageInfo();
        const width = info.size.width;
        const height = info.size.height;
        const stride = info.stride > 0 ? info.stride : width * 4;
        const buffer = new ArrayBuffer(stride * height);
        await pixelMap.readPixelsToBuffer(buffer);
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

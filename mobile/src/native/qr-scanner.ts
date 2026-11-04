/**
 * [INPUT]: 依赖三端各自的 MonkeyQrScanner 原生模块；鸿蒙侧还用 jsQR 解码像素帧。
 *          Android: android/app/.../QrScannerModule.kt  → CameraX + ML Kit，返回字符串
 *          iOS: ios/MonkeyQrScanner/...                 → AVFoundation + Vision，返回字符串
 *          鸿蒙: harmony/entry/src/main/ets/qrscanner/  → 系统相机拍照，返回 RGBA 帧
 * [OUTPUT]: 提供 scan(): Promise<string | null>，null 表示用户取消。
 * [POS]: 扫码的平台边界；配对流程只消费字符串，不关心相机怎么实现。
 * [PROTOCOL]:
 *   1. 相机不是配对的前置条件：深链与手工粘贴都能完成同一件事，
 *      所以模块缺失或权限被拒时只抛可识别的错误，不阻断界面。
 *   2. 鸿蒙没有跨端可用的实时扫码 Kit（ScanKit 是闭源 Kit，OpenHarmony SDK 里没有），
 *      改为「系统相机拍照 → 原生读 RGBA → jsQR 解码」。因此鸿蒙分支的模块
 *      返回的是像素帧而不是字符串，形状差异只在这一层收敛。
 */

import jsQR from 'jsqr';
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';

/** 权限被拒：界面据此提示改用系统相机或粘贴链接。 */
export const QR_CAMERA_DENIED = 'camera_denied';
/** 平台没有扫码实现：界面隐藏扫码入口或降级为粘贴。 */
export const QR_UNAVAILABLE = 'qr_scanner_unavailable';

/** 鸿蒙原生返回的像素帧；stride 可能大于 width*4。 */
interface QrFrame {
  data: ArrayBuffer;
  width: number;
  height: number;
  stride: number;
}

interface QrScannerModule {
  scan(): Promise<string | QrFrame | null>;
}

function module(): QrScannerModule | null {
  const found = (NativeModules as Record<string, unknown>).MonkeyQrScanner;
  return found && typeof (found as QrScannerModule).scan === 'function'
    ? (found as QrScannerModule)
    : null;
}

export function qrScannerAvailable(): boolean {
  return module() !== null;
}

export async function scanQr(): Promise<string | null> {
  const found = module();
  if (!found) throw new Error(`${QR_UNAVAILABLE}:${Platform.OS}`);
  if (Platform.OS === 'android') {
    // Android 的运行时权限在 JS 侧申请：原生模块只检查结果，
    // 免得自己维护 onRequestPermissionsResult 回调。
    const result = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.CAMERA,
    );
    if (result !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new Error(QR_CAMERA_DENIED);
    }
  }
  const value = await found.scan();
  if (typeof value === 'string' || value === null) return value;
  // Platform.OS 的类型里没有 'harmony'（RNOH 才有），先取成字符串再比较。
  if (String(Platform.OS) === 'harmony') return decodeFrame(value);
  throw new Error(`${QR_UNAVAILABLE}:${Platform.OS}`);
}

/**
 * 把原生给的 RGBA 帧还原成连续像素再交给 jsQR。
 *
 * PixelMap 按行对齐，stride 常常大于 width*4；直接当连续 buffer 会让
 * 每行错位几个像素，二维码边界整体歪斜，jsQR 一行都解不出来。
 */
export function decodeFrame(frame: QrFrame): string | null {
  const { data, width, height, stride } = frame;
  if (
    !width ||
    !height ||
    stride < width * 4 ||
    data.byteLength < stride * height
  )
    return null;
  const source = new Uint8ClampedArray(data);
  let pixels: Uint8ClampedArray;
  if (stride === width * 4) {
    pixels = source;
  } else {
    pixels = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
      const from = row * stride;
      pixels.set(source.subarray(from, from + width * 4), row * width * 4);
    }
  }
  return jsQR(pixels, width, height)?.data ?? null;
}

/** 把原生错误归一成两个可判断的原因。 */
export function qrFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === QR_CAMERA_DENIED || message.includes(QR_CAMERA_DENIED))
    return QR_CAMERA_DENIED;
  return QR_UNAVAILABLE;
}

export type { QrFrame };

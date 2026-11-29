/**
 * [INPUT]: 依赖三端各自的 MonkeyQrScanner 原生模块；鸿蒙兜底路径还用 jsQR 解码像素帧。
 *          Android: android/app/.../QrScannerModule.kt  → CameraX + ML Kit，返回字符串
 *          iOS: ios/MonkeyQrScanner/...                 → 相机用 Vision、静态图片用 Core Image
 *          鸿蒙: harmony/entry/src/main/ets/qrscanner/  → ScanKit 系统扫码页返回字符串，
 *                ScanKit 不可用时退回系统相机拍照返回 RGBA 帧
 * [OUTPUT]: 提供 scan(): Promise<string | null>，null 表示用户取消。
 * [POS]: 扫码的平台边界；配对流程只消费字符串，不关心相机怎么实现。
 * [PROTOCOL]:
 *   1. 相机不是配对的前置条件：深链与手工粘贴都能完成同一件事，
 *      所以模块缺失或权限被拒时只抛可识别的错误，不阻断界面。
 *   2. 鸿蒙主路径是 ScanKit 的 scanBarcode.startScanForResult：系统扫码页的相机权限
 *      预授予，我们既不申请 CAMERA 也不自绘预览，返回值就是二维码原文。只有 ScanKit
 *      不可用（非 HMS 设备）时才退回「系统相机拍照 → 原生读 RGBA → jsQR 解码」，
 *      所以本文件仍要处理像素帧这一种形状。
 */

import jsQR from 'jsqr';
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { base64UrlEncode } from '../lib/encoding';

/** 权限被拒：界面据此提示改用系统相机或粘贴链接。 */
export const QR_CAMERA_DENIED = 'camera_denied';
/** 平台没有扫码实现：界面隐藏扫码入口或降级为粘贴。 */
export const QR_UNAVAILABLE = 'qr_scanner_unavailable';
/**
 * 拍到了照片但里面没有二维码。
 *
 * 与「用户取消」必须分开：取消是用户自己退出，界面不该报错；
 * 拍到了却解不出来是操作问题，要提示用户对准重试。
 * 早先两种情况都返回 null，表现成「拍完照片什么都没发生」。
 */
export const QR_NOT_FOUND = 'qr_not_found';
/** 拍照成功但读不出像素（解码失败）：属于实现/环境问题，提示重试。 */
export const QR_SCAN_FAILED = 'scan_failed';

/** 鸿蒙原生返回的像素帧；stride 可能大于 width*4。 */
interface QrFrame {
  data: ArrayBuffer;
  width: number;
  height: number;
  stride: number;
}

interface QrScannerModule {
  scan(): Promise<string | QrFrame | null | undefined>;
  decodeImage?(base64: string): Promise<string | QrFrame | null>;
  /** 关闭当前扫码界面（等同点「取消」），resolve(null)。 */
  cancel?(): void;
}

/**
 * 扫码界面是否开着。
 *
 * Android 的物理返回键到不了原生覆盖层的 OnBackPressedCallback：
 * Bridgeless 下 ReactHostImpl.onBackPressed() 直接把 hardwareBackPress
 * 发给 JS 并返回 true。所以返回键只能在 JS 里判断，见 App 的 BackHandler。
 */
let scanning = false;
const scanListeners = new Set<(active: boolean) => void>();

export function qrScanActive(): boolean {
  return scanning;
}

export function subscribeQrScan(listener: (active: boolean) => void): () => void {
  scanListeners.add(listener);
  return () => {
    scanListeners.delete(listener);
  };
}

function setScanning(next: boolean): void {
  if (scanning === next) return;
  scanning = next;
  for (const listener of [...scanListeners]) listener(next);
}

/** 关闭扫码界面；界面已经关掉时什么都不做。 */
export function cancelQrScan(): void {
  const found = module();
  try {
    found?.cancel?.();
  } catch {
    // 原生侧已经收尾：没有需要关闭的界面。
  }
}

/** Decode downloaded image bytes without opening a camera or asking for camera access. */
export async function decodeQrImage(bytes: Uint8Array): Promise<string | null> {
  const found = NativeModules.MonkeyQrScanner as QrScannerModule | undefined;
  if (!found?.decodeImage || !bytes.length) return null;
  const raw = base64UrlEncode(bytes).replace(/-/g, '+').replace(/_/g, '/');
  const base64 = raw + '='.repeat((4 - (raw.length % 4)) % 4);
  const value = await found.decodeImage(base64);
  if (value == null) return null;
  return typeof value === 'string' ? value : decodeFrame(value);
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
  setScanning(true);
  let value: string | QrFrame | null | undefined;
  try {
    value = await found.scan();
  } finally {
    setScanning(false);
  }
  // iOS resolves with nil on cancel, which the RN bridge can deliver as undefined.
  if (value == null) return null;
  if (typeof value === 'string') return value;
  // Platform.OS 的类型里没有 'harmony'（RNOH 才有），先取成字符串再比较。
  if (String(Platform.OS) === 'harmony') {
    const decoded = decodeFrame(value);
    // 帧拿到了却解不出码：这是「没对准/太模糊」，不能当成用户取消。
    if (decoded === null) throw new Error(QR_NOT_FOUND);
    return decoded;
  }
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

/**
 * 把原生错误归一成可判断的几个原因。
 *
 * 原生（鸿蒙）用 `decode_failed:...` / `picker_failed` / `camera_denied`
 * 表达不同失败，这里只暴露界面需要区分的三档：权限、没扫到码、其他失败。
 */
export function qrFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === QR_CAMERA_DENIED || message.includes(QR_CAMERA_DENIED))
    return QR_CAMERA_DENIED;
  if (message.includes(QR_NOT_FOUND)) return QR_NOT_FOUND;
  /*
    picker_failed 是「拍照没完成」，不是「打不开相机」——早先它落到
    QR_UNAVAILABLE，界面显示「暂时无法打开相机」，而相机其实已经开了。
  */
  if (
    message.startsWith('decode_failed') ||
    message.includes('picker_failed') ||
    code === QR_SCAN_FAILED
  )
    return QR_SCAN_FAILED;
  return QR_UNAVAILABLE;
}

export type { QrFrame };

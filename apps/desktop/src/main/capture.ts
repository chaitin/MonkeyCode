import type { NativeImage } from 'electron'
import type { WindowCapture } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'

// 反馈用的窗口截图：整窗按设备像素抓；太宽先缩到上限，PNG 超过反馈单张上限时改用 JPEG。
// 只用类型导入 Electron，编码策略可以在 Node 里直接测。

export type CaptureImage = Pick<NativeImage, 'getSize' | 'resize' | 'toPNG' | 'toJPEG'>

/** 与服务端反馈单张图片的上限一致 */
export const CAPTURE_MAX_BYTES = 5 * 1024 * 1024
/** 再宽的窗口也先缩到这个宽度；像素数因此远低于服务端 25M 的上限 */
export const CAPTURE_MAX_WIDTH = 2560
const JPEG_QUALITY = 85

export function encodeCapture(image: CaptureImage, limits = { maxBytes: CAPTURE_MAX_BYTES, maxWidth: CAPTURE_MAX_WIDTH }): WindowCapture {
  const { width, height } = image.getSize()
  if (!width || !height) throw new Error(ErrorCode.captureFailed)
  const source = width > limits.maxWidth ? image.resize({ width: limits.maxWidth }) : image
  const png = source.toPNG()
  if (png.byteLength && png.byteLength <= limits.maxBytes) return { mimeType: 'image/png', data: new Uint8Array(png) }
  const jpeg = source.toJPEG(JPEG_QUALITY)
  if (!jpeg.byteLength || jpeg.byteLength > limits.maxBytes) throw new Error(ErrorCode.captureFailed)
  return { mimeType: 'image/jpeg', data: new Uint8Array(jpeg) }
}

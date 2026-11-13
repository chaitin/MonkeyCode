/**
 * [INPUT]: 依赖本地图片加载入口和 sharp 的类型声明。
 * [OUTPUT]: 按原格式与 EXIF 规则归一图片；保留鸿蒙 JPEG 禁用策略。
 * [POS]: 图片导入的格式边界；无旋转需求时复用原始字节。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageProcessing } from '../media/image-processing.ts'

import type { Metadata } from 'sharp'

export const jpegEncoderUnavailable = (process.platform as string) === 'ohos'

export async function normalizeImportedImage(data: Buffer, metadata: Metadata) {
  // 不需要纠正 EXIF 方向时保留原始编码，避免 JPEG/WebP 转 PNG 膨胀或重复有损压缩。
  if (metadata.format !== 'gif' && (!metadata.orientation || metadata.orientation === 1)) {
    return { data, mimeType: `image/${metadata.format}`, width: metadata.width!, height: metadata.height! }
  }
  const image = (await imageProcessing.require())(data, { limitInputPixels: 20_000_000 }).rotate()
  // 鸿蒙上 JPEG 编码不可用，重编码一律出 PNG（体积比 JPEG 大，但只影响需要纠正 EXIF 方向的导入）。
  if (metadata.format === 'jpeg') {
    if (jpegEncoderUnavailable) image.png()
    else image.jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
  } else if (metadata.format === 'gif') image.png()
  const output = await image.toBuffer({ resolveWithObject: true })
  return { data: output.data, mimeType: `image/${output.info.format}`, width: output.info.width, height: output.info.height }
}

/**
 * [INPUT]: 依赖操作内 sharp 导入、固定图片预算与纯截图像素判断。
 * [OUTPUT]: 执行加载探测、PPT 归一化及备用截图编码；不读写工作区。
 * [POS]: 单用途辅助进程的原生边界；像素参数与原桌面实现一致。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageUnavailable, imageCapabilityFailure, type SharpPreflight } from '@monkeyai/protocol'
import { visuallyBlank, isTransparent } from '../main/preview-image'
import { IMAGE_LIMITS, imageJobError, isImageJob, isImageResult, type ImageJob, type ImageResults } from './protocol'

type Sharp = typeof import('sharp').default
export function createImageOperations(load: () => Promise<Sharp> = () => import('sharp').then(module => module.default), jpegAvailable = (process.platform as string) !== 'ohos', log: (line: string) => void = () => {}) {
  let ready: Promise<Sharp> | undefined
  const sharp = () => ready ??= (async () => {
    try { return await load() } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log(`sharp load failed: ${message.slice(0, 4000)}`)
      const cpu = message.includes('Unsupported CPU') && message.includes('Linux x64 require v2 microarchitecture')
      throw imageUnavailable('desktop_image', cpu ? 'unsupported_cpu' : 'load_failed', error)
    }
  })()
  const probe = async (): Promise<SharpPreflight> => {
    try {
      const image = await sharp()
      const png = await image({ create: { width: 2, height: 2, channels: 4, background: '#123456' } }).png().toBuffer()
      const decoded = await image(png).raw().toBuffer({ resolveWithObject: true })
      if (decoded.info.width !== 2 || decoded.info.height !== 2) return { state: 'failed', reason: 'probe_failed' }
      return { state: 'passed' }
    } catch (error) {
      const reason = imageCapabilityFailure(error)?.reason
      return { state: 'failed', reason: reason === 'unsupported_cpu' || reason === 'load_failed' ? reason : 'probe_failed' }
    }
  }
  return async <T extends ImageJob>(job: T): Promise<ImageResults[T['type']]> => {
    if (!isImageJob(job)) throw imageJobError('image_resource_limit')
    let result: ImageResults[keyof ImageResults]
    if (job.type === 'probe') result = await probe()
    else {
      const image = await sharp()
      const input = (data: Uint8Array) => image(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { limitInputPixels: IMAGE_LIMITS.pixels })
      if (job.type === 'preparePptxImages') {
        const bitmap = (data: Uint8Array) => input(data).resize(960, 540, { fit: 'fill' }).flatten({ background: '#ffffff' }).removeAlpha().blur(1).raw().toBuffer()
        const sourceBitmap = await bitmap(job.source)
        const renderedBitmap = await bitmap(job.rendered)
        const sourcePng = await input(job.source).resize(960, 540).png().toBuffer()
        result = { sourceBitmap, renderedBitmap, sourcePng }
      } else {
        const decoded = await input(job.png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
        if (decoded.info.width !== job.width || decoded.info.height !== job.height) throw imageJobError('html_preview_unavailable')
        if (visuallyBlank(job.width, job.height, decoded.data)) throw imageJobError('canvas_preview_blank')
        result = isTransparent(decoded.data) || !jpegAvailable
          ? { mimeType: 'image/png', data: job.png }
          : { mimeType: 'image/jpeg', data: await input(job.png).jpeg({ quality: 95 }).toBuffer() }
      }
    }
    if (!isImageResult(job.type, result)) throw imageJobError('image_resource_limit')
    return result as ImageResults[T['type']]
  }
}

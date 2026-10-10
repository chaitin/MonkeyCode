import sharp from 'sharp'
import { MediaProviderError } from './errors.ts'
import type { GeneratedImage } from './types.ts'
import { chromaBackgroundAlpha, type ChromaKey } from './chroma-key.ts'
import type { MediaSource } from './types.ts'

const MAX_PIXELS = 20_000_000

export async function normalizeImage(source: MediaSource): Promise<MediaSource> {
  const metadata = await sharp(source.data, { limitInputPixels: MAX_PIXELS }).metadata()
  if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_PIXELS) throw new MediaProviderError('invalid_media_source')
  const data = await sharp(source.data, { limitInputPixels: MAX_PIXELS }).rotate().png().toBuffer()
  return { data, mimeType: 'image/png', ...(source.sourcePath ? { sourcePath: source.sourcePath } : {}) }
}

export async function imageDimensions(data: Buffer): Promise<{ width: number; height: number }> {
  const metadata = await sharp(data, { limitInputPixels: MAX_PIXELS }).metadata()
  if (!metadata.width || !metadata.height) throw new MediaProviderError('invalid_generated_image')
  return { width: metadata.width, height: metadata.height }
}

/** A chroma canvas gives image models an unambiguous background while the original alpha remains authoritative. */
export async function prepareUpscaleSource(source: MediaSource, background: ChromaKey = [0, 255, 0]): Promise<{ source: MediaSource; isCutout: boolean }> {
  const normalized = await normalizeImage(source)
  const alpha = await sharp(normalized.data, { limitInputPixels: MAX_PIXELS }).ensureAlpha().extractChannel('alpha').raw().toBuffer()
  if (!alpha.some(value => value < 255)) return { source: normalized, isCutout: false }
  const data = await sharp(normalized.data, { limitInputPixels: MAX_PIXELS })
    .flatten({ background: { r: background[0], g: background[1], b: background[2] } })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer()
  return { source: { ...normalized, data }, isCutout: true }
}

/** Upscaling may refine color detail, but it must never add or remove visible regions from a cutout. */
export async function preserveSourceAlpha(image: GeneratedImage, source: MediaSource): Promise<GeneratedImage> {
  const generated = await sharp(image.data, { limitInputPixels: MAX_PIXELS }).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true })
  if (!generated.info.width || !generated.info.height || generated.info.width * generated.info.height > MAX_PIXELS) throw new MediaProviderError('invalid_generated_image')
  const sourceAlpha = await sharp(source.data, { limitInputPixels: MAX_PIXELS }).rotate().ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true })
  const alpha = sourceAlpha.info.width === generated.info.width && sourceAlpha.info.height === generated.info.height
    ? sourceAlpha.data
    : await sharp(sourceAlpha.data, { raw: sourceAlpha.info }).resize(generated.info.width, generated.info.height, { fit: 'fill', kernel: 'nearest' }).extractChannel(0).raw().toBuffer()
  const data = await sharp(generated.data, { raw: generated.info }).joinChannel(alpha, { raw: { width: generated.info.width, height: generated.info.height, channels: 1 } }).png().toBuffer()
  return { ...image, data, mimeType: 'image/png' }
}

export async function chromaKeyToAlpha(image: GeneratedImage, source?: MediaSource, key: ChromaKey = [0, 255, 0], options: { trustNativeAlpha?: boolean | 'validated' } = {}): Promise<GeneratedImage> {
  const metadata = await sharp(image.data, { limitInputPixels: MAX_PIXELS }).metadata()
  if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_PIXELS) throw new MediaProviderError('invalid_generated_image')
  const { data, info } = await sharp(image.data, { limitInputPixels: MAX_PIXELS }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  // Native alpha is authoritative only when the caller permits it and the provider returned a usable matte.
  const hasNativeTransparency = metadata.hasAlpha && data.some((value, index) => index % info.channels === 3 && value === 0)
  const useNativeAlpha = hasNativeTransparency && options.trustNativeAlpha !== false
    && (options.trustNativeAlpha !== 'validated' || validNativeAlpha(data, info.width, info.height, info.channels))
  if (useNativeAlpha) {
    const output = source ? await applyAlphaToSource(source.data, data, info.width, info.height, info.channels) : await sharp(data, { raw: info }).png().toBuffer()
    return { ...image, data: output, mimeType: 'image/png' }
  }
  const matte = chromaBackgroundAlpha(data, info.width, info.height, info.channels, key)
  if (matte.backgroundRatio < 0.05) throw new MediaProviderError('media_cutout_chroma_missing')
  let transparentPixels = 0
  for (let pixel = 0; pixel < matte.alpha.length; pixel++) {
    data[pixel * info.channels + 3] = matte.alpha[pixel]!
    if (matte.alpha[pixel] === 0) transparentPixels++
  }
  if (transparentPixels < matte.alpha.length * 0.05) throw new MediaProviderError('media_cutout_background_insufficient')

  const output = source ? await applyAlphaToSource(source.data, data, info.width, info.height, info.channels) : await sharp(data, { raw: info }).png().toBuffer()
  return { data: output, mimeType: 'image/png', ...(image.revisedPrompt ? { revisedPrompt: image.revisedPrompt } : {}) }
}

function validNativeAlpha(data: Buffer, width: number, height: number, channels: number): boolean {
  const count = width * height
  let transparent = 0, opaque = 0, partial = 0
  for (let pixel = 0; pixel < count; pixel++) {
    const alpha = data[pixel * channels + 3]!
    if (alpha <= 8) transparent++
    else if (alpha >= 247) opaque++
    else partial++
  }
  return transparent >= count * 0.05 && opaque >= count * 0.01 && partial <= count * 0.5
}

async function applyAlphaToSource(sourceData: Buffer, keyedData: Buffer, keyedWidth: number, keyedHeight: number, keyedChannels: number): Promise<Buffer> {
  const source = await sharp(sourceData, { limitInputPixels: MAX_PIXELS }).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const alpha = Buffer.allocUnsafe(keyedWidth * keyedHeight)
  for (let pixel = 0; pixel < alpha.length; pixel++) alpha[pixel] = keyedData[pixel * keyedChannels + 3]!
  const resizedAlpha = keyedWidth === source.info.width && keyedHeight === source.info.height
    ? alpha
    : await sharp(alpha, { raw: { width: keyedWidth, height: keyedHeight, channels: 1 } }).resize(source.info.width, source.info.height, { fit: 'fill' }).raw().toBuffer()
  for (let pixel = 0; pixel < resizedAlpha.length; pixel++) {
    const offset = pixel * source.info.channels
    source.data[offset + 3] = Math.round(source.data[offset + 3]! * resizedAlpha[pixel]! / 255)
  }
  return sharp(source.data, { raw: source.info }).png().toBuffer()
}

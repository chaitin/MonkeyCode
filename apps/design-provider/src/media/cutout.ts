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

/** Fast path for existing alpha or a flat, edge-connected background. Returns undefined when confidence is low. */
export async function tryLocalBackgroundRemoval(source: MediaSource, options: { requireSingleForeground?: boolean } = {}): Promise<GeneratedImage | undefined> {
  const original = await sharp(source.data, { limitInputPixels: MAX_PIXELS }).rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width, height, channels } = original.info
  if (!width || !height || width * height > MAX_PIXELS) return undefined
  const count = width * height
  let transparent = 0, opaque = 0
  for (let pixel = 0; pixel < count; pixel++) {
    const alpha = original.data[pixel * channels + 3]!
    if (alpha <= 8) transparent++
    else if (alpha >= 247) opaque++
  }
  if (transparent >= count * 0.01 && opaque >= count * 0.01) {
    if (options.requireSingleForeground && !hasSingleForeground(original.data, width, height, channels)) return undefined
    return { data: await sharp(original.data, { raw: original.info }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer(), mimeType: 'image/png' }
  }

  // A large subject may occupy most of the border (for example a rounded-square app icon), while the corners still reveal its flat background.
  const corners: number[] = [], patchWidth = Math.max(2, Math.ceil(width * 0.06)), patchHeight = Math.max(2, Math.ceil(height * 0.06))
  for (const startY of [0, Math.max(0, height - patchHeight)]) for (const startX of [0, Math.max(0, width - patchWidth)]) {
    for (let y = startY; y < Math.min(height, startY + patchHeight); y++) for (let x = startX; x < Math.min(width, startX + patchWidth); x++) corners.push(y * width + x)
  }
  const background = ([0, 1, 2] as const).map(channel => median(corners.map(pixel => original.data[pixel * channels + channel]!))) as unknown as ChromaKey
  const distance = (pixel: number) => {
    const offset = pixel * channels
    return Math.hypot(original.data[offset]! - background[0], original.data[offset + 1]! - background[1], original.data[offset + 2]! - background[2])
  }
  const cornerDistances = corners.map(distance).sort((a, b) => a - b)
  const cornerP90 = cornerDistances[Math.floor((cornerDistances.length - 1) * 0.9)] ?? Infinity
  if (cornerP90 > 24) return undefined
  const coreDistance = Math.max(18, cornerP90 + 6), edgeDistance = Math.min(90, coreDistance + 42)
  const marked = new Uint8Array(count), queue = new Int32Array(count)
  let head = 0, tail = 0
  const add = (pixel: number, limit = edgeDistance) => {
    if (marked[pixel] || distance(pixel) > limit) return
    marked[pixel] = 1
    queue[tail++] = pixel
  }
  for (let x = 0; x < width; x++) { add(x, coreDistance); add((height - 1) * width + x, coreDistance) }
  for (let y = 1; y < height - 1; y++) { add(y * width, coreDistance); add(y * width + width - 1, coreDistance) }
  while (head < tail) {
    const pixel = queue[head++]!, x = pixel % width
    if (pixel >= width) add(pixel - width)
    if (pixel < width * (height - 1)) add(pixel + width)
    if (x) add(pixel - 1)
    if (x + 1 < width) add(pixel + 1)
  }
  if (tail < count * 0.01 || tail > count * 0.99) return undefined

  let boundary = 0, sharpBoundary = 0
  const inspect = (from: number, to: number) => {
    if (!marked[from] || marked[to]) return
    boundary++
    if (distance(to) >= edgeDistance + 20) sharpBoundary++
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pixel = y * width + x
    if (x + 1 < width) { inspect(pixel, pixel + 1); inspect(pixel + 1, pixel) }
    if (y + 1 < height) { inspect(pixel, pixel + width); inspect(pixel + width, pixel) }
  }
  if (boundary < 8 || sharpBoundary / boundary < 0.55) return undefined

  let fullyTransparent = 0, surviving = 0
  for (let pixel = 0; pixel < count; pixel++) {
    if (!marked[pixel]) { surviving++; continue }
    const value = distance(pixel)
    const matte = value <= coreDistance ? 0 : Math.round(255 * (value - coreDistance) / (edgeDistance - coreDistance))
    const offset = pixel * channels + 3
    original.data[offset] = Math.round(original.data[offset]! * Math.max(0, Math.min(255, matte)) / 255)
    if (original.data[offset] === 0) fullyTransparent++
  }
  if (fullyTransparent < count * 0.01 || surviving < count * 0.01) return undefined
  if (options.requireSingleForeground && !hasSingleForeground(original.data, width, height, channels)) return undefined
  return { data: await sharp(original.data, { raw: original.info }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer(), mimeType: 'image/png' }
}

/** Rejects masks that technically contain alpha but leave model artifacts attached to the image border. */
export async function validateTransparentCutout(image: GeneratedImage): Promise<void> {
  const { data, info } = await sharp(image.data, { limitInputPixels: MAX_PIXELS }).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const count = info.width * info.height, channels = info.channels
  let transparent = 0, visible = 0, border = 0, transparentBorder = 0, fullRows = 0
  for (let y = 0; y < info.height; y++) {
    let rowVisible = 0
    for (let x = 0; x < info.width; x++) {
      const alpha = data[(y * info.width + x) * channels + 3]!
      if (alpha <= 32) transparent++; else { visible++; rowVisible++ }
      if (x === 0 || y === 0 || x === info.width - 1 || y === info.height - 1) { border++; if (alpha <= 32) transparentBorder++ }
    }
    if (rowVisible >= info.width * 0.98) fullRows++
  }
  if (transparent < count * 0.01 || visible < count * 0.01 || border === 0 || transparentBorder / border < 0.8 || fullRows > Math.max(2, info.height * 0.01)) {
    throw new MediaProviderError('media_cutout_quality_failed')
  }
}

function hasSingleForeground(data: Buffer, width: number, height: number, channels: number): boolean {
  const count = width * height, seen = new Uint8Array(count), queue = new Int32Array(count), minimum = Math.max(4, Math.floor(count * 0.002))
  let substantial = 0
  for (let start = 0; start < count; start++) {
    if (seen[start] || data[start * channels + 3]! <= 128) continue
    let head = 0, tail = 0, size = 0
    seen[start] = 1; queue[tail++] = start
    while (head < tail) {
      const pixel = queue[head++]!, x = pixel % width; size++
      const add = (next: number) => { if (!seen[next] && data[next * channels + 3]! > 128) { seen[next] = 1; queue[tail++] = next } }
      if (pixel >= width) add(pixel - width)
      if (pixel < width * (height - 1)) add(pixel + width)
      if (x) add(pixel - 1)
      if (x + 1 < width) add(pixel + 1)
    }
    if (size >= minimum && ++substantial > 1) return false
  }
  return substantial === 1
}

function median(values: number[]): number {
  values.sort((a, b) => a - b)
  return values[Math.floor(values.length / 2)] ?? 0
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

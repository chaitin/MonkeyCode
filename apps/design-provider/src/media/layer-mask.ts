/**
 * [INPUT]: 依赖本地图片加载入口、媒体字节与现有业务参数。
 * [OUTPUT]: 提供图层蒙版与背景准备；保留原像素算法与参数。
 * [POS]: 设计图片操作；操作内获取 sharp，模块求值不加载原生绑定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageProcessing } from './image-processing.ts'
import { chromaBackgroundAlpha, type ChromaKey } from './chroma-key.ts'
import type { GeneratedImage } from './types.ts'
import type { LayerSpec } from './layer-plan.ts'
import type { MediaSource } from './types.ts'

const MAX_PIXELS = 20_000_000

/** Original RGB is retained except where an excluded upper layer occluded reconstructed target pixels. */
export async function extractMaskedLayer(source: MediaSource, isolated: GeneratedImage, expected?: LayerSpec['bounds'], exclusions: GeneratedImage[] = [], key?: ChromaKey): Promise<GeneratedImage> {
  const original = await (await imageProcessing.require())(source.data, { limitInputPixels: MAX_PIXELS }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const generated = await (await imageProcessing.require())(isolated.data, { limitInputPixels: MAX_PIXELS }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  const background = key
    ? chromaBackgroundAlpha(generated.data, generated.info.width, generated.info.height, generated.info.channels, key)
    : bestLegacyBackground(generated.data, generated.info.width, generated.info.height, generated.info.channels)
  if (background.backgroundRatio < 0.03) throw new Error('图层隔离结果没有形成可识别的纯色背景')
  const alpha = await resizeAlpha(background.alpha, generated.info.width, generated.info.height, original.info.width, original.info.height)
  const bounds = alphaBounds(alpha, original.info.width, original.info.height)
  if (!bounds) throw new Error('图层隔离结果为空：模型没有识别到该元素')
  if (bounds.visible > alpha.length * 0.98) throw new Error('图层隔离结果混入过多内容：未形成单一元素')
  if (expected) validatePlacement(alpha, original.info.width, original.info.height, bounds, expected)
  if (exclusions.length) {
    const replacement = await (await imageProcessing.require())(isolated.data, { limitInputPixels: MAX_PIXELS }).removeAlpha().toColourspace('srgb').resize(original.info.width, original.info.height, { fit: 'fill' }).raw().toBuffer()
    const excluded = await combinedAlpha(exclusions, original.info.width, original.info.height)
    for (let pixel = 0; pixel < alpha.length; pixel++) if (excluded[pixel]! > 8 && alpha[pixel]! > 8) {
      original.data[pixel * 4] = replacement[pixel * 3]!
      original.data[pixel * 4 + 1] = replacement[pixel * 3 + 1]!
      original.data[pixel * 4 + 2] = replacement[pixel * 3 + 2]!
    }
  }
  for (let pixel = 0; pixel < alpha.length; pixel++) original.data[pixel * 4 + 3] = Math.round(original.data[pixel * 4 + 3]! * alpha[pixel]! / 255)
  return { data: await (await imageProcessing.require())(original.data, { raw: original.info }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer(), mimeType: 'image/png' }
}

async function combinedAlpha(images: GeneratedImage[], width: number, height: number): Promise<Buffer> {
  const result = Buffer.alloc(width * height)
  for (const image of images) {
    const alpha = await (await imageProcessing.require())(image.data, { limitInputPixels: MAX_PIXELS }).ensureAlpha().extractChannel('alpha').resize(width, height, { fit: 'fill' }).raw().toBuffer()
    for (let pixel = 0; pixel < result.length; pixel++) result[pixel] = Math.max(result[pixel]!, alpha[pixel]!)
  }
  return result
}

export async function extractBoundedSubject(source: MediaSource, bounds: NonNullable<LayerSpec['bounds']>): Promise<GeneratedImage> {
  const original = await (await imageProcessing.require())(source.data, { limitInputPixels: MAX_PIXELS }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width, height } = original.info, margin = 0.025
  const left = Math.max(0, Math.floor((bounds.x - margin) * width)), top = Math.max(0, Math.floor((bounds.y - margin) * height))
  const right = Math.min(width, Math.ceil((bounds.x + bounds.width + margin) * width)), bottom = Math.min(height, Math.ceil((bounds.y + bounds.height + margin) * height))
  const cropWidth = right - left, cropHeight = bottom - top
  if (cropWidth < 3 || cropHeight < 3) throw new Error('识别到的主体区域过小')
  const alpha = Buffer.alloc(width * height)
  const seen = new Uint8Array(cropWidth * cropHeight), queue = new Int32Array(cropWidth * cropHeight)
  const border: Array<[number, number, number]> = []
  const color = (x: number, y: number): [number, number, number] => { const offset = ((top + y) * width + left + x) * 4; return [original.data[offset]!, original.data[offset + 1]!, original.data[offset + 2]!] }
  for (let x = 0; x < cropWidth; x++) { border.push(color(x, 0)); border.push(color(x, cropHeight - 1)) }
  for (let y = 1; y < cropHeight - 1; y++) { border.push(color(0, y)); border.push(color(cropWidth - 1, y)) }
  let head = 0, tail = 0
  const background = (x: number, y: number) => {
    const [r, g, b] = color(x, y)
    let nearest = Infinity
    for (let i = 0; i < border.length; i += Math.max(1, Math.floor(border.length / 128))) {
      const sample = border[i]!, dr = r - sample[0], dg = g - sample[1], db = b - sample[2]
      nearest = Math.min(nearest, dr * dr + dg * dg + db * db)
    }
    return nearest < 52 * 52
  }
  const add = (x: number, y: number) => { const index = y * cropWidth + x; if (!seen[index] && background(x, y)) { seen[index] = 1; queue[tail++] = index } }
  for (let x = 0; x < cropWidth; x++) { add(x, 0); add(x, cropHeight - 1) }
  for (let y = 1; y < cropHeight - 1; y++) { add(0, y); add(cropWidth - 1, y) }
  while (head < tail) {
    const index = queue[head++]!, x = index % cropWidth, y = Math.floor(index / cropWidth)
    if (x) add(x - 1, y); if (x + 1 < cropWidth) add(x + 1, y)
    if (y) add(x, y - 1); if (y + 1 < cropHeight) add(x, y + 1)
  }
  for (let y = 0; y < cropHeight; y++) for (let x = 0; x < cropWidth; x++) {
    const local = y * cropWidth + x
    if (!seen[local]) alpha[(top + y) * width + left + x] = 255
  }
  const visible = retainLargestComponent(alpha, width, height, left, top, right, bottom)
  if (visible < cropWidth * cropHeight * 0.005 || visible > cropWidth * cropHeight * 0.9) throw new Error('主体边界兜底未能区分前景和背景')
  for (let pixel = 0; pixel < alpha.length; pixel++) original.data[pixel * 4 + 3] = Math.round(original.data[pixel * 4 + 3]! * alpha[pixel]! / 255)
  return { data: await (await imageProcessing.require())(original.data, { raw: original.info }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer(), mimeType: 'image/png' }
}

function retainLargestComponent(alpha: Buffer, width: number, height: number, left: number, top: number, right: number, bottom: number): number {
  const seen = new Uint8Array(width * height), queue = new Int32Array((right - left) * (bottom - top))
  let best: number[] = []
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const start = y * width + x
    if (!alpha[start] || seen[start]) continue
    let head = 0, tail = 0
    const component: number[] = []
    seen[start] = 1; queue[tail++] = start
    while (head < tail) {
      const index = queue[head++]!, px = index % width, py = Math.floor(index / width)
      component.push(index)
      const add = (next: number) => { if (alpha[next] && !seen[next]) { seen[next] = 1; queue[tail++] = next } }
      if (px > left) add(index - 1); if (px + 1 < right) add(index + 1)
      if (py > top) add(index - width); if (py + 1 < bottom) add(index + width)
    }
    if (component.length > best.length) best = component
  }
  alpha.fill(0)
  for (const index of best) alpha[index] = 255
  return best.length
}

export async function prepareBackgroundLayer(source: MediaSource, generated: GeneratedImage): Promise<GeneratedImage> {
  const sourceSize = await (await imageProcessing.require())(source.data, { limitInputPixels: MAX_PIXELS }).metadata()
  const generatedSize = await (await imageProcessing.require())(generated.data, { limitInputPixels: MAX_PIXELS }).metadata()
  if (!sourceSize.width || !sourceSize.height || !generatedSize.width || !generatedSize.height) throw new Error('invalid_generated_image')
  return { ...generated, data: await (await imageProcessing.require())(generated.data, { limitInputPixels: MAX_PIXELS }).resize(sourceSize.width, sourceSize.height, { fit: 'fill' }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer(), mimeType: 'image/png' }
}

function bestLegacyBackground(data: Buffer, width: number, height: number, channels: number): { alpha: Buffer; backgroundRatio: number } {
  const green = connectedBackgroundAlpha(data, width, height, channels, 'green')
  const white = connectedBackgroundAlpha(data, width, height, channels, 'white')
  return green.backgroundRatio >= white.backgroundRatio ? green : white
}

function connectedBackgroundAlpha(data: Buffer, width: number, height: number, channels: number, mode: 'green' | 'white'): { alpha: Buffer; backgroundRatio: number } {
  const count = width * height, alpha = Buffer.alloc(count, 255), seen = new Uint8Array(count), queue = new Int32Array(count)
  let head = 0, tail = 0
  const candidate = (index: number) => {
    const offset = index * channels, r = data[offset]!, g = data[offset + 1]!, b = data[offset + 2]!
    return mode === 'white'
      ? Math.min(r, g, b) >= 205 && Math.max(r, g, b) - Math.min(r, g, b) <= 55
      : g >= 145 && g - Math.max(r, b) >= 55
  }
  const add = (index: number) => { if (!seen[index] && candidate(index)) { seen[index] = 1; queue[tail++] = index } }
  for (let x = 0; x < width; x++) { add(x); add((height - 1) * width + x) }
  for (let y = 1; y < height - 1; y++) { add(y * width); add(y * width + width - 1) }
  while (head < tail) {
    const index = queue[head++]!, x = index % width, y = Math.floor(index / width)
    alpha[index] = 0
    if (x) add(index - 1); if (x + 1 < width) add(index + 1)
    if (y) add(index - width); if (y + 1 < height) add(index + width)
  }
  return { alpha, backgroundRatio: tail / count }
}

function alphaBounds(alpha: Buffer, width: number, height: number): { x: number; y: number; width: number; height: number; visible: number } | null {
  let left = width, top = height, right = -1, bottom = -1, visible = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (alpha[y * width + x]! <= 8) continue
    visible++; left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y)
  }
  return right < left ? null : { x: left / width, y: top / height, width: (right - left + 1) / width, height: (bottom - top + 1) / height, visible }
}

function validatePlacement(alpha: Buffer, width: number, height: number, actual: NonNullable<ReturnType<typeof alphaBounds>>, expected: NonNullable<LayerSpec['bounds']>): void {
  const actualCenter = { x: actual.x + actual.width / 2, y: actual.y + actual.height / 2 }
  const expectedCenter = { x: expected.x + expected.width / 2, y: expected.y + expected.height / 2 }
  if (Math.abs(actualCenter.x - expectedCenter.x) > Math.max(0.18, expected.width * 0.5) || Math.abs(actualCenter.y - expectedCenter.y) > Math.max(0.18, expected.height * 0.5)) throw new Error('图层隔离结果位置发生明显漂移')
  if (actual.width / expected.width < 0.3 || actual.width / expected.width > 2.5 || actual.height / expected.height < 0.3 || actual.height / expected.height > 2.5) throw new Error('图层隔离结果尺寸与识别元素不一致')
  const margin = 0.12, left = Math.max(0, expected.x - margin), top = Math.max(0, expected.y - margin), right = Math.min(1, expected.x + expected.width + margin), bottom = Math.min(1, expected.y + expected.height + margin)
  let outside = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha[y * width + x]! > 8 && (x / width < left || x / width > right || y / height < top || y / height > bottom)) outside++
  if (outside > actual.visible * 0.25) throw new Error('图层隔离结果混入了目标区域外的元素')
}

async function resizeAlpha(alpha: Buffer, width: number, height: number, targetWidth: number, targetHeight: number): Promise<Buffer> {
  return (await imageProcessing.require())(alpha, { raw: { width, height, channels: 1 } }).resize(targetWidth, targetHeight, { fit: 'fill' }).toColourspace('b-w').raw().toBuffer()
}


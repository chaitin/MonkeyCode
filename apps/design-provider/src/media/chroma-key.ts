/**
 * [INPUT]: 依赖本地图片加载入口、媒体字节与现有业务参数。
 * [OUTPUT]: 提供色键排序与透明像素分析；保留原像素算法与参数。
 * [POS]: 设计图片操作；操作内获取 sharp，模块求值不加载原生绑定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageProcessing } from './image-processing.ts'
import type { GeneratedImage } from './types.ts'
import type { LayerSpec } from './layer-plan.ts'
import type { MediaSource } from './types.ts'

const MAX_PIXELS = 20_000_000
const EXACT_DISTANCE = 32
const BORDER_DISTANCE = 72
const EDGE_DISTANCE = 112

export type ChromaKey = readonly [number, number, number]

const CANDIDATES: readonly ChromaKey[] = [
  [0, 255, 0],
  [255, 0, 255],
  [0, 255, 255],
  [0, 0, 255],
]

export function chromaKeyHex(key: ChromaKey): string {
  return `#${key.map(value => value.toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

/** Ranks saturated key colors by their distance from the current layer's still-visible source pixels. */
export async function rankChromaKeys(source: MediaSource, bounds?: LayerSpec['bounds'], exclusions: GeneratedImage[] = []): Promise<ChromaKey[]> {
  const original = await (await imageProcessing.require())(source.data, { limitInputPixels: MAX_PIXELS }).rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width, height, channels } = original.info
  const left = bounds ? Math.max(0, Math.floor(bounds.x * width)) : 0
  const top = bounds ? Math.max(0, Math.floor(bounds.y * height)) : 0
  const right = bounds ? Math.min(width, Math.ceil((bounds.x + bounds.width) * width)) : width
  const bottom = bounds ? Math.min(height, Math.ceil((bounds.y + bounds.height) * height)) : height
  const excluded = await exclusionAlpha(exclusions, width, height)
  const area = Math.max(1, (right - left) * (bottom - top))
  const stride = Math.max(1, Math.floor(Math.sqrt(area / 80_000)))
  const samples: ChromaKey[] = []
  for (let y = top; y < bottom; y += stride) for (let x = left; x < right; x += stride) {
    const pixel = y * width + x
    if (excluded?.[pixel]! > 8) continue
    const offset = pixel * channels
    if (original.data[offset + 3]! <= 8) continue
    samples.push([original.data[offset]!, original.data[offset + 1]!, original.data[offset + 2]!])
  }
  if (!samples.length) return [...CANDIDATES]
  return [...CANDIDATES].sort((leftKey, rightKey) => keyScore(samples, rightKey) - keyScore(samples, leftKey))
}

/** Builds a matte from exact key pixels everywhere and feathered key pixels connected to those seeds. */
export function chromaBackgroundAlpha(data: Buffer, width: number, height: number, channels: number, key: ChromaKey): { alpha: Buffer; backgroundRatio: number; background: ChromaKey } {
  const count = width * height
  const observedKey = resolveObservedKey(data, width, height, channels, key)
  const alpha = Buffer.alloc(count, 255)
  const marked = new Uint8Array(count)
  const queue = new Int32Array(count)
  let head = 0, tail = 0
  const distanceAt = (pixel: number) => {
    const offset = pixel * channels
    return colorDistance(data[offset]!, data[offset + 1]!, data[offset + 2]!, observedKey)
  }
  const add = (pixel: number, limit: number) => {
    if (marked[pixel] || distanceAt(pixel) > limit) return
    marked[pixel] = 1
    queue[tail++] = pixel
  }
  // Exact generated key is safe globally because key selection avoids colors present in this layer.
  for (let pixel = 0; pixel < count; pixel++) add(pixel, EXACT_DISTANCE)
  for (let x = 0; x < width; x++) { add(x, BORDER_DISTANCE); add((height - 1) * width + x, BORDER_DISTANCE) }
  for (let y = 1; y < height - 1; y++) { add(y * width, BORDER_DISTANCE); add(y * width + width - 1, BORDER_DISTANCE) }
  while (head < tail) {
    const pixel = queue[head++]!, x = pixel % width
    if (pixel >= width) add(pixel - width, EDGE_DISTANCE)
    if (pixel < width * (height - 1)) add(pixel + width, EDGE_DISTANCE)
    if (x > 0) add(pixel - 1, EDGE_DISTANCE)
    if (x + 1 < width) add(pixel + 1, EDGE_DISTANCE)
  }
  for (let pixel = 0; pixel < count; pixel++) if (marked[pixel]) {
    const distance = distanceAt(pixel)
    alpha[pixel] = distance <= EXACT_DISTANCE ? 0 : Math.round(255 * (distance - EXACT_DISTANCE) / (EDGE_DISTANCE - EXACT_DISTANCE))
  }
  return { alpha, backgroundRatio: tail / count, background: observedKey }
}

/** Hidden RGB is evidence of a removed chroma field only when a stable saturated color dominates transparent samples. */
export function inferTransparentChromaKey(data: Buffer, width: number, height: number, channels: number): ChromaKey | undefined {
  const bins = new Uint32Array(4096), sums = new Uint32Array(4096 * 3)
  const step = Math.max(1, Math.ceil(width * height / 16_384))
  let samples = 0, dominant = 0
  for (let pixel = 0; pixel < width * height; pixel += step) {
    const offset = pixel * channels
    if (data[offset + 3] !== 0) continue
    samples++
    const r = data[offset]!, g = data[offset + 1]!, b = data[offset + 2]!
    if (Math.max(r, g, b) - Math.min(r, g, b) < 96) continue
    const bin = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4)
    bins[bin] = bins[bin]! + 1
    sums[bin * 3] = sums[bin * 3]! + r
    sums[bin * 3 + 1] = sums[bin * 3 + 1]! + g
    sums[bin * 3 + 2] = sums[bin * 3 + 2]! + b
    if (bins[bin]! > bins[dominant]!) dominant = bin
  }
  if (samples < 16 || bins[dominant]! < samples * 0.75) return undefined
  return [0, 1, 2].map(channel => Math.round(sums[dominant * 3 + channel]! / bins[dominant]!)) as unknown as ChromaKey
}

export function colorDistance(red: number, green: number, blue: number, key: ChromaKey): number {
  return Math.hypot(red - key[0], green - key[1], blue - key[2])
}

function resolveObservedKey(data: Buffer, width: number, height: number, channels: number, requested: ChromaKey): ChromaKey {
  const border: number[] = []
  for (let x = 0; x < width; x++) { border.push(x); if (height > 1) border.push((height - 1) * width + x) }
  for (let y = 1; y < height - 1; y++) { border.push(y * width); if (width > 1) border.push(y * width + width - 1) }
  // The painted key can cover less than 15% of a tightly framed image, but should still dominate its border.
  const borderKey = observedMedian(data, border, channels, requested, 0.25)
  if (borderKey) return borderKey
  const count = width * height, stride = Math.max(1, Math.floor(count / 200_000)), pixels: number[] = []
  for (let pixel = 0; pixel < count; pixel += stride) pixels.push(pixel)
  return observedMedian(data, pixels, channels, requested, 0.15) ?? requested
}

function observedMedian(data: Buffer, pixels: number[], channels: number, requested: ChromaKey, minimumRatio: number): ChromaKey | undefined {
  const colors: [number[], number[], number[]] = [[], [], []]
  for (const pixel of pixels) {
    const offset = pixel * channels
    const red = data[offset]!, green = data[offset + 1]!, blue = data[offset + 2]!
    if (colorDistance(red, green, blue, requested) > 140 || Math.max(red, green, blue) - Math.min(red, green, blue) < 64) continue
    colors[0].push(red); colors[1].push(green); colors[2].push(blue)
  }
  if (colors[0].length < pixels.length * minimumRatio) return undefined
  return colors.map(values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!) as unknown as ChromaKey
}

async function exclusionAlpha(images: GeneratedImage[], width: number, height: number): Promise<Buffer | undefined> {
  if (!images.length) return undefined
  const output = Buffer.alloc(width * height)
  for (const image of images) {
    const alpha = await (await imageProcessing.require())(image.data, { limitInputPixels: MAX_PIXELS }).ensureAlpha().extractChannel('alpha').resize(width, height, { fit: 'fill' }).raw().toBuffer()
    for (let pixel = 0; pixel < output.length; pixel++) output[pixel] = Math.max(output[pixel]!, alpha[pixel]!)
  }
  return output
}

function keyScore(samples: ChromaKey[], key: ChromaKey): number {
  const distances = samples.map(color => colorDistance(color[0], color[1], color[2], key)).sort((a, b) => a - b)
  const lowPercentile = distances[Math.floor((distances.length - 1) * 0.03)]!
  const collisions = distances.filter(distance => distance < EDGE_DISTANCE).length / distances.length
  return lowPercentile - collisions * 512
}

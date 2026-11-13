/**
 * [INPUT]: 依赖本地图片加载入口、媒体字节与现有业务参数。
 * [OUTPUT]: 提供抠图边缘精修及质量回退；保留原像素算法与参数。
 * [POS]: 设计图片操作；操作内获取 sharp，模块求值不加载原生绑定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageProcessing } from './image-processing.ts'
import { imageCapabilityFailure } from '@monkeyai/protocol'
import { inferTransparentChromaKey } from './chroma-key.ts'
import type { GeneratedImage } from './types.ts'

const MAX_PIXELS = 20_000_000

/** Best-effort finishing only: uncertain edges and any processing failure retain the pre-refinement result. */
export async function refineRemovedBackground(image: GeneratedImage): Promise<GeneratedImage> {
  try {
    const { data, info } = await (await imageProcessing.require())(image.data, { limitInputPixels: MAX_PIXELS }).rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const { width, height, channels } = info, count = width * height
    const alpha = Buffer.allocUnsafe(count), band = new Uint8Array(count)
    let visible = 0, transparent = 0
    for (let pixel = 0; pixel < count; pixel++) {
      const value = data[pixel * channels + 3]!
      alpha[pixel] = value
      band[pixel] = value <= 8 ? 0 : 3
      if (value > 8) visible++; else transparent++
    }
    if (!visible || !transparent) return image
    // Truncated Manhattan distance limits all edits to two pixels from existing transparency.
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const pixel = y * width + x
      if (x) band[pixel] = Math.min(band[pixel]!, band[pixel - 1]! + 1)
      if (y) band[pixel] = Math.min(band[pixel]!, band[pixel - width]! + 1)
    }
    for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
      const pixel = y * width + x
      if (x + 1 < width) band[pixel] = Math.min(band[pixel]!, band[pixel + 1]! + 1)
      if (y + 1 < height) band[pixel] = Math.min(band[pixel]!, band[pixel + width]! + 1)
    }
    const chromaBackground = inferTransparentChromaKey(data, width, height, channels)
    let changed = false, alphaChanges = 0
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const pixel = y * width + x, opacity = alpha[pixel]!, offset = pixel * channels
      if (opacity <= 8 || band[pixel]! > 2) continue
      const reference = interiorColor(data, alpha, band, width, height, channels, x, y)
      if (!reference) continue
      const delta = reference.map((value, channel) => data[offset + channel]! - value)
      const maxDifference = Math.max(...delta.map(Math.abs))
      const saturation = Math.max(data[offset]!, data[offset + 1]!, data[offset + 2]!) - Math.min(data[offset]!, data[offset + 1]!, data[offset + 2]!)
      const colorShift = Math.max(...delta) - Math.min(...delta)
      const lightShift = (delta[0]! + delta[1]! + delta[2]!) / 3
      // Correct mild chromatic overshoot, not genuine saturated lettering/trim. White halos need a separate luminance check.
      const chromaticHalo = chromaBackground && colorShift > 18 && saturation <= 80 && maxDifference <= 80
      const whiteHalo = saturation <= 24 && lightShift > 24 && maxDifference <= 80
      const targetAlpha = maxDifference <= 32 || chromaticHalo || whiteHalo ? contourAlpha(alpha, width, height, x, y) : undefined
      if (targetAlpha !== undefined && Math.abs(targetAlpha - opacity) >= 64) {
        data[offset + 3] = targetAlpha
        changed = true; alphaChanges++
      }
      if (data[offset + 3]! >= 247 || (!chromaticHalo && !whiteHalo)) continue
      const texture = Math.max(-12, Math.min(whiteHalo ? 8 : 12, lightShift))
      for (let channel = 0; channel < 3; channel++) data[offset + channel] = Math.max(0, Math.min(255, Math.round(reference[channel]! + texture)))
      changed = true
    }
    // No pixel is deleted/created; reject unexpectedly broad matte edits instead of risking fine details.
    if (!changed || alphaChanges > Math.max(8, visible * 0.02)) return image
    return { ...image, data: await (await imageProcessing.require())(data, { raw: info }).png().toBuffer(), mimeType: 'image/png' }
  } catch (error) {
    if (imageCapabilityFailure(error)) throw error
    return image
  }
}

function interiorColor(data: Buffer, alpha: Buffer, band: Uint8Array, width: number, height: number, channels: number, x: number, y: number): number[] | undefined {
  let distance = Infinity, samples = 0
  const sum = [0, 0, 0]
  for (let ny = Math.max(0, y - 3); ny <= Math.min(height - 1, y + 3); ny++) for (let nx = Math.max(0, x - 3); nx <= Math.min(width - 1, x + 3); nx++) {
    const pixel = ny * width + nx
    if (alpha[pixel]! < 247 || band[pixel]! < 3) continue
    const candidate = (nx - x) ** 2 + (ny - y) ** 2
    if (candidate > distance) continue
    if (candidate < distance) { distance = candidate; samples = 0; sum.fill(0) }
    for (let channel = 0; channel < 3; channel++) sum[channel] = sum[channel]! + data[pixel * channels + channel]!
    samples++
  }
  return samples ? sum.map(value => value / samples) : undefined
}

function contourAlpha(alpha: Buffer, width: number, height: number, x: number, y: number): number | undefined {
  let backgroundX = 0, backgroundY = 0
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const nx = x + dx, ny = y + dy
    if (nx >= 0 && nx < width && ny >= 0 && ny < height && alpha[ny * width + nx]! <= 8) { backgroundX += dx; backgroundY += dy }
  }
  if (!backgroundX && !backgroundY) return undefined
  const ax = Math.abs(backgroundX), ay = Math.abs(backgroundY)
  const tx = ax > ay * 2 ? 0 : 1
  const ty = ay > ax * 2 ? 0 : ax > ay * 2 ? 1 : -Math.sign(backgroundX * backgroundY)
  const partialAt = (direction: number): { alpha: number; step: number } | undefined => {
    for (let step = 1; step <= 2; step++) {
      const nx = x + tx * step * direction, ny = y + ty * step * direction
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) return undefined
      const value = alpha[ny * width + nx]!
      if (value <= 8) return undefined
      if (value < 240) return { alpha: value, step }
    }
    return undefined
  }
  const left = partialAt(-1), right = partialAt(1)
  if (!left || !right || left.step + right.step > 3 || Math.abs(left.alpha - right.alpha) > 40) return undefined
  return Math.round((left.alpha * right.step + right.alpha * left.step) / (left.step + right.step))
}

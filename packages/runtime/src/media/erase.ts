import sharp from 'sharp'
import type { CanvasPoint } from '@monkeyai/protocol'
import type { GeneratedImage } from './agnes.ts'
import type { MediaSource } from './types.ts'
import { CanvasError } from '../store/design-canvas.ts'

const MAX_PIXELS = 20_000_000
const unit = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

type EraseStroke = { points: CanvasPoint[]; radius: number }

function validateStroke(stroke: EraseStroke): void {
  if (!Array.isArray(stroke.points) || stroke.points.length < 1 || stroke.points.length > 512 || stroke.points.some(point => !point || !unit(point.x) || !unit(point.y))) throw new CanvasError('invalid_canvas_erase_stroke')
  if (!Number.isFinite(stroke.radius) || stroke.radius <= 0 || stroke.radius > 0.5) throw new CanvasError('invalid_canvas_erase_radius')
}

function strokeShape(width: number, height: number, stroke: EraseStroke, scale = 1): string {
  const radius = stroke.radius * Math.min(width, height) * scale
  const points = stroke.points.map(point => ({ x: point.x * width, y: point.y * height }))
  return points.length === 1
    ? `<circle cx="${points[0]!.x}" cy="${points[0]!.y}" r="${radius}" fill="white"/>`
    : `<polyline points="${points.map(point => `${point.x},${point.y}`).join(' ')}" fill="none" stroke="white" stroke-width="${radius * 2}" stroke-linecap="round" stroke-linejoin="round"/>`
}

function strokeSvg(width: number, height: number, stroke: EraseStroke, options: { scale?: number; background?: string; color?: string } = {}): Buffer {
  const background = options.background ? `<rect width="100%" height="100%" fill="${options.background}"/>` : ''
  const shape = strokeShape(width, height, stroke, options.scale).replaceAll('white', options.color ?? 'white')
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${background}${shape}</svg>`)
}

async function normalizedImage(data: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const output = await sharp(data, { limitInputPixels: MAX_PIXELS }).rotate().ensureAlpha().png().toBuffer({ resolveWithObject: true })
  if (!output.info.width || !output.info.height || output.info.width * output.info.height > MAX_PIXELS) throw new CanvasError('invalid_canvas_image')
  return { data: output.data, width: output.info.width, height: output.info.height }
}

/** Creates a visibly marked edit reference and a slightly expanded mask for object shadows and natural seams. */
export async function prepareEraseEdit(source: MediaSource, stroke: EraseStroke): Promise<{ source: MediaSource; marked: MediaSource; mask: Buffer; width: number; height: number }> {
  validateStroke(stroke)
  const normalized = await normalizedImage(source.data)
  const flattened = await sharp(normalized.data).flatten({ background: '#00ff00' }).png().toBuffer()
  const marker = strokeSvg(normalized.width, normalized.height, stroke, { color: '#ff00ff' })
  const marked = await sharp(flattened).composite([{ input: marker, blend: 'over' }]).png().toBuffer()
  const blur = Math.max(0.5, Math.min(4, stroke.radius * Math.min(normalized.width, normalized.height) * 0.08))
  const mask = await sharp(strokeSvg(normalized.width, normalized.height, stroke, { scale: 1.35, background: 'black' }))
    .greyscale()
    .blur(blur)
    .raw()
    .toBuffer()
  return {
    source: { ...source, data: normalized.data, mimeType: 'image/png' },
    marked: { ...source, data: marked, mimeType: 'image/png' },
    mask,
    width: normalized.width,
    height: normalized.height,
  }
}

/** Applies model pixels only inside the protected repair mask and retains the source alpha everywhere. */
export async function compositeEraseResult(prepared: Awaited<ReturnType<typeof prepareEraseEdit>>, generated: GeneratedImage): Promise<GeneratedImage> {
  const source = await sharp(prepared.source.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const repaired = await sharp(generated.data, { limitInputPixels: MAX_PIXELS }).rotate().resize(prepared.width, prepared.height, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const overlay = Buffer.alloc(prepared.width * prepared.height * 4)
  for (let pixel = 0; pixel < prepared.width * prepared.height; pixel++) {
    const sourceOffset = pixel * source.info.channels, repairedOffset = pixel * repaired.info.channels, outputOffset = pixel * 4
    overlay[outputOffset] = repaired.data[repairedOffset]!
    overlay[outputOffset + 1] = repaired.data[repairedOffset + 1]!
    overlay[outputOffset + 2] = repaired.data[repairedOffset + 2]!
    overlay[outputOffset + 3] = Math.round(prepared.mask[pixel]! * source.data[sourceOffset + 3]! / 255)
  }
  const patch = await sharp(overlay, { raw: { width: prepared.width, height: prepared.height, channels: 4 } }).png().toBuffer()
  const composited = await sharp(prepared.source.data).composite([{ input: patch, blend: 'over' }]).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const sourceAlpha = Buffer.alloc(prepared.width * prepared.height)
  for (let pixel = 0; pixel < sourceAlpha.length; pixel++) sourceAlpha[pixel] = source.data[pixel * source.info.channels + 3]!
  const data = await sharp(composited.data, { raw: composited.info }).joinChannel(sourceAlpha, { raw: { width: prepared.width, height: prepared.height, channels: 1 } }).png().toBuffer()
  return { data, mimeType: 'image/png', ...(generated.revisedPrompt ? { revisedPrompt: generated.revisedPrompt } : {}) }
}

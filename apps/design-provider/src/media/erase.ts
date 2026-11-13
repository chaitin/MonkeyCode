/**
 * [INPUT]: 依赖本地图片加载入口、媒体字节与现有业务参数。
 * [OUTPUT]: 提供擦除标记准备与修复合成；保留原像素算法与参数。
 * [POS]: 设计图片操作；操作内获取 sharp，模块求值不加载原生绑定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageProcessing } from './image-processing.ts'
import type { CanvasPoint } from '@monkeyai/protocol'
import type { GeneratedImage, MediaSource } from './types.ts'
import { CanvasError } from '../canvas/store.ts'

const MAX_PIXELS = 20_000_000
const unit = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

type EraseStroke = { points: CanvasPoint[]; radius: number }
type EraseSelection = { strokes: EraseStroke[] }

function validateSelection(selection: EraseSelection): void {
  const pointCount = Array.isArray(selection.strokes) ? selection.strokes.reduce((total, stroke) => total + (Array.isArray(stroke?.points) ? stroke.points.length : 0), 0) : 0
  if (!Array.isArray(selection.strokes) || selection.strokes.length < 1 || selection.strokes.length > 512 || pointCount > 512 || selection.strokes.some(stroke => !stroke || !Array.isArray(stroke.points) || stroke.points.length < 1 || stroke.points.some(point => !point || !unit(point.x) || !unit(point.y)))) throw new CanvasError('invalid_canvas_erase_stroke')
  if (selection.strokes.some(stroke => !Number.isFinite(stroke.radius) || stroke.radius <= 0 || stroke.radius > 0.5)) throw new CanvasError('invalid_canvas_erase_radius')
}

function strokeShape(width: number, height: number, points: CanvasPoint[], radius: number): string {
  const scaled = points.map(point => ({ x: point.x * width, y: point.y * height }))
  return scaled.length === 1
    ? `<circle cx="${scaled[0]!.x}" cy="${scaled[0]!.y}" r="${radius}" fill="white"/>`
    : `<polyline points="${scaled.map(point => `${point.x},${point.y}`).join(' ')}" fill="none" stroke="white" stroke-width="${radius * 2}" stroke-linecap="round" stroke-linejoin="round"/>`
}

function strokeSvg(width: number, height: number, selection: EraseSelection, options: { scale?: number; background?: string; color?: string } = {}): Buffer {
  const background = options.background ? `<rect width="100%" height="100%" fill="${options.background}"/>` : ''
  const shapes = selection.strokes.map(stroke => strokeShape(width, height, stroke.points, stroke.radius * Math.min(width, height) * (options.scale ?? 1))).join('').replaceAll('white', options.color ?? 'white')
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${background}${shapes}</svg>`)
}

async function normalizedImage(data: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const output = await (await imageProcessing.require())(data, { limitInputPixels: MAX_PIXELS }).rotate().ensureAlpha().png().toBuffer({ resolveWithObject: true })
  if (!output.info.width || !output.info.height || output.info.width * output.info.height > MAX_PIXELS) throw new CanvasError('invalid_canvas_image')
  return { data: output.data, width: output.info.width, height: output.info.height }
}

/** Creates a visibly marked edit reference and a slightly expanded mask for object shadows and natural seams. */
export async function prepareEraseEdit(source: MediaSource, selection: EraseSelection): Promise<{ source: MediaSource; marked: MediaSource; mask: Buffer; width: number; height: number }> {
  validateSelection(selection)
  const normalized = await normalizedImage(source.data)
  const flattened = await (await imageProcessing.require())(normalized.data).flatten({ background: '#00ff00' }).png().toBuffer()
  const marker = strokeSvg(normalized.width, normalized.height, selection, { color: '#ff00ff' })
  const marked = await (await imageProcessing.require())(flattened).composite([{ input: marker, blend: 'over' }]).png().toBuffer()
  const maxRadius = Math.max(...selection.strokes.map(stroke => stroke.radius))
  const blur = Math.max(0.5, Math.min(4, maxRadius * Math.min(normalized.width, normalized.height) * 0.08))
  const mask = await (await imageProcessing.require())(strokeSvg(normalized.width, normalized.height, selection, { scale: 1.35, background: 'black' }))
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
  const source = await (await imageProcessing.require())(prepared.source.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const repaired = await (await imageProcessing.require())(generated.data, { limitInputPixels: MAX_PIXELS }).rotate().resize(prepared.width, prepared.height, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const overlay = Buffer.alloc(prepared.width * prepared.height * 4)
  for (let pixel = 0; pixel < prepared.width * prepared.height; pixel++) {
    const sourceOffset = pixel * source.info.channels, repairedOffset = pixel * repaired.info.channels, outputOffset = pixel * 4
    overlay[outputOffset] = repaired.data[repairedOffset]!
    overlay[outputOffset + 1] = repaired.data[repairedOffset + 1]!
    overlay[outputOffset + 2] = repaired.data[repairedOffset + 2]!
    overlay[outputOffset + 3] = Math.round(prepared.mask[pixel]! * source.data[sourceOffset + 3]! / 255)
  }
  const patch = await (await imageProcessing.require())(overlay, { raw: { width: prepared.width, height: prepared.height, channels: 4 } }).png().toBuffer()
  const composited = await (await imageProcessing.require())(prepared.source.data).composite([{ input: patch, blend: 'over' }]).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const sourceAlpha = Buffer.alloc(prepared.width * prepared.height)
  for (let pixel = 0; pixel < sourceAlpha.length; pixel++) sourceAlpha[pixel] = source.data[pixel * source.info.channels + 3]!
  const data = await (await imageProcessing.require())(composited.data, { raw: composited.info }).joinChannel(sourceAlpha, { raw: { width: prepared.width, height: prepared.height, channels: 1 } }).png().toBuffer()
  return { data, mimeType: 'image/png', ...(generated.revisedPrompt ? { revisedPrompt: generated.revisedPrompt } : {}) }
}

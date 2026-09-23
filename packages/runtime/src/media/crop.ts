import sharp from 'sharp'
import type { CanvasCrop, CanvasPoint, ImageCanvasNode } from '@monkeyai/protocol'
import { CanvasError } from '../store/design-canvas.ts'

const unit = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

function rectangle(value: CanvasCrop): CanvasCrop {
  if (!value || !unit(value.x) || !unit(value.y) || !unit(value.width) || !unit(value.height) || value.width <= 0 || value.height <= 0 || value.x + value.width > 1.000001 || value.y + value.height > 1.000001) throw new CanvasError('invalid_canvas_image_crop')
  return value
}

function polygon(points: CanvasPoint[]): CanvasCrop {
  if (!Array.isArray(points) || points.length < 3 || points.length > 256 || points.some(point => !point || !unit(point.x) || !unit(point.y))) throw new CanvasError('invalid_canvas_image_mask')
  const x = Math.min(...points.map(point => point.x)), y = Math.min(...points.map(point => point.y))
  const area = points.reduce((sum, point, index) => { const next = points[(index + 1) % points.length]!; return sum + point.x * next.y - next.x * point.y }, 0)
  if (Math.abs(area) < 0.000001) throw new CanvasError('invalid_canvas_image_mask')
  return rectangle({ x, y, width: Math.max(...points.map(point => point.x)) - x, height: Math.max(...points.map(point => point.y)) - y })
}

function pixels(crop: CanvasCrop, width: number, height: number) {
  const left = Math.min(width - 1, Math.floor(crop.x * width)), top = Math.min(height - 1, Math.floor(crop.y * height))
  return { left, top, width: Math.max(1, Math.min(width, Math.ceil((crop.x + crop.width) * width)) - left), height: Math.max(1, Math.min(height, Math.ceil((crop.y + crop.height) * height)) - top) }
}

/** Bake the current visible crop and masks before extracting; no model call or source overwrite. */
export async function cropCanvasImage(data: Buffer, node: ImageCanvasNode, selection: { crop?: CanvasCrop; mask?: CanvasPoint[] }) {
  if (Boolean(selection.crop) === Boolean(selection.mask)) throw new CanvasError('invalid_canvas_image_crop')
  const bounds = selection.mask ? polygon(selection.mask) : rectangle(selection.crop!)
  let image = await sharp(data, { limitInputPixels: 20_000_000 }).rotate().ensureAlpha().png().toBuffer()
  let size = await sharp(image).metadata()
  if (node.crop) {
    image = await sharp(image).extract(pixels(rectangle(node.crop), size.width!, size.height!)).png().toBuffer()
    size = await sharp(image).metadata()
  }
  const width = size.width!, height = size.height!
  for (const points of [node.mask, selection.mask]) {
    if (!points) continue
    polygon(points)
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><polygon points="${points.map(point => `${point.x * width},${point.y * height}`).join(' ')}" fill="white"/></svg>`)
    image = await sharp(image).composite([{ input: svg, blend: 'dest-in' }]).png().toBuffer()
  }
  const region = pixels(bounds, width, height)
  const output = await sharp(image).extract(region).png().toBuffer()
  return { data: output, width: node.width * region.width / width, height: node.height * region.height / height }
}

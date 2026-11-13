/**
 * [INPUT]: 依赖本地图片加载入口、媒体字节与现有业务参数。
 * [OUTPUT]: 提供画布裁剪、切片与路径遮罩；保留原像素算法与参数。
 * [POS]: 设计图片操作；操作内获取 sharp，模块求值不加载原生绑定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageProcessing } from './image-processing.ts'
import type { CanvasBezierAnchor, CanvasCrop, CanvasPoint, ImageCanvasNode } from '@monkeyai/protocol'
import { CanvasError } from '../canvas/store.ts'

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const unit = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1
const handleCoordinate = (value: unknown): value is number => finite(value) && value >= -4 && value <= 5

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

function cubic(value0: number, value1: number, value2: number, value3: number, time: number): number {
  const inverse = 1 - time
  return inverse ** 3 * value0 + 3 * inverse ** 2 * time * value1 + 3 * inverse * time ** 2 * value2 + time ** 3 * value3
}

function cubicExtrema(value0: number, value1: number, value2: number, value3: number): number[] {
  const a = 3 * (-value0 + 3 * value1 - 3 * value2 + value3)
  const b = 6 * (value0 - 2 * value1 + value2)
  const c = 3 * (value1 - value0)
  if (Math.abs(a) < 1e-12) return Math.abs(b) < 1e-12 ? [] : [-c / b].filter(value => value > 0 && value < 1)
  const discriminant = b * b - 4 * a * c
  if (discriminant < 0) return []
  const root = Math.sqrt(discriminant)
  return [(-b + root) / (2 * a), (-b - root) / (2 * a)].filter(value => value > 0 && value < 1)
}

function bezier(anchors: CanvasBezierAnchor[]): { bounds: CanvasCrop; path: string } {
  const validAnchor = (anchor: CanvasBezierAnchor) => anchor?.point && unit(anchor.point.x) && unit(anchor.point.y)
    && [anchor.handleIn, anchor.handleOut].filter(Boolean).every(point => handleCoordinate(point!.x) && handleCoordinate(point!.y))
  if (!Array.isArray(anchors) || anchors.length < 3 || anchors.length > 128 || anchors.some(anchor => !validAnchor(anchor))) throw new CanvasError('invalid_canvas_image_path')
  const xs: number[] = [], ys: number[] = [], contour: CanvasPoint[] = []
  const path = [`M ${anchors[0]!.point.x} ${anchors[0]!.point.y}`]
  for (let index = 0; index < anchors.length; index++) {
    const start = anchors[index]!, end = anchors[(index + 1) % anchors.length]!
    const control1 = start.handleOut ?? start.point, control2 = end.handleIn ?? end.point
    path.push(`C ${control1.x} ${control1.y} ${control2.x} ${control2.y} ${end.point.x} ${end.point.y}`)
    const times = new Set([0, 1, ...cubicExtrema(start.point.x, control1.x, control2.x, end.point.x), ...cubicExtrema(start.point.y, control1.y, control2.y, end.point.y)])
    for (const time of times) {
      xs.push(cubic(start.point.x, control1.x, control2.x, end.point.x, time))
      ys.push(cubic(start.point.y, control1.y, control2.y, end.point.y, time))
    }
    for (let step = 0; step < 16; step++) {
      const time = step / 16
      contour.push({ x: cubic(start.point.x, control1.x, control2.x, end.point.x, time), y: cubic(start.point.y, control1.y, control2.y, end.point.y, time) })
    }
  }
  const x = Math.max(0, Math.min(...xs)), y = Math.max(0, Math.min(...ys))
  const width = Math.min(1, Math.max(...xs)) - x, height = Math.min(1, Math.max(...ys)) - y
  const area = contour.reduce((sum, point, index) => { const next = contour[(index + 1) % contour.length]!; return sum + point.x * next.y - next.x * point.y }, 0)
  if (width < 0.001 || height < 0.001 || Math.abs(area) < 0.000001) throw new CanvasError('invalid_canvas_image_path')
  return { bounds: rectangle({ x, y, width, height }), path: `${path.join(' ')} Z` }
}

function pixels(crop: CanvasCrop, width: number, height: number) {
  const left = Math.min(width - 1, Math.floor(crop.x * width)), top = Math.min(height - 1, Math.floor(crop.y * height))
  return { left, top, width: Math.max(1, Math.min(width, Math.ceil((crop.x + crop.width) * width)) - left), height: Math.max(1, Math.min(height, Math.ceil((crop.y + crop.height) * height)) - top) }
}

/** Bake the current visible crop and masks before extracting; no model call or source overwrite. */
export async function cropCanvasImage(data: Buffer, node: ImageCanvasNode, selection: { crop?: CanvasCrop; mask?: CanvasPoint[]; path?: CanvasBezierAnchor[] }) {
  if ([selection.crop, selection.mask, selection.path].filter(Boolean).length !== 1) throw new CanvasError('invalid_canvas_image_crop')
  const curve = selection.path ? bezier(selection.path) : undefined
  const bounds = curve?.bounds ?? (selection.mask ? polygon(selection.mask) : rectangle(selection.crop!))
  let image = await (await imageProcessing.require())(data, { limitInputPixels: 20_000_000 }).rotate().ensureAlpha().png().toBuffer()
  let size = await (await imageProcessing.require())(image).metadata()
  if (node.crop) {
    image = await (await imageProcessing.require())(image).extract(pixels(rectangle(node.crop), size.width!, size.height!)).png().toBuffer()
    size = await (await imageProcessing.require())(image).metadata()
  }
  const width = size.width!, height = size.height!
  for (const points of [node.mask, selection.mask]) {
    if (!points) continue
    polygon(points)
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><polygon points="${points.map(point => `${point.x * width},${point.y * height}`).join(' ')}" fill="white"/></svg>`)
    image = await (await imageProcessing.require())(image).composite([{ input: svg, blend: 'dest-in' }]).png().toBuffer()
  }
  if (curve) {
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 1 1" preserveAspectRatio="none"><path d="${curve.path}" fill="white"/></svg>`)
    image = await (await imageProcessing.require())(image).composite([{ input: svg, blend: 'dest-in' }]).png().toBuffer()
  }
  const region = pixels(bounds, width, height)
  const output = await (await imageProcessing.require())(image).extract(region).png().toBuffer()
  return { data: output, width: node.width * region.width / width, height: node.height * region.height / height }
}

export function validateGridLines(lines: unknown): number[] {
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 3 || lines.some((value, index) => !unit(value) || value <= 0 || value >= 1 || index > 0 && value - lines[index - 1] < 0.01)) throw new CanvasError('invalid_canvas_image_grid')
  return [0, ...lines, 1]
}

export async function sliceCanvasImage(data: Buffer, node: ImageCanvasNode, columns: number[], rows: number[]) {
  const xs = validateGridLines(columns), ys = validateGridLines(rows)
  const visible = await cropCanvasImage(data, node, { crop: { x: 0, y: 0, width: 1, height: 1 } })
  const { width, height } = await (await imageProcessing.require())(visible.data).metadata()
  const xPixels = xs.map(value => Math.round(value * width!)), yPixels = ys.map(value => Math.round(value * height!))
  if (xPixels.some((value, index) => index > 0 && value <= xPixels[index - 1]!) || yPixels.some((value, index) => index > 0 && value <= yPixels[index - 1]!)) throw new CanvasError('invalid_canvas_image_grid')
  const slices = []
  for (let row = 0; row < ys.length - 1; row++) for (let col = 0; col < xs.length - 1; col++) {
    const x = xs[col]!, y = ys[row]!, cellWidth = xs[col + 1]! - x, cellHeight = ys[row + 1]! - y
    slices.push({ row, col, x, y, width: node.width * cellWidth, height: node.height * cellHeight,
      data: await (await imageProcessing.require())(visible.data).extract({ left: xPixels[col]!, top: yPixels[row]!, width: xPixels[col + 1]! - xPixels[col]!, height: yPixels[row + 1]! - yPixels[row]! }).png().toBuffer() })
  }
  return slices
}

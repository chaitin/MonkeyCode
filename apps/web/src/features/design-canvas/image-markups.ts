/**
 * [INPUT]: 读取图片标注和原素材尺寸，使用文字墨迹与指针路径。
 * [OUTPUT]: 提供标注创建、命中、变换、分段擦除和导出绘制。
 * [POS]: 图片标注图层与图片下载共用的几何和绘制规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CanvasPoint, ImageMarkup } from '@monkeyai/protocol'

export type MarkupTool = 'select' | 'brush' | 'rectangle' | 'ellipse' | 'line' | 'arrow' | 'text' | 'erase'
export type MarkupHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'start' | 'end'
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const edge = (width: number, height: number) => Math.max(1, Math.min(width, height))

export function newMarkupId(): string {
  return crypto.randomUUID()
}

export function markupStrokePixels(fraction: number, width: number, height: number): number {
  return fraction * edge(width, height)
}

export function markupSizePx(mark: ImageMarkup, width: number, height: number): number {
  if (mark.kind === 'brush') return markupStrokePixels(mark.size, width, height)
  if (mark.kind === 'text') return mark.fontSize * height
  return markupStrokePixels(mark.strokeWidth, width, height)
}

export function markupBounds(mark: ImageMarkup): { x: number; y: number; width: number; height: number } {
  if (mark.kind === 'brush') {
    const xs = mark.points.map(point => point.x)
    const ys = mark.points.map(point => point.y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
  }
  if (mark.kind === 'line' || mark.kind === 'arrow') {
    const x = Math.min(mark.x, mark.x + mark.width)
    const y = Math.min(mark.y, mark.y + mark.height)
    return { x, y, width: Math.abs(mark.width), height: Math.abs(mark.height) }
  }
  return { x: mark.x, y: mark.y, width: mark.width, height: mark.height }
}

function fraction(pixels: number, width: number, height: number, min: number, max: number): number {
  return clamp(pixels / edge(width, height), min, max)
}

export function applyMarkupStyle(mark: ImageMarkup, color: string, sizePx: number, width: number, height: number): ImageMarkup {
  if (mark.kind === 'brush') return { ...mark, color, size: fraction(sizePx, width, height, 0.002, 0.25) }
  if (mark.kind === 'text') return { ...mark, color, fontSize: clamp(sizePx / Math.max(1, height), 0.02, 0.3) }
  return { ...mark, color, strokeWidth: fraction(sizePx, width, height, 0.002, 0.25) }
}

function finitePoint(point: CanvasPoint): CanvasPoint {
  return { x: clamp(point.x, -1, 2), y: clamp(point.y, -1, 2) }
}

export function clampMarkup(mark: ImageMarkup): ImageMarkup | undefined {
  if (mark.kind === 'brush') {
    const points = mark.points.map(finitePoint)
    if (!points.length) return undefined
    return { ...mark, size: clamp(mark.size, 0.002, 0.25), opacity: clamp(mark.opacity, 0, 1), points }
  }
  if (mark.kind === 'text') {
    const text = mark.text.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200)
    if (!text) return undefined
    return { ...mark, text, x: clamp(mark.x, -0.5, 1.5), y: clamp(mark.y, -0.5, 1.5), width: clamp(mark.width, 0.04, 1), height: clamp(mark.height, 0.03, 1), fontSize: clamp(mark.fontSize, 0.02, 0.3) }
  }
  const width = clamp(mark.width, -2, 2)
  const height = clamp(mark.height, -2, 2)
  if ((mark.kind === 'rectangle' || mark.kind === 'ellipse') && (width < 0.005 || height < 0.005)) return undefined
  if ((mark.kind === 'line' || mark.kind === 'arrow') && Math.hypot(width, height) < 0.005) return undefined
  return { ...mark, strokeWidth: clamp(mark.strokeWidth, 0.002, 0.25), x: clamp(mark.x, -1, 2), y: clamp(mark.y, -1, 2), width, height }
}

export function moveMarkup(mark: ImageMarkup, dx: number, dy: number): ImageMarkup | undefined {
  if (mark.kind === 'brush') return clampMarkup({ ...mark, points: mark.points.map(point => ({ x: point.x + dx, y: point.y + dy })) })
  return clampMarkup({ ...mark, x: mark.x + dx, y: mark.y + dy })
}

function boxFromHandle(origin: { x: number; y: number; width: number; height: number }, handle: MarkupHandle, point: CanvasPoint) {
  let x1 = origin.x
  let y1 = origin.y
  let x2 = origin.x + origin.width
  let y2 = origin.y + origin.height
  if (handle.includes('w')) x1 = point.x
  if (handle.includes('e')) x2 = point.x
  if (handle === 'n' || handle === 'ne' || handle === 'nw') y1 = point.y
  if (handle === 's' || handle === 'se' || handle === 'sw') y2 = point.y
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }
}

export function resizeMarkup(origin: ImageMarkup, handle: MarkupHandle, point: CanvasPoint): ImageMarkup | undefined {
  if (origin.kind === 'brush') return origin
  if (origin.kind === 'line' || origin.kind === 'arrow') {
    if (handle === 'start') return clampMarkup({ ...origin, x: point.x, y: point.y, width: origin.x + origin.width - point.x, height: origin.y + origin.height - point.y })
    return clampMarkup({ ...origin, width: point.x - origin.x, height: point.y - origin.y })
  }
  const box = boxFromHandle(origin, handle, point)
  if (origin.kind === 'text') {
    const scale = origin.height > 0 ? box.height / origin.height : 1
    return clampMarkup({ ...origin, ...box, fontSize: origin.fontSize * scale })
  }
  return clampMarkup({ ...origin, ...box })
}

export function shapeFromDrag(kind: 'rectangle' | 'ellipse' | 'line' | 'arrow', start: CanvasPoint, end: CanvasPoint, color: string, strokePx: number, nodeWidth: number, nodeHeight: number, id = newMarkupId()): ImageMarkup | undefined {
  const dx = (end.x - start.x) * nodeWidth
  const dy = (end.y - start.y) * nodeHeight
  if (Math.hypot(dx, dy) < 4) return undefined
  const strokeWidth = fraction(strokePx, nodeWidth, nodeHeight, 0.002, 0.25)
  if (kind === 'line' || kind === 'arrow') return clampMarkup({ id, kind, color, strokeWidth, x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y })
  return clampMarkup({ id, kind, color, strokeWidth, x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) })
}

export function brushFromPoints(points: CanvasPoint[], color: string, sizePx: number, nodeWidth: number, nodeHeight: number, id = newMarkupId()): ImageMarkup | undefined {
  const simplified: CanvasPoint[] = []
  for (const point of points) {
    const next = finitePoint(point)
    const previous = simplified.at(-1)
    if (!previous || Math.hypot((next.x - previous.x) * nodeWidth, (next.y - previous.y) * nodeHeight) >= 1.5) simplified.push(next)
  }
  if (!simplified.length) return undefined
  return clampMarkup({ id, kind: 'brush', color, size: fraction(sizePx, nodeWidth, nodeHeight, 0.002, 0.25), opacity: 1, points: simplified.slice(0, 2_000) })
}

export function textMarkupAt(point: CanvasPoint, text: string, color: string, fontPx: number, nodeWidth: number, nodeHeight: number, id = newMarkupId()): ImageMarkup | undefined {
  const fontSize = clamp(fontPx / Math.max(1, nodeHeight), 0.02, 0.3)
  const width = 0.42
  const height = clamp(fontSize * 1.8, 0.03, 1)
  return clampMarkup({ id, kind: 'text', color, text, fontSize, fontWeight: 600, x: clamp(point.x, -0.5, 1.5 - width), y: clamp(point.y, -0.5, 1.5 - height), width, height })
}

// 与界面的 dir="auto" 一致。隔离符只参与 Canvas 排版，原文原样留在工程里。
function isolatedMarkupText(text: string): string {
  return '\u2068' + text + '\u2069'
}

export interface MarkupTextInk {
  ascent: number
  descent: number
  left: number
}

/** 行高等于框高只会把整行居中，汉字墨迹仍偏上。用实际墨迹把字贴左，并让上下留白相等。 */
export function markupTextInk(fontPx: number, fontWeight: number, sample: string): MarkupTextInk {
  const fallback = { ascent: fontPx * 0.832, descent: fontPx * 0.111, left: fontPx * -0.038 }
  if (typeof document === 'undefined') return fallback
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return fallback
  context.font = `${fontWeight} ${fontPx}px sans-serif`
  context.textAlign = 'left'
  return inkFromMetrics(context.measureText(isolatedMarkupText(sample || '国')), fallback)
}

export function markupTextBaseline(boxHeight: number, ink: Pick<MarkupTextInk, 'ascent' | 'descent'>): number {
  return (boxHeight - ink.ascent - ink.descent) / 2 + ink.ascent
}

function inkFromMetrics(metrics: { actualBoundingBoxAscent?: number; actualBoundingBoxDescent?: number; actualBoundingBoxLeft?: number } | undefined, fallback: MarkupTextInk): MarkupTextInk {
  if (!metrics || !Number.isFinite(metrics.actualBoundingBoxAscent) || (metrics.actualBoundingBoxAscent ?? 0) <= 0) return fallback
  return {
    ascent: metrics.actualBoundingBoxAscent!,
    descent: Number.isFinite(metrics.actualBoundingBoxDescent) ? metrics.actualBoundingBoxDescent! : 0,
    left: Number.isFinite(metrics.actualBoundingBoxLeft) ? metrics.actualBoundingBoxLeft! : fallback.left,
  }
}

function distanceToSegment(point: CanvasPoint, start: CanvasPoint, end: CanvasPoint, width: number, height: number): number {
  const px = point.x * width
  const py = point.y * height
  const ax = start.x * width
  const ay = start.y * height
  const bx = end.x * width
  const by = end.y * height
  const dx = bx - ax
  const dy = by - ay
  const length = dx * dx + dy * dy
  const t = length === 0 ? 0 : clamp(((px - ax) * dx + (py - ay) * dy) / length, 0, 1)
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function expandPath(points: CanvasPoint[], stepPx: number, width: number, height: number): CanvasPoint[] {
  if (!points.length) return []
  const out = [points[0]!]
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]!, end = points[index]!
    const length = Math.hypot((end.x - start.x) * width, (end.y - start.y) * height)
    const steps = Math.max(1, Math.ceil(length / Math.max(1, stepPx)))
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps
      out.push({ x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t })
    }
  }
  return out
}

function hitsCircle(x: number, y: number, eraser: CanvasPoint[], radiusPx: number, width: number, height: number): boolean {
  return eraser.some(point => Math.hypot(x - point.x * width, y - point.y * height) <= radiusPx)
}

function splitKept(points: CanvasPoint[], erased: boolean[]): CanvasPoint[][] {
  const runs: CanvasPoint[][] = []
  let current: CanvasPoint[] = []
  points.forEach((point, index) => {
    if (erased[index]) {
      if (current.length) runs.push(current)
      current = []
    } else current.push(point)
  })
  if (current.length) runs.push(current)
  return runs
}

function simplifyRun(points: CanvasPoint[], width: number, height: number): CanvasPoint[] {
  const out: CanvasPoint[] = []
  for (const point of points) {
    const last = out.at(-1)
    if (!last || Math.hypot((point.x - last.x) * width, (point.y - last.y) * height) >= 1.5) out.push(point)
  }
  const end = points.at(-1)
  if (end && (out.at(-1)?.x !== end.x || out.at(-1)?.y !== end.y)) out.push(end)
  return out
}

function strokePieces(points: CanvasPoint[], reachPx: number, eraser: CanvasPoint[], width: number, height: number): CanvasPoint[][] {
  const samples = expandPath(points, 2, width, height)
  const erased = samples.map(point => hitsCircle(point.x * width, point.y * height, eraser, reachPx, width, height))
  if (erased.every(hit => !hit)) return [points]
  return splitKept(samples, erased).map(run => simplifyRun(run, width, height)).filter(run => run.length)
}

function shapeOutline(mark: ImageMarkup): CanvasPoint[] {
  if (mark.kind === 'brush') return mark.points
  if (mark.kind === 'line' || mark.kind === 'arrow') return [{ x: mark.x, y: mark.y }, { x: mark.x + mark.width, y: mark.y + mark.height }]
  if (mark.kind === 'rectangle') {
    const { x, y, width, height } = mark
    return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }, { x, y }]
  }
  if (mark.kind === 'ellipse') {
    const cx = mark.x + mark.width / 2, cy = mark.y + mark.height / 2, rx = Math.abs(mark.width) / 2, ry = Math.abs(mark.height) / 2
    return Array.from({ length: 49 }, (_, index) => {
      const angle = index / 48 * Math.PI * 2
      return { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry }
    })
  }
  return []
}

function charWidth(char: string, fontPx: number): number {
  if (char === ' ') return fontPx * 0.33
  return /[\u2e80-\u9fff\uac00-\ud7af\u3040-\u30ff\uff00-\uffef]/.test(char) ? fontPx : fontPx * 0.56
}

type TextMark = Extract<ImageMarkup, { kind: 'text' }>
interface GlyphBox { text: string; left: number; right: number }
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const measuredGlyphs = new WeakMap<TextMark, { fontPx: number; boxes: GlyphBox[] }>()

/** DOM 按字素测出混排后的实际位置。指针移动时，同一标注复用测量。 */
function markupGlyphBoxes(mark: TextMark, fontPx: number): GlyphBox[] {
  const cached = measuredGlyphs.get(mark)
  if (cached?.fontPx === fontPx) return cached.boxes
  const segments = [...graphemes.segment(mark.text)]
  let cursor = 0
  const boxes = segments.map(({ segment }) => {
    const left = cursor
    cursor += charWidth(segment, fontPx)
    return { text: segment, left, right: cursor }
  })
  if (typeof document !== 'undefined' && document.body) {
    const range = document.createRange()
    if (typeof range.getBoundingClientRect === 'function') {
      const sample = document.createElement('span')
      sample.dir = 'auto'
      sample.style.cssText = 'position:fixed;left:0;top:0;width:max-content;visibility:hidden;pointer-events:none;white-space:pre;letter-spacing:normal;'
      sample.style.font = `${mark.fontWeight} ${fontPx}px sans-serif`
      const content = document.createTextNode(mark.text)
      sample.append(content)
      document.body.append(sample)
      try {
        const origin = sample.getBoundingClientRect().left
        for (const [i, { index, segment }] of segments.entries()) {
          range.setStart(content, index)
          range.setEnd(content, index + segment.length)
          const rect = range.getBoundingClientRect()
          boxes[i] = { text: segment, left: rect.left - origin, right: rect.right - origin }
        }
      } finally {
        sample.remove()
      }
    }
  }
  measuredGlyphs.set(mark, { fontPx, boxes })
  return boxes
}

function rectHits(box: { x: number; y: number; w: number; h: number }, eraser: CanvasPoint[], radiusPx: number, width: number, height: number): boolean {
  return eraser.some(point => {
    const x = point.x * width, y = point.y * height
    const nearestX = clamp(x, box.x, box.x + box.w), nearestY = clamp(y, box.y, box.y + box.h)
    return Math.hypot(x - nearestX, y - nearestY) <= radiusPx
  })
}

/** 橡皮擦只去掉经过的那一段。笔画从中间断开，图形轮廓留下缺口，文字按被盖住的字删掉。 */
export function eraseMarkups(markups: ImageMarkup[], eraserPoints: CanvasPoint[], radiusPx: number, width: number, height: number, strokeScale = 1): ImageMarkup[] {
  if (radiusPx <= 0 || !eraserPoints.length) return markups
  const eraser = expandPath(eraserPoints, Math.max(1, radiusPx / 2), width, height)
  return markups.flatMap(mark => {
    if (mark.kind === 'text') {
      const fontPx = Math.max(1, mark.fontSize * height)
      const boxes = markupGlyphBoxes(mark, fontPx)
      const ink = markupTextInk(fontPx, mark.fontWeight, mark.text)
      const top = mark.y * height + (mark.height * height - ink.ascent - ink.descent) / 2
      const removed = boxes.map(({ left, right }) => {
        const start = Math.max(0, left + ink.left)
        const end = Math.min(mark.width * width, right + ink.left)
        return end > start && rectHits({ x: mark.x * width + start, y: top, w: end - start, h: ink.ascent + ink.descent }, eraser, radiusPx, width, height)
      })
      if (!removed.some(Boolean)) return [mark]
      // 在视觉顺序上分段，再按逻辑顺序取原文。反向文字的首字可能位于最右边。
      const pieces: ImageMarkup[] = []
      const visual = boxes.map((box, i) => ({ ...box, i })).sort((a, b) => a.left - b.left || a.i - b.i)
      let start = 0
      while (start < visual.length) {
        if (removed[visual[start]!.i]) { start++; continue }
        let end = start + 1
        while (end < visual.length && !removed[visual[end]!.i]) end++
        const run = visual.slice(start, end)
        const left = Math.min(...run.map(box => box.left)), right = Math.max(...run.map(box => box.right))
        const text = run.sort((a, b) => a.i - b.i).map(box => box.text).join('')
        const next = clampMarkup({ ...mark, id: run[0]!.i === 0 ? mark.id : newMarkupId(), text, x: mark.x + left / width, width: (right - left) / width })
        if (next) pieces.push(next)
        start = end
      }
      return pieces
    }
    const outline = shapeOutline(mark)
    if (!outline.length) return [mark]
    const strokePx = (mark.kind === 'brush' ? markupStrokePixels(mark.size, width, height) : markupStrokePixels(mark.strokeWidth, width, height)) * strokeScale
    const pieces = strokePieces(outline, radiusPx + strokePx / 2, eraser, width, height)
    if (pieces.length === 1 && pieces[0] === outline) return [mark]
    return pieces.flatMap(points => {
      if (mark.kind === 'line' || mark.kind === 'arrow') {
        if (points.length < 2) return []
        const start = points[0]!, end = points.at(-1)!
        const tip = { x: mark.x + mark.width, y: mark.y + mark.height }
        const keepsTip = mark.kind === 'arrow' && Math.hypot((end.x - tip.x) * width, (end.y - tip.y) * height) < 4
        const next = clampMarkup({ ...mark, id: newMarkupId(), kind: keepsTip ? 'arrow' : 'line', x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y })
        return next ? [next] : []
      }
      const next = clampMarkup({ id: newMarkupId(), kind: 'brush', color: mark.kind === 'brush' ? mark.color : mark.color, size: mark.kind === 'brush' ? mark.size : mark.strokeWidth, opacity: mark.kind === 'brush' ? mark.opacity : 1, points })
      return next ? [next] : []
    })
  })
}

export function hitTestMarkup(markups: ImageMarkup[], point: CanvasPoint, width: number, height: number, tolerancePx = 8): string | null {
  for (let index = markups.length - 1; index >= 0; index -= 1) {
    const mark = markups[index]!
    if (mark.kind === 'brush') {
      const radius = markupStrokePixels(mark.size, width, height) / 2 + tolerancePx
      const hit = mark.points.some((current, pointIndex) => pointIndex === 0
        ? Math.hypot((point.x - current.x) * width, (point.y - current.y) * height) <= radius
        : distanceToSegment(point, mark.points[pointIndex - 1]!, current, width, height) <= radius)
      if (hit) return mark.id
    } else if (mark.kind === 'line' || mark.kind === 'arrow') {
      if (distanceToSegment(point, { x: mark.x, y: mark.y }, { x: mark.x + mark.width, y: mark.y + mark.height }, width, height) <= markupStrokePixels(mark.strokeWidth, width, height) / 2 + tolerancePx) return mark.id
    } else if (point.x >= mark.x && point.y >= mark.y && point.x <= mark.x + mark.width && point.y <= mark.y + mark.height) return mark.id
  }
  return null
}

export function markupHandles(mark: ImageMarkup): Array<{ handle: MarkupHandle; x: number; y: number }> {
  if (mark.kind === 'brush') return []
  if (mark.kind === 'line' || mark.kind === 'arrow') return [{ handle: 'start', x: mark.x, y: mark.y }, { handle: 'end', x: mark.x + mark.width, y: mark.y + mark.height }]
  const { x, y, width, height } = mark
  return [
    { handle: 'nw', x, y }, { handle: 'n', x: x + width / 2, y }, { handle: 'ne', x: x + width, y },
    { handle: 'e', x: x + width, y: y + height / 2 }, { handle: 'se', x: x + width, y: y + height },
    { handle: 's', x: x + width / 2, y: y + height }, { handle: 'sw', x, y: y + height }, { handle: 'w', x, y: y + height / 2 },
  ]
}

export function hitTestHandle(mark: ImageMarkup, point: CanvasPoint, width: number, height: number, radiusPx: number): MarkupHandle | null {
  const hit = markupHandles(mark).find(handle => Math.hypot((point.x - handle.x) * width, (point.y - handle.y) * height) <= radiusPx)
  return hit?.handle ?? null
}

export interface MarkupPaintContext {
  save(): void
  restore(): void
  beginPath(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  closePath(): void
  arc(x: number, y: number, radius: number, start: number, end: number): void
  ellipse(x: number, y: number, radiusX: number, radiusY: number, rotation: number, start: number, end: number): void
  rect(x: number, y: number, width: number, height: number): void
  clip(): void
  stroke(): void
  fill(): void
  fillText(text: string, x: number, y: number): void
  strokeStyle: string
  fillStyle: string
  lineWidth: number
  lineCap: CanvasLineCap
  lineJoin: CanvasLineJoin
  font: string
  textAlign: CanvasTextAlign
  textBaseline: CanvasTextBaseline
  globalAlpha: number
}

function arrowHead(x1: number, y1: number, x2: number, y2: number, length: number): Array<{ x: number; y: number }> {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const spread = Math.PI / 7
  return [
    { x: x2 - length * Math.cos(angle - spread), y: y2 - length * Math.sin(angle - spread) },
    { x: x2, y: y2 },
    { x: x2 - length * Math.cos(angle + spread), y: y2 - length * Math.sin(angle + spread) },
  ]
}

/** 在已经对齐到可见区域左上角的坐标系里绘制标注。width/height 是导出像素，不是容器坐标。 */
export function paintImageMarkups(context: CanvasRenderingContext2D | MarkupPaintContext, markups: ImageMarkup[], width: number, height: number): void {
  for (const mark of markups) {
    context.save()
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.globalAlpha = mark.kind === 'brush' ? mark.opacity : 1
    context.strokeStyle = mark.color
    context.fillStyle = mark.color
    if (mark.kind === 'brush') {
      const radius = markupStrokePixels(mark.size, width, height) / 2
      context.lineWidth = radius * 2
      context.beginPath()
      mark.points.forEach((point, index) => {
        const x = point.x * width
        const y = point.y * height
        if (index === 0) context.moveTo(x, y)
        else context.lineTo(x, y)
      })
      if (mark.points.length === 1) context.arc(mark.points[0]!.x * width, mark.points[0]!.y * height, radius, 0, Math.PI * 2)
      mark.points.length === 1 ? context.fill() : context.stroke()
    } else if (mark.kind === 'text') {
      const fontPx = Math.max(1, mark.fontSize * height)
      const boxX = mark.x * width
      const boxY = mark.y * height
      const boxHeight = mark.height * height
      context.font = `${mark.fontWeight} ${fontPx}px sans-serif`
      context.textAlign = 'left'
      context.textBaseline = 'alphabetic'
      const measurable = context as CanvasRenderingContext2D
      const display = isolatedMarkupText(mark.text)
      const fallback = markupTextInk(fontPx, mark.fontWeight, mark.text)
      const ink = typeof measurable.measureText === 'function' ? inkFromMetrics(measurable.measureText(display), fallback) : fallback
      context.beginPath()
      context.rect(boxX, boxY, mark.width * width, boxHeight)
      context.clip()
      context.fillText(display, boxX + ink.left, boxY + markupTextBaseline(boxHeight, ink))
    } else {
      const stroke = markupStrokePixels(mark.strokeWidth, width, height)
      context.lineWidth = stroke
      const x = mark.x * width
      const y = mark.y * height
      const boxWidth = mark.width * width
      const boxHeight = mark.height * height
      context.beginPath()
      if (mark.kind === 'rectangle') context.rect(x, y, boxWidth, boxHeight)
      else if (mark.kind === 'ellipse') context.ellipse(x + boxWidth / 2, y + boxHeight / 2, Math.abs(boxWidth) / 2, Math.abs(boxHeight) / 2, 0, 0, Math.PI * 2)
      else {
        context.moveTo(x, y)
        context.lineTo(x + boxWidth, y + boxHeight)
      }
      context.stroke()
      if (mark.kind === 'arrow') {
        const head = arrowHead(x, y, x + boxWidth, y + boxHeight, Math.max(10, stroke * 3.5))
        context.beginPath()
        context.moveTo(head[0]!.x, head[0]!.y)
        context.lineTo(head[1]!.x, head[1]!.y)
        context.lineTo(head[2]!.x, head[2]!.y)
        context.stroke()
      }
    }
    context.restore()
  }
}

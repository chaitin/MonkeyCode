/**
 * [INPUT]: 依赖本地图片加载入口、媒体字节与现有业务参数。
 * [OUTPUT]: 提供画布标注、裁剪与遮罩合成；保留原像素算法与参数。
 * [POS]: 设计图片操作；操作内获取 sharp，模块求值不加载原生绑定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageProcessing } from '../media/image-processing.ts'
import type { ImageCanvasNode, ImageMarkup } from '@monkeyai/protocol'

const MAX_EDGE = 2048

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] ?? char)
}

function arrowPoints(x1: number, y1: number, x2: number, y2: number, length: number): string {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const spread = Math.PI / 7
  const left = { x: x2 - length * Math.cos(angle - spread), y: y2 - length * Math.sin(angle - spread) }
  const right = { x: x2 - length * Math.cos(angle + spread), y: y2 - length * Math.sin(angle + spread) }
  return `${left.x},${left.y} ${x2},${y2} ${right.x},${right.y}`
}

/** 标注叠在可见区域上。字号和线宽按这张图像素计算，和画面上的相对位置一致。 */
export function markupOverlaySvg(markups: ImageMarkup[], width: number, height: number): string {
  const edge = Math.max(1, Math.min(width, height))
  const marks = markups.map(mark => {
    if (mark.kind === 'brush') {
      const stroke = mark.size * edge
      const points = mark.points.map(point => `${point.x * width},${point.y * height}`).join(' ')
      return mark.points.length === 1
        ? `<circle cx="${mark.points[0]!.x * width}" cy="${mark.points[0]!.y * height}" r="${stroke / 2}" fill="${mark.color}" opacity="${mark.opacity}"/>`
        : `<polyline points="${points}" fill="none" stroke="${mark.color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" opacity="${mark.opacity}"/>`
    }
    if (mark.kind === 'text') {
      const fontPx = Math.max(1, mark.fontSize * height)
      const boxX = mark.x * width
      const boxY = mark.y * height
      const boxHeight = mark.height * height
      const ascent = fontPx * 0.832
      const descent = fontPx * 0.111
      const baseline = boxY + (boxHeight - ascent - descent) / 2 + ascent
      return `<text x="${boxX + fontPx * -0.038}" y="${baseline}" font-family="PingFang SC, Hiragino Sans GB, Noto Sans CJK SC, Noto Sans SC, sans-serif" font-size="${fontPx}" font-weight="${mark.fontWeight}" fill="${mark.color}">${escapeXml(mark.text)}</text>`
    }
    const stroke = mark.strokeWidth * edge
    const x = mark.x * width
    const y = mark.y * height
    const boxWidth = mark.width * width
    const boxHeight = mark.height * height
    const common = `fill="none" stroke="${mark.color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"`
    if (mark.kind === 'rectangle') return `<rect x="${Math.min(x, x + boxWidth)}" y="${Math.min(y, y + boxHeight)}" width="${Math.abs(boxWidth)}" height="${Math.abs(boxHeight)}" ${common}/>`
    if (mark.kind === 'ellipse') return `<ellipse cx="${x + boxWidth / 2}" cy="${y + boxHeight / 2}" rx="${Math.abs(boxWidth) / 2}" ry="${Math.abs(boxHeight) / 2}" ${common}/>`
    const line = `<line x1="${x}" y1="${y}" x2="${x + boxWidth}" y2="${y + boxHeight}" ${common}/>`
    return mark.kind === 'arrow' ? `${line}<polyline points="${arrowPoints(x, y, x + boxWidth, y + boxHeight, Math.max(10, stroke * 3.5))}" ${common}/>` : line
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${marks.join('')}</svg>`
}

function cropPixels(crop: NonNullable<ImageCanvasNode['crop']>, width: number, height: number) {
  const left = Math.min(width - 1, Math.max(0, Math.floor(crop.x * width)))
  const top = Math.min(height - 1, Math.max(0, Math.floor(crop.y * height)))
  return {
    left,
    top,
    width: Math.max(1, Math.min(width - left, Math.ceil((crop.x + crop.width) * width) - left)),
    height: Math.max(1, Math.min(height - top, Math.ceil((crop.y + crop.height) * height) - top)),
  }
}

/** 生成模型能看见的那一张：可见区域上叠着画笔、图形和文字，不改原文件。 */
export async function compositeMarkedImage(data: Buffer, node: Pick<ImageCanvasNode, 'markups' | 'crop' | 'mask' | 'rotation' | 'flipX' | 'flipY'>): Promise<Buffer> {
  let image = (await imageProcessing.require())(data, { limitInputPixels: 20_000_000, animated: false }).rotate().ensureAlpha()
  const sized = await image.metadata()
  if (!sized.width || !sized.height) throw new Error('invalid_marked_image')
  if (node.crop) image = image.extract(cropPixels(node.crop, sized.width, sized.height))
  const visible = await image.png().toBuffer({ resolveWithObject: true })
  let width = visible.info.width
  let height = visible.info.height
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height))
  let pixels = visible.data
  if (scale < 1) {
    width = Math.max(1, Math.round(width * scale))
    height = Math.max(1, Math.round(height * scale))
    pixels = await (await imageProcessing.require())(pixels).resize(width, height).png().toBuffer()
  }
  if (node.mask && node.mask.length >= 3) {
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><polygon points="${node.mask.map(point => `${point.x * width},${point.y * height}`).join(' ')}" fill="white"/></svg>`)
    pixels = await (await imageProcessing.require())(pixels).composite([{ input: svg, blend: 'dest-in' }]).png().toBuffer()
  }
  const overlay = Buffer.from(markupOverlaySvg(node.markups ?? [], width, height))
  let composed = (await imageProcessing.require())(pixels).composite([{ input: overlay }])
  if (node.flipX) composed = composed.flop()
  if (node.flipY) composed = composed.flip()
  const rotation = ((node.rotation ?? 0) % 360 + 360) % 360
  if (rotation) composed = composed.rotate(rotation, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
  return composed.png().toBuffer()
}

import type { CanvasCrop, ImageMarkup } from '@monkeyai/protocol'

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export function markupCenter(mark: ImageMarkup): { x: number; y: number } {
  if (mark.kind === 'brush') return mark.points[Math.floor(mark.points.length / 2)] ?? { x: 0.5, y: 0.5 }
  return { x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 }
}

function remapPoint(point: { x: number; y: number }, crop: CanvasCrop): { x: number; y: number } {
  return { x: clamp((point.x - crop.x) / crop.width, -1, 2), y: clamp((point.y - crop.y) / crop.height, -1, 2) }
}

function remapImageMarkup(mark: ImageMarkup, crop: CanvasCrop, sourceWidth: number, sourceHeight: number): ImageMarkup | undefined {
  if (!(crop.width > 0) || !(crop.height > 0) || !(sourceWidth > 0) || !(sourceHeight > 0)) return undefined
  const scale = Math.min(sourceWidth, sourceHeight) / Math.min(crop.width * sourceWidth, crop.height * sourceHeight)
  if (mark.kind === 'brush') return { ...mark, size: clamp(mark.size * scale, 0.002, 0.25), points: mark.points.map(point => remapPoint(point, crop)) }
  if (mark.kind === 'text') return {
    ...mark,
    x: clamp((mark.x - crop.x) / crop.width, -0.5, 1.5),
    y: clamp((mark.y - crop.y) / crop.height, -0.5, 1.5),
    width: clamp(mark.width / crop.width, 0.04, 1),
    height: clamp(mark.height / crop.height, 0.03, 1),
    fontSize: clamp(mark.fontSize / crop.height, 0.02, 0.3),
  }
  const width = clamp(mark.width / crop.width, -2, 2)
  const height = clamp(mark.height / crop.height, -2, 2)
  if ((mark.kind === 'rectangle' || mark.kind === 'ellipse') && (width < 0.005 || height < 0.005)) return undefined
  if ((mark.kind === 'line' || mark.kind === 'arrow') && Math.hypot(width, height) < 0.005) return undefined
  return { ...mark, strokeWidth: clamp(mark.strokeWidth * scale, 0.002, 0.25), x: clamp((mark.x - crop.x) / crop.width, -1, 2), y: clamp((mark.y - crop.y) / crop.height, -1, 2), width, height }
}

/** 原容器被拆成图层后，把标注按中心点放到对应图层，并换算到该图层自己的可见区域。 */
export function assignImageMarkups(markups: ImageMarkup[] | undefined, crops: CanvasCrop[], sourceWidth: number, sourceHeight: number): ImageMarkup[][] {
  const assigned = crops.map(() => [] as ImageMarkup[])
  if (!markups?.length || !crops.length) return assigned
  const largest = crops.reduce((best, crop, index) => crop.width * crop.height > crops[best]!.width * crops[best]!.height ? index : best, 0)
  for (const mark of markups) {
    const center = markupCenter(mark)
    const hit = crops.findIndex(crop => center.x >= crop.x - 1e-6 && center.y >= crop.y - 1e-6 && center.x <= crop.x + crop.width + 1e-6 && center.y <= crop.y + crop.height + 1e-6)
    const next = remapImageMarkup(mark, crops[hit >= 0 ? hit : largest]!, sourceWidth, sourceHeight)
    if (next) assigned[hit >= 0 ? hit : largest]!.push(next)
  }
  return assigned
}

import type { VideoWatermark } from '@monkeyai/protocol'

const weights = { regular: 400, medium: 500, semibold: 600, bold: 700 }
export async function prepareVideoWatermark(watermark?: VideoWatermark) {
  if (watermark && document.fonts) await document.fonts.load(`${weights[watermark.fontWeight]} ${watermark.fontSize}px ${watermark.fontFamily}`, watermark.text)
}

/** 与容器预览共用九宫格左上锚点和旋转后的平铺尺寸；参考尺寸是容器的未缩放尺寸。 */
export function drawVideoWatermark(ctx: CanvasRenderingContext2D, watermark: VideoWatermark, width: number, height: number, referenceWidth: number, referenceHeight: number) {
  ctx.save()
  ctx.scale(width / referenceWidth, height / referenceHeight)
  ctx.font = `${weights[watermark.fontWeight]} ${watermark.fontSize}px ${watermark.fontFamily}`
  ctx.fillStyle = watermark.color; ctx.globalAlpha = watermark.opacity
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  if (watermark.shadow) { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowOffsetY = 2; ctx.shadowBlur = 5 }
  const radians = watermark.rotation * Math.PI / 180
  if (watermark.layout === 'single') {
    const positions = ['top-left', 'top-center', 'top-right', 'middle-left', 'center', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right']
    const index = Math.max(0, positions.indexOf(watermark.position ?? 'center'))
    ctx.translate(index % 3 / 3 * referenceWidth, Math.floor(index / 3) / 3 * referenceHeight)
    ctx.rotate(radians); ctx.textBaseline = 'top'; ctx.fillText(watermark.text, 0, 0)
  } else {
    const metrics = ctx.measureText(watermark.text)
    const left = metrics.actualBoundingBoxLeft, ascent = metrics.actualBoundingBoxAscent
    const textWidth = left + metrics.actualBoundingBoxRight, textHeight = ascent + metrics.actualBoundingBoxDescent
    const gap = watermark.spacing + (watermark.shadow ? 10 : 0)
    const tileWidth = Math.max(1, Math.ceil(Math.abs(textWidth * Math.cos(radians)) + Math.abs(textHeight * Math.sin(radians)) + gap))
    const tileHeight = Math.max(1, Math.ceil(Math.abs(textWidth * Math.sin(radians)) + Math.abs(textHeight * Math.cos(radians)) + gap))
    for (let y = tileHeight / 2; y < referenceHeight + tileHeight; y += tileHeight) for (let x = tileWidth / 2; x < referenceWidth + tileWidth; x += tileWidth) {
      ctx.save(); ctx.translate(x, y); ctx.rotate(radians); ctx.fillText(watermark.text, left - textWidth / 2, ascent - textHeight / 2); ctx.restore()
    }
  }
  ctx.restore()
}

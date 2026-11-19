/**
 * [INPUT]: 依赖固定底图、用户批注和归一化选区。
 * [OUTPUT]: 合成预览与最终发送共用的 PNG；编号落在实际点击点，不在发送阶段重新截图；文档未就绪不与浮层遮挡混报。
 * [POS]: 批注图片的唯一绘制规则，独立于第三方网页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BROWSER_ANNOTATION_LIMITS as LIMITS, type BrowserAnnotation } from '@monkeyai/protocol'
export const ANNOTATION_COLOR = '#2f93ff'
export async function renderBrowserAnnotation(source: string, annotation: BrowserAnnotation): Promise<string> {
  const image = new Image()
  image.src = source
  await image.decode()
  const { width, height } = annotation
  if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('底图尺寸不一致，请重新截图')
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法绘制截图，请重试')
  context.drawImage(image, 0, 0)
  const unit = Math.max(1, Math.min(width / 1200, height / 800))
  context.strokeStyle = ANNOTATION_COLOR
  context.lineWidth = Math.max(2, 2 * unit)
  context.font = 'bold ' + Math.round(13 * unit) + 'px sans-serif'
  context.textAlign = 'center'; context.textBaseline = 'middle'
  for (const item of annotation.items) {
    const r = item.rect, x = r.x * width, y = r.y * height, radius = 12 * unit
    context.strokeRect(x, y, r.width * width, r.height * height)
    const cx = Math.min(width - radius, Math.max(radius, item.point ? item.point.x * width : x)), cy = Math.min(height - radius, Math.max(radius, item.point ? item.point.y * height : y))
    context.beginPath(); context.arc(cx, cy, radius, 0, Math.PI * 2)
    context.fillStyle = ANNOTATION_COLOR; context.fill()
    context.fillStyle = '#ffffff'; context.fillText(String(item.number), cx, cy)
  }
  const result = canvas.toDataURL('image/png')
  if (result.length > Math.ceil(LIMITS.bytes * 4 / 3) + 64) throw new Error('标记截图超过 8 MiB，请缩小视口后重新截图')
  return result
}
export function annotationError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('annotation_use_region')) return '此元素无法可靠定位，请使用区域批注'
  if (message.includes('tab_in_use')) return '网页正在被操作或调试，请等待操作结束后重试'
  if (message.includes('annotation_capture_changed')) return '截图期间页面发生了变化，请重新选择'
  if (message.includes('annotation_capture_too_large')) return '截图超过尺寸或 8 MiB 上限，请缩小视口后重试'
  if (message.includes('annotation_storage_full')) return '批注素材空间已满，未添加本次批注'
  if (message.includes('annotation_page_unavailable')) return '网页内容尚未准备好，请稍后再试'
  return message
}

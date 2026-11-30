/**
 * [INPUT]: 依赖固定底图、归一化选区、统一错误解包及展示方的翻译函数。
 * [OUTPUT]: 合成预览与最终发送共用的 PNG；编号落在实际点击点，不在发送阶段重新截图；文档未就绪不与浮层遮挡混报。
 * [POS]: 批注图片的唯一绘制规则，独立于第三方网页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { errorMessage } from '@/shared/errors'
import { BROWSER_ANNOTATION_LIMITS as LIMITS, ErrorCode, type BrowserAnnotation } from '@monkeyai/protocol'
export const ANNOTATION_COLOR = '#2f93ff'
export async function renderBrowserAnnotation(source: string, annotation: BrowserAnnotation): Promise<string> {
  const image = new Image()
  image.src = source
  await image.decode()
  const { width, height } = annotation
  if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('annotation_wrong_size')
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('annotation_draw_failed')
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
  if (result.length > Math.ceil(LIMITS.bytes * 4 / 3) + 64) throw new Error('annotation_png_too_large')
  return result
}
const annotationMessages: Record<string, string> = {
  annotation_use_region: 'webAnnotation.useRegion',
  tab_in_use: 'webAnnotation.tabInUse',
  annotation_capture_changed: 'webAnnotation.pageChanged',
  annotation_capture_too_large: 'webAnnotation.captureTooLarge',
  annotation_storage_full: 'webAnnotation.storageFull',
  annotation_page_unavailable: 'webAnnotation.notReady',
  annotation_wrong_size: 'webAnnotation.wrongSize',
  annotation_draw_failed: 'webAnnotation.drawFailed',
  annotation_png_too_large: 'webAnnotation.pngTooLarge',
  annotation_missing_screenshot: 'webAnnotation.screenshotMissing',
  [ErrorCode.annotationPageObscured]: 'webAnnotation.pageObscured',
  [ErrorCode.annotationSavingBusy]: 'webAnnotation.savingBusy',
  [ErrorCode.annotationPageOperationFailed]: 'webAnnotation.pageOperationFailed',
  [ErrorCode.annotationTargetGone]: 'webAnnotation.targetMissing',
  annotation_base_missing: 'webAnnotation.baseMissing',
  annotation_draft_changed: 'webAnnotation.draftChanged',
  annotation_limit_exceeded: 'webAnnotation.limit',
}
export function annotationError(error: unknown, translate: (key: string) => string): string {
  const message = errorMessage(error)
  const code = message.match(/\b(?:annotation_[a-z_]+|tab_in_use)\b/)?.[0]
  const key = code && annotationMessages[code]
  return key ? translate(key) : message
}

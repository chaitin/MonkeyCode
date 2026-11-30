/**
 * [INPUT]: HTML 原稿与真实 PPTX 渲染的文字位置、页尺寸和像素差异。
 * [OUTPUT]: 用可读内部诊断拒绝尺寸不匹配的位图；生成逐页问题代码和原始计数或像素差异比例，不把像素不一致直接判为损坏。
 * [POS]: PPTX 排版校验的纯判断逻辑；不读取文件、不调用模型、不把产物转为图片版。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ImageCapabilityFailure } from '@monkeyai/protocol'

export type LayoutFinding = { slide: number; severity: 'error' | 'warning' } & (
  | { code: 'invalid_page_size' | 'page_aspect_ratio' | 'editable_text_missing' | 'text_outside_page' | 'page_missing' | 'page_validation_unavailable' | 'validation_unavailable' }
  | { code: 'text_missing' | 'text_layout_changed' | 'text_reflowed' | 'visual_difference'; value: number }
  | { code: 'page_count_mismatch'; expected: number; actual: number }
  | { code: ImageCapabilityFailure['error']; imageFailure: ImageCapabilityFailure }
)

export interface LayoutRect { x: number; y: number; width: number; height: number }
export interface LayoutText extends LayoutRect { text: string; lines?: number }
export interface SlideLayout {
  width: number
  height: number
  texts: LayoutText[]
  masks: LayoutRect[]
}

export function layoutText(text: string): string {
  return text.normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]/gu, '')
}

function counts(text: string): Map<string, number> {
  const result = new Map<string, number>()
  for (const char of layoutText(text)) result.set(char, (result.get(char) ?? 0) + 1)
  return result
}

function missingText(expected: string, actual: string): number {
  const available = counts(actual)
  let missing = 0
  for (const [char, count] of counts(expected)) missing += Math.max(0, count - (available.get(char) ?? 0))
  return missing
}

export function intersects(a: LayoutRect, b: LayoutRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

export function compareSlideLayout(slide: number, source: SlideLayout, rendered: SlideLayout, visualDifference: number): LayoutFinding[] {
  const issues: LayoutFinding[] = []
  if (![source.width, source.height, rendered.width, rendered.height].every(value => Number.isFinite(value) && value > 0)) {
    issues.push({ slide, severity: 'error', code: 'invalid_page_size' })
    return issues
  }
  if (Math.abs(source.width / source.height - rendered.width / rendered.height) > 0.015) issues.push({ slide, severity: 'error', code: 'page_aspect_ratio' })
  const normalize = (rect: LayoutRect, layout: SlideLayout): LayoutRect => ({ x: rect.x / layout.width, y: rect.y / layout.height, width: rect.width / layout.width, height: rect.height / layout.height })
  const masks = source.masks.map(rect => normalize(rect, source))
  const visible = (rect: LayoutRect) => !masks.some(mask => intersects(rect, mask))
  const sourceTexts = source.texts.map(text => ({ ...text, ...normalize(text, source) })).filter(text => layoutText(text.text) && visible(text))
  const renderedTexts = rendered.texts.map(text => ({ ...text, ...normalize(text, rendered) })).filter(text => layoutText(text.text) && visible(text))
  const expected = sourceTexts.map(text => text.text).join('')
  const actual = renderedTexts.map(text => text.text).join('')
  const length = [...layoutText(expected)].length
  const missing = missingText(expected, actual)
  if (length > 0 && !layoutText(actual)) issues.push({ slide, severity: 'error', code: 'editable_text_missing' })
  else if (missing > 0) issues.push({ slide, severity: missing / Math.max(length, 1) > 0.05 ? 'error' : 'warning', code: 'text_missing', value: missing })
  if (renderedTexts.some(text => text.x < -0.005 || text.y < -0.015 || text.x + text.width > 1.005 || text.y + text.height > 1.015)) issues.push({ slide, severity: 'error', code: 'text_outside_page' })
  let displaced = 0
  let reflowed = 0
  for (const text of sourceTexts) {
    if ([...layoutText(text.text)].length < 3) continue
    // 保留字体度量及基线的容差；只在原位置附近找不到原文字时提示位置/换行问题。
    const nearby = { x: text.x - 0.012, y: text.y - 0.018, width: text.width + 0.024, height: text.height + 0.036 }
    const candidates = renderedTexts.filter(item => intersects(item, nearby))
    if (missingText(text.text, candidates.map(item => item.text).join('')) > 0) displaced++
    else if (text.lines === 1 && candidates.length > 1) {
      const matching = candidates.filter(item => [...layoutText(item.text)].some(char => layoutText(text.text).includes(char)))
      const tops = matching.map(item => item.y).sort((a, b) => a - b)
      if (tops.some(top => top - (tops[0] ?? top) > Math.max(text.height * 0.6, 0.015))) reflowed++
    }
  }
  if (displaced) issues.push({ slide, severity: 'warning', code: 'text_layout_changed', value: displaced })
  if (reflowed) issues.push({ slide, severity: 'warning', code: 'text_reflowed', value: reflowed })
  if (visualDifference > 0.035) issues.push({ slide, severity: 'warning', code: 'visual_difference', value: visualDifference })
  return issues
}

/** 接收同尺寸 RGB 位图；忽略标记为原生图表的区域及小幅抗锯齿差异。 */
export function visualDifference(source: Uint8Array, actual: Uint8Array, width: number, height: number, masks: LayoutRect[]): number {
  if (source.length !== width * height * 3 || actual.length !== source.length) throw new Error('PPTX validation requires matching RGB bitmap sizes')
  let changed = 0, compared = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (masks.some(mask => x / width >= mask.x && x / width <= mask.x + mask.width && y / height >= mask.y && y / height <= mask.y + mask.height)) continue
    const offset = (y * width + x) * 3
    const difference = (Math.abs(source[offset]! - actual[offset]!) + Math.abs(source[offset + 1]! - actual[offset + 1]!) + Math.abs(source[offset + 2]! - actual[offset + 2]!)) / 3
    if (difference > 36) changed++
    compared++
  }
  return compared ? changed / compared : 0
}

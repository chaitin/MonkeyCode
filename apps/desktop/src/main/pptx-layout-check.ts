/**
 * [INPUT]: HTML 原稿与真实 PPTX 渲染的文字位置、页尺寸和像素差异。
 * [OUTPUT]: 用可读内部诊断拒绝尺寸不匹配的位图；生成逐页的缺字、越界、位置/换行及视觉差异问题，不把像素不一致直接判为损坏。
 * [POS]: PPTX 排版校验的纯判断逻辑；不读取文件、不调用模型、不把产物转为图片版。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SlideDeckValidationIssue } from '@monkeyai/host-bridge'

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

export function compareSlideLayout(slide: number, source: SlideLayout, rendered: SlideLayout, visualDifference: number): SlideDeckValidationIssue[] {
  const issues: SlideDeckValidationIssue[] = []
  const add = (severity: 'error' | 'warning', code: string, message: string) => issues.push({ slide, severity, code, message })
  if (![source.width, source.height, rendered.width, rendered.height].every(value => Number.isFinite(value) && value > 0)) {
    add('error', 'invalid_page_size', '页面尺寸无效，无法完成排版校验。')
    return issues
  }
  if (Math.abs(source.width / source.height - rendered.width / rendered.height) > 0.015) add('error', 'page_aspect_ratio', '导出后的页面宽高比与 HTML 原稿不同。')
  const normalize = (rect: LayoutRect, layout: SlideLayout): LayoutRect => ({ x: rect.x / layout.width, y: rect.y / layout.height, width: rect.width / layout.width, height: rect.height / layout.height })
  const masks = source.masks.map(rect => normalize(rect, source))
  const visible = (rect: LayoutRect) => !masks.some(mask => intersects(rect, mask))
  const sourceTexts = source.texts.map(text => ({ ...text, ...normalize(text, source) })).filter(text => layoutText(text.text) && visible(text))
  const renderedTexts = rendered.texts.map(text => ({ ...text, ...normalize(text, rendered) })).filter(text => layoutText(text.text) && visible(text))
  const expected = sourceTexts.map(text => text.text).join('')
  const actual = renderedTexts.map(text => text.text).join('')
  const length = [...layoutText(expected)].length
  const missing = missingText(expected, actual)
  if (length > 0 && !layoutText(actual)) add('error', 'editable_text_missing', '原稿中的文字未出现在 PPTX 渲染中，可能缺字、不可见或被裁切。')
  else if (missing > 0) add(missing / Math.max(length, 1) > 0.05 ? 'error' : 'warning', 'text_missing', `与原稿相比有 ${missing} 个文字字符未匹配，请检查缺字或截断。`)
  if (renderedTexts.some(text => text.x < -0.005 || text.y < -0.015 || text.x + text.width > 1.005 || text.y + text.height > 1.015)) add('error', 'text_outside_page', 'PPTX 渲染中的文字超出页面边界。')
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
  if (displaced) add('warning', 'text_layout_changed', `有 ${displaced} 处文字的位置、大小或换行与 HTML 原稿不同。`)
  if (reflowed) add('warning', 'text_reflowed', `有 ${reflowed} 处原稿单行文字在 PPTX 中疑似重新换行。`)
  if (visualDifference > 0.035) add('warning', 'visual_difference', `页面约 ${(visualDifference * 100).toFixed(1)}% 的区域存在明显视觉差异，请对照图片、裁切、颜色和元素位置。`)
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

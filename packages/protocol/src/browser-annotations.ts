/**
 * [INPUT]: 仅依赖截图尺寸、归一化选区和用户输入，不接收网页 DOM。
 * [OUTPUT]: 共享批注附件、实际点击点、预算及边界校验；几何元数据只供界面使用。
 * [POS]: 浏览器、草稿、队列和历史共用的固定截图批注契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export interface BrowserAnnotationRect { x: number; y: number; width: number; height: number }
export interface BrowserAnnotationItem { id: string; number: number; text: string; rect: BrowserAnnotationRect; /** 实际点击点，按固定截图归一化；省略时使用选区左上角。 */ point?: { x: number; y: number } }
export interface BrowserAnnotation {
  version: 1
  id: string
  url: string
  title: string
  capturedAt: number
  width: number
  height: number
  /** 控制端保留的无标记底图；不可作为模型附件发送。 */
  baseUri?: string
  items: BrowserAnnotationItem[]
}
export const BROWSER_ANNOTATION_LIMITS = { text: 2000, totalText: 16000, items: 32, screenshots: 8, bytes: 8 * 1024 * 1024, pixels: 16_000_000, edge: 8192 } as const
export function isBrowserAnnotation(value: unknown): value is BrowserAnnotation {
  if (!value || typeof value !== 'object') return false
  const a = value as BrowserAnnotation
  if (a.version !== 1 || typeof a.id !== 'string' || !/^[\w-]{1,80}$/.test(a.id) ||
    typeof a.url !== 'string' || a.url.length > 8192 || typeof a.title !== 'string' || a.title.length > 1024 ||
    !Number.isFinite(a.capturedAt) || !Number.isInteger(a.width) || !Number.isInteger(a.height) ||
    a.width <= 0 || a.height <= 0 || Math.max(a.width, a.height) > BROWSER_ANNOTATION_LIMITS.edge ||
    a.width * a.height > BROWSER_ANNOTATION_LIMITS.pixels || a.baseUri !== undefined && (typeof a.baseUri !== 'string' || a.baseUri.length > 8192) ||
    !Array.isArray(a.items) || !a.items.length || a.items.length > BROWSER_ANNOTATION_LIMITS.items) return false
  let total = 0
  const ids = new Set<string>(), numbers = new Set<number>()
  for (const item of a.items) {
    if (!item || typeof item.id !== 'string' || !/^[\w-]{1,80}$/.test(item.id) || ids.has(item.id) ||
      !Number.isInteger(item.number) || item.number <= 0 || item.number > 10000 || numbers.has(item.number) ||
      typeof item.text !== 'string' || !item.text.trim() || Array.from(item.text).length > BROWSER_ANNOTATION_LIMITS.text) return false
    const r = item.rect
    if (!r || ![r.x, r.y, r.width, r.height].every(Number.isFinite) || r.x < 0 || r.y < 0 || r.width <= 0 || r.height <= 0 ||
      r.x + r.width > 1.000001 || r.y + r.height > 1.000001) return false
    if (item.point !== undefined && (!item.point || ![item.point.x, item.point.y].every(Number.isFinite) || item.point.x < 0 || item.point.y < 0 || item.point.x > 1 || item.point.y > 1)) return false
    total += Array.from(item.text).length
    ids.add(item.id); numbers.add(item.number)
  }
  return total <= BROWSER_ANNOTATION_LIMITS.totalText
}
export function browserAnnotationText(annotation: BrowserAnnotation): string {
  return ['网页截图批注（编号对应图片中的标记）：', ...annotation.items.map(item => item.number + '. ' + item.text)].join('\n')
}

interface SlideLike {
  id?: string
  title?: string
  slideIndex?: number
  x: number
  y: number
  width: number
  height: number
  zIndex: number
}

export interface SlideFooter { page: number; total?: number }

/** 模板用 data-label="01 Cover" 标页序，封面没有页脚。优先用这个，再用文末「02 / 11」。 */
export function slideMarker(content: string): SlideFooter | undefined {
  const footer = slideFooterPage(content)
  const label = content.match(/data-label=["']0*(\d{1,3})\b/i)
  if (!label) return footer
  const page = Number(label[1])
  if (!Number.isInteger(page) || page < 1) return footer
  return { page, total: footer?.total }
}

/** 只认文末页脚「09 / 11」。标题和正文里的数字不能当页码。 */
export function slideFooterPage(content: string): SlideFooter | undefined {
  const text = content.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ').trim()
  const tail = text.slice(-240)
  const match = tail.match(/(\d{1,3})\s*\/\s*(\d{1,3})\s*$/) ?? tail.match(/(\d{1,3})\s*\/\s*(\d{1,3})(?!.*\d{1,3}\s*\/\s*\d{1,3})/)
  if (!match) return undefined
  const page = Number(match[1])
  const total = Number(match[2])
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(total) || total < page) return undefined
  return { page, total }
}

/** 封面经常没有页脚。已识别出 2..N 时，把缺号补到没有页脚的那一页，避免它掉到末尾再被标成另一个 11。 */
export function assignSlidePages(ids: string[], found: Record<string, SlideFooter | undefined>): Record<string, number> {
  const totals = Object.values(found).flatMap(item => item?.total !== undefined ? [item.total] : [])
  const total = mostCommon(totals)
  const pages: Record<string, number> = {}
  const used = new Set<number>()
  for (const id of ids) {
    const footer = found[id]
    if (!footer || (footer.total !== undefined && total !== undefined && footer.total !== total) || used.has(footer.page)) continue
    pages[id] = footer.page
    used.add(footer.page)
  }
  const missing = Array.from({ length: total ?? Math.max(0, ...used, ids.length) }, (_, index) => index + 1).filter(page => !used.has(page))
  const unassigned = ids.filter(id => pages[id] === undefined)
  unassigned.forEach((id, index) => {
    const page = missing[index]
    if (page !== undefined) pages[id] = page
  })
  return pages
}

function mostCommon(values: number[]): number | undefined {
  const counts = new Map<number, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0]
}

export function deckSlideOrder<T extends SlideLike>(nodes: T[], pages: Record<string, number> = {}): T[] {
  return [...nodes].sort((a, b) => {
    const left = slideIndexOf(a) ?? pages[idOf(a)]
    const right = slideIndexOf(b) ?? pages[idOf(b)]
    if (left !== undefined || right !== undefined) {
      if (left === undefined) return 1
      if (right === undefined) return -1
      if (left !== right) return left - right
    }
    const row = rowOf(a) - rowOf(b)
    return row || a.x - b.x || a.zIndex - b.zIndex
  })
}

function slideIndexOf(node: SlideLike): number | undefined {
  return Number.isSafeInteger(node.slideIndex) && node.slideIndex! >= 1 ? node.slideIndex : undefined
}

function idOf(node: SlideLike): string {
  return 'id' in node && typeof node.id === 'string' ? node.id : ''
}

function rowOf(node: SlideLike): number {
  return Math.round(node.y / Math.max(node.height, 1))
}

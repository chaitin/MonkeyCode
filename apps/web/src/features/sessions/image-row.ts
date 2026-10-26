/**
 * [INPUT]: 当前横向滚动位置、每张图的起点和滚轮方向。
 * [OUTPUT]: 下一张图的滚动位置；已经在这一端时不翻，把滚动交回对话。
 * [POS]: 生成图片横排的翻页规则，不读 DOM、不渲染。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** 按离当前视口最近的一张翻一页。已经在首张或末张时返回 undefined，调用方不要拦住对话滚动。 */
export function imageRowStep(scrollLeft: number, starts: readonly number[], direction: number): number | undefined {
  if (!starts.length || !Number.isFinite(scrollLeft) || direction === 0 || !Number.isFinite(direction)) return undefined
  let nearest = 0
  let best = Infinity
  starts.forEach((start, index) => {
    if (!Number.isFinite(start)) return
    const distance = Math.abs(start - scrollLeft)
    if (distance < best) { best = distance; nearest = index }
  })
  const next = nearest + (direction > 0 ? 1 : -1)
  if (next < 0 || next >= starts.length) return undefined
  return starts[next]
}

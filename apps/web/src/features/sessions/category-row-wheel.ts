/**
 * [INPUT]: 滚轮的横纵位移、缩放修饰键，以及分类横排当前的滚动范围。
 * [OUTPUT]: 这一格应该增加的横向滚动；上下滚轮按三倍像素翻，避免一格只挪几个像素。放得下、已经到这一端、左右滚或缩放时不返回，调用方不要拦住页面。
 * [POS]: 设计分类横排的滚轮换算，不读 DOM、不渲染。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

const LINE_PX = 48
const PIXEL_GAIN = 3

export type CategoryRowWheel = {
  deltaX: number
  deltaY: number
  deltaMode: number
  ctrlKey?: boolean
  metaKey?: boolean
  scrollLeft: number
  scrollWidth: number
  clientWidth: number
}

/** 上下滚轮换成左右翻，像素滚轮按三倍走。向下滚看到右边，向上滚回到左边。已经到这一端时不翻，把滚动交回页面。 */
export function categoryRowWheelDelta(input: CategoryRowWheel): number | undefined {
  if (input.ctrlKey || input.metaKey) return undefined
  const max = input.scrollWidth - input.clientWidth
  if (!(max > 1) || !Number.isFinite(input.scrollLeft)) return undefined
  const x = wheelPixels(input.deltaX, input.deltaMode, input.clientWidth)
  const y = wheelPixels(input.deltaY, input.deltaMode, input.clientWidth)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined
  // 左右滚轮和触控板横滑交给浏览器，避免和原生横向滚动叠成两倍。
  if (Math.abs(x) > Math.abs(y)) return undefined
  const delta = x + (input.deltaMode === 0 ? y * PIXEL_GAIN : y)
  if (delta === 0) return undefined
  const next = Math.min(max, Math.max(0, input.scrollLeft + delta))
  if (!Number.isFinite(next) || Math.abs(next - input.scrollLeft) <= 1) return undefined
  return next - input.scrollLeft
}

function wheelPixels(delta: number, mode: number, page: number): number {
  if (!Number.isFinite(delta)) return Number.NaN
  if (mode === 1) return delta * LINE_PX
  if (mode === 2) return delta * (Number.isFinite(page) ? page : 0)
  return delta
}

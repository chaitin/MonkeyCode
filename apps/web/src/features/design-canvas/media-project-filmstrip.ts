/**
 * [INPUT]: 只依赖协议里的片段类型（类型导入，运行时无依赖）。
 * [OUTPUT]: 导出 mediaProjectFilmstripPlan 与胶片条格宽常量。
 * [POS]: design-canvas 媒体工程时间轴的排帧规则，决定一个片段铺几格、每格取自素材的哪个时间点。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectMediaClip } from '@monkeyai/protocol'

/** 胶片条每格最窄像素：再窄就只剩一条色块，不如把取样步长拉长。 */
export const MEDIA_PROJECT_FILMSTRIP_MIN_TILE_PX = 24
/** 还没量到片段宽度时按这个宽度排帧：首帧渲染、ResizeObserver 缺失或片段尚未布局时用。 */
export const MEDIA_PROJECT_FILMSTRIP_FALLBACK_WIDTH_PX = 240

/**
 * 取样步长阶梯（毫秒）。默认一秒一帧，片段窄到装不下这么多格时往上跳一档：
 * 步长只在阶梯之间变化，缩放在同一档内来回时取样点不变，已取到的帧可以直接复用。
 */
const FILMSTRIP_STEP_LADDER_MS = [1_000, 2_000, 5_000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000]

export interface MediaProjectFilmstripPlan {
  /** 片段里铺几格，也就是要取几帧。 */
  count: number
  /** 每帧取自素材内的哪个时间点（毫秒）。 */
  timesMs: number[]
}

/**
 * 一个视频片段在时间轴上要铺的胶片条：默认一秒一帧，格数不够时拉长步长，
 * 取样点均匀铺满片段自身的素材区间，因此最后一格不会越出片段、也不会取到别的片段的画面。
 */
export function mediaProjectFilmstripPlan(clip: Pick<MediaProjectMediaClip, 'durationMs' | 'sourceStartMs'>, widthPx: number, minTilePx = MEDIA_PROJECT_FILMSTRIP_MIN_TILE_PX): MediaProjectFilmstripPlan {
  const durationMs = Math.max(1, clip.durationMs)
  const width = widthPx > 0 ? widthPx : MEDIA_PROJECT_FILMSTRIP_FALLBACK_WIDTH_PX
  const maxTiles = Math.max(1, Math.floor(width / Math.max(1, minTilePx)))
  const stepMs = FILMSTRIP_STEP_LADDER_MS.find(candidate => durationMs / maxTiles <= candidate) ?? Math.ceil(durationMs / maxTiles / 60_000) * 60_000
  const count = Math.max(1, Math.ceil(durationMs / stepMs))
  const sourceStartMs = Math.max(0, clip.sourceStartMs ?? 0)
  const intervalMs = durationMs / count
  return { count, timesMs: Array.from({ length: count }, (_, index) => Math.round(sourceStartMs + index * intervalMs)) }
}

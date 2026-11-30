/**
 * [INPUT]: 接收素材像素尺寸、归一化裁剪区、物理手柄与指针位移。
 * [OUTPUT]: 提供比例预设、完整画幅以及约束在素材内的裁剪计算。
 * [POS]: 媒体工程裁剪编辑器的几何规则，坐标原点固定在原图左上角。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CanvasCrop } from '@monkeyai/protocol'

export const FULL_MEDIA_PROJECT_CROP: CanvasCrop = { x: 0, y: 0, width: 1, height: 1 }
export const MEDIA_PROJECT_CROP_MIN = .05
// 原版 Ry 比例目录；区域保存为素材内比例，比例按钮使用真实像素宽高。
export const MEDIA_PROJECT_CROP_RATIOS = [
  { id: 'free', value: null }, { id: '9:16', value: 9 / 16 }, { id: '16:9', value: 16 / 9 },
  { id: '1:1', value: 1 }, { id: '4:3', value: 4 / 3 }, { id: '3:4', value: 3 / 4 },
] as const
export type MediaProjectCropHandle = 'center' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e'
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const bounded = (crop: CanvasCrop): CanvasCrop => {
  const width = clamp(crop.width, MEDIA_PROJECT_CROP_MIN, 1), height = clamp(crop.height, MEDIA_PROJECT_CROP_MIN, 1)
  return { x: clamp(crop.x, 0, 1 - width), y: clamp(crop.y, 0, 1 - height), width, height }
}

export function mediaProjectCropRatio(crop: CanvasCrop, ratio: number, source: { width: number; height: number }): CanvasCrop | undefined {
  const normalizedRatio = ratio * source.height / source.width
  const width = Math.min(crop.width, crop.height * normalizedRatio), height = width / normalizedRatio
  if (width < MEDIA_PROJECT_CROP_MIN - 1e-9 || height < MEDIA_PROJECT_CROP_MIN - 1e-9) return undefined
  return bounded({ x: crop.x + (crop.width - width) / 2, y: crop.y + (crop.height - height) / 2, width, height })
}

/** 原版 zy 的中心移动和八手柄；锁定比例时保持真实像素比例及对边锚点。 */
export function moveMediaProjectCrop(start: CanvasCrop, handle: MediaProjectCropHandle, dx: number, dy: number, ratio?: number): CanvasCrop {
  return bounded(resizeCrop(start, handle, dx, dy, ratio))
}

function resizeCrop(start: CanvasCrop, handle: MediaProjectCropHandle, dx: number, dy: number, ratio?: number): CanvasCrop {
  if (handle === 'center') return { ...start, x: clamp(start.x + dx, 0, 1 - start.width), y: clamp(start.y + dy, 0, 1 - start.height) }
  const west = handle.includes('w'), north = handle.includes('n'), east = handle.includes('e'), south = handle.includes('s')
  const right = start.x + start.width, bottom = start.y + start.height
  if (!ratio) {
    const x = west ? clamp(start.x + dx, 0, right - MEDIA_PROJECT_CROP_MIN) : start.x
    const y = north ? clamp(start.y + dy, 0, bottom - MEDIA_PROJECT_CROP_MIN) : start.y
    return { x, y, width: east ? clamp(start.width + dx, MEDIA_PROJECT_CROP_MIN, 1 - x) : right - x, height: south ? clamp(start.height + dy, MEDIA_PROJECT_CROP_MIN, 1 - y) : bottom - y }
  }
  const centerX = start.x + start.width / 2, centerY = start.y + start.height / 2
  if (!north && !south) {
    const maxWidth = Math.min(west ? right : 1 - start.x, 2 * Math.min(centerY, 1 - centerY) * ratio)
    const width = clamp(start.width + (west ? -dx : dx), Math.max(MEDIA_PROJECT_CROP_MIN, MEDIA_PROJECT_CROP_MIN * ratio), maxWidth)
    const height = width / ratio
    return { x: west ? right - width : start.x, y: centerY - height / 2, width, height }
  }
  if (!west && !east) {
    const maxHeight = Math.min(north ? bottom : 1 - start.y, 2 * Math.min(centerX, 1 - centerX) / ratio)
    const height = clamp(start.height + (north ? -dy : dy), Math.max(MEDIA_PROJECT_CROP_MIN, MEDIA_PROJECT_CROP_MIN / ratio), maxHeight)
    const width = height * ratio
    return { x: centerX - width / 2, y: north ? bottom - height : start.y, width, height }
  }
  const maxWidth = Math.min(west ? right : 1 - start.x, (north ? bottom : 1 - start.y) * ratio)
  const width = clamp(start.width + ((west ? -dx : dx) + (north ? -dy : dy) * ratio) / 2, Math.max(MEDIA_PROJECT_CROP_MIN, MEDIA_PROJECT_CROP_MIN * ratio), maxWidth)
  const height = width / ratio
  return { x: west ? right - width : start.x, y: north ? bottom - height : start.y, width, height }
}

/**
 * [INPUT]: 读取原图宽高比、归一化选区、物理手柄方向和指针位移。
 * [OUTPUT]: 提供比例预设、选区适配与拖动计算。
 * [POS]: 裁剪工具的几何计算；界面负责翻译比例名称并处理旋转和翻转。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CanvasCrop } from '@monkeyai/protocol'

export const cropRatios = {
  '适应（原始）': 0,
  '自定义': 0,
  '16:9': 16 / 9,
  '4:3': 4 / 3,
  '2.35:1': 2.35,
  '2:1': 2,
  '1.85:1': 1.85,
  '9:16': 9 / 16,
  '3:4': 3 / 4,
  '5.8寸': 9 / 19.5,
  '1:1': 1,
  '1:2': 1 / 2,
}
export type CropRatio = keyof typeof cropRatios
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function fitCrop(crop: CanvasCrop, width: number, height: number, ratio: number): CanvasCrop {
  let w = clamp(width, 0.01, 1), h = clamp(height, 0.01, 1)
  if (ratio) {
    h = w / ratio
    if (h > 1) { h = 1; w = ratio }
  }
  return { x: clamp(crop.x + (crop.width - w) / 2, 0, 1 - w), y: clamp(crop.y + (crop.height - h) / 2, 0, 1 - h), width: w, height: h }
}

export function dragCrop(crop: CanvasCrop, handle: string, dx: number, dy: number, ratio: number): CanvasCrop {
  if (handle === 'move') return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.width), y: clamp(crop.y + dy, 0, 1 - crop.height) }
  const west = handle.includes('w'), north = handle.includes('n')
  let w = clamp(crop.width + (west ? -dx : handle.includes('e') ? dx : 0), 0.01, west ? crop.x + crop.width : 1 - crop.x)
  let h = clamp(crop.height + (north ? -dy : handle.includes('s') ? dy : 0), 0.01, north ? crop.y + crop.height : 1 - crop.y)
  if (ratio) {
    if (handle === 'n' || handle === 's') w = h * ratio
    else h = w / ratio
    const factor = Math.min(1, (west ? crop.x + crop.width : 1 - crop.x) / w, (north ? crop.y + crop.height : 1 - crop.y) / h)
    w *= factor; h *= factor
  }
  return { x: west ? crop.x + crop.width - w : crop.x, y: north ? crop.y + crop.height - h : crop.y, width: w, height: h }
}

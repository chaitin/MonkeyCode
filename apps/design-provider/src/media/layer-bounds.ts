/**
 * [INPUT]: 依赖本地图片加载入口、媒体字节与现有业务参数。
 * [OUTPUT]: 提供图层透明边界读取；保留原像素算法与参数。
 * [POS]: 设计图片操作；操作内获取 sharp，模块求值不加载原生绑定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageProcessing } from './image-processing.ts'
import type { CanvasCrop } from '@monkeyai/protocol'

/** Alpha bounds, normalized to the original canvas so trimming preserves alignment. */
export async function layerBounds(source: string | Buffer): Promise<CanvasCrop> {
  const { data, info } = await (await imageProcessing.require())(source, { limitInputPixels: 20_000_000 }).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true })
  let left = info.width, top = info.height, right = -1, bottom = -1
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (!data[y * info.width + x]) continue
    left = Math.min(left, x); top = Math.min(top, y)
    right = Math.max(right, x); bottom = Math.max(bottom, y)
  }
  if (right < left) throw new Error('media_layer_empty')
  return { x: left / info.width, y: top / info.height, width: (right - left + 1) / info.width, height: (bottom - top + 1) / info.height }
}

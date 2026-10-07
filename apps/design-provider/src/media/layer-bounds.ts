import sharp from 'sharp'
import type { CanvasCrop } from '@monkeyai/protocol'

/** Alpha bounds, normalized to the original canvas so trimming preserves alignment. */
export async function layerBounds(source: string | Buffer): Promise<CanvasCrop> {
  const { data, info } = await sharp(source, { limitInputPixels: 20_000_000 }).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true })
  let left = info.width, top = info.height, right = -1, bottom = -1
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (!data[y * info.width + x]) continue
    left = Math.min(left, x); top = Math.min(top, y)
    right = Math.max(right, x); bottom = Math.max(bottom, y)
  }
  if (right < left) throw new Error('media_layer_empty')
  return { x: left / info.width, y: top / info.height, width: (right - left + 1) / info.width, height: (bottom - top + 1) / info.height }
}

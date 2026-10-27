/**
 * [INPUT]: 两种截图通道解码的四通道像素。
 * [OUTPUT]: 共享空白判断与实际透明度判断，避免备用通道改变质量门槛。
 * [POS]: 无原生依赖的截图像素检查；RGBA / BGRA 均可。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function visuallyBlank(width: number, height: number, bitmap: Uint8Array): boolean {
  const pixels = Math.min(width * height, Math.floor(bitmap.length / 4))
  if (!pixels) return true
  const step = Math.max(1, Math.floor(pixels / 131_072))
  const first = [bitmap[0]!, bitmap[1]!, bitmap[2]!]
  let changed = 0, sampled = 0, visible = 0
  for (let pixel = 0; pixel < pixels; pixel += step) {
    const offset = pixel * 4
    sampled++
    if (bitmap[offset + 3]! > 8) visible++
    if (Math.abs(bitmap[offset]! - first[0]!) > 12 || Math.abs(bitmap[offset + 1]! - first[1]!) > 12 || Math.abs(bitmap[offset + 2]! - first[2]!) > 12) changed++
    if (changed >= 32 && visible) return false
  }
  if (!visible) return true
  return changed < Math.min(32, Math.max(1, Math.ceil(sampled * 0.001)))
}

export function isTransparent(bitmap: Uint8Array): boolean {
  for (let offset = 3; offset < bitmap.length; offset += 4) if (bitmap[offset]! < 255) return true
  return false
}

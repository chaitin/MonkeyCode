/**
 * [INPUT]: 文件头或 WebP 块字节。
 * [OUTPUT]: GIF、动态 WebP、MP4、WebM 的本地判定；不解码、不访问网络。
 * [POS]: 自定义背景的格式嗅探；静态图仍走重新编码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let text = ''
  for (let index = 0; index < length; index++) text += String.fromCharCode(bytes[offset + index] ?? 0)
  return text
}

export function isGif(bytes: Uint8Array): boolean {
  const head = ascii(bytes, 0, 6)
  return head === 'GIF87a' || head === 'GIF89a'
}

export function isWebm(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
}

/** 返回 ftyp 主品牌；QuickTime 的 `qt  ` 不能当 MP4 壁纸。 */
export function mp4Brand(bytes: Uint8Array): string | null {
  const limit = Math.min(bytes.length - 8, 64)
  for (let index = 0; index <= limit; index++) {
    if (ascii(bytes, index, 4) !== 'ftyp') continue
    return ascii(bytes, index + 4, 4)
  }
  return null
}

export function isMp4(bytes: Uint8Array): boolean {
  const brand = mp4Brand(bytes)
  return brand !== null && brand !== 'qt  '
}

/** ANIM 块出现在帧数据之前；扫完整文件，避免只看文件头把动图当成静图重新编码。 */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return false
  let offset = 12
  while (offset + 8 <= bytes.length) {
    const tag = ascii(bytes, offset, 4)
    const size = bytes[offset + 4]! | (bytes[offset + 5]! << 8) | (bytes[offset + 6]! << 16) | (bytes[offset + 7]! << 24)
    if (tag === 'ANIM') return true
    if (size > bytes.length - offset - 8) return false
    offset += 8 + size + (size % 2)
  }
  return false
}

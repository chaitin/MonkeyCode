/**
 * [INPUT]: 接收媒体文件开头的字节。
 * [OUTPUT]: 提供 VideoContainerMime 和 detectVideoContainer，识别 MP4 或 WebM 容器签名。
 * [POS]: 桌面分离和导出选择输出容器的依据。编解码能力由后续媒体读取器检查。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export type VideoContainerMime = 'video/mp4' | 'video/webm'

export function detectVideoContainer(header: Uint8Array): VideoContainerMime | undefined {
  if (header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) return 'video/webm'
  if (header[4] === 0x66 && header[5] === 0x74 && header[6] === 0x79 && header[7] === 0x70) return 'video/mp4'
  return undefined
}

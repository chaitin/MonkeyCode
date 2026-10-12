export type VideoContainerMime = 'video/mp4' | 'video/webm'

export function detectVideoContainer(header: Uint8Array): VideoContainerMime | undefined {
  if (header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) return 'video/webm'
  if (header[4] === 0x66 && header[5] === 0x74 && header[6] === 0x79 && header[7] === 0x70) return 'video/mp4'
  return undefined
}

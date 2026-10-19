/**
 * [INPUT]: 网关下载的视频字节；新版后端可能不提供像素尺寸。
 * [OUTPUT]: 从 MP4 tkhd 读取的真实尺寸，不按生成比例猜测。
 * [POS]: 视频网关输出的受限元数据兜底；不解码媒体、不执行外部程序。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function readVideoDimensions(data: Buffer, mimeType: string): { width: number; height: number } | undefined {
  if (mimeType !== 'video/mp4' || data.length < 32) return undefined
  let boxes = 0, fileType = false
  let dimensions: { width: number; height: number } | undefined
  const scan = (start: number, end: number, depth: number): boolean => {
    while (start < end) {
      if (++boxes > 10_000 || end - start < 8) return false
      let size = data.readUInt32BE(start), header = 8
      const type = data.toString('ascii', start + 4, start + 8)
      if (size === 1) {
        if (end - start < 16) return false
        const extended = data.readBigUInt64BE(start + 8)
        if (extended > BigInt(end - start)) return false
        size = Number(extended); header = 16
      } else if (size === 0) size = end - start
      if (size < header || size > end - start) return false
      const payload = start + header
      if (type === 'ftyp' && depth === 0 && start === 0) fileType = true
      if ((type === 'moov' || type === 'trak') && depth < 2 && !scan(payload, start + size, depth + 1)) return false
      if (type === 'tkhd' && depth === 2 && size > header) {
        const version = data[payload]
        const offset = version === 0 ? 76 : version === 1 ? 88 : undefined
        if (offset !== undefined && size - header >= offset + 8) {
          const width = data.readUInt32BE(payload + offset) >>> 16, height = data.readUInt32BE(payload + offset + 4) >>> 16
          if (width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 35_000_000) dimensions = { width, height }
        }
      }
      start += size
    }
    return true
  }
  return scan(0, data.length, 0) && fileType ? dimensions : undefined
}

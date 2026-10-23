/**
 * [INPUT]: 用户选择的本地 PNG、JPEG 或 WebP 文件。
 * [OUTPUT]: 解码并缩放、重新编码后的有界位图副本，不访问网络、不保留照片元数据。
 * [POS]: 自定义主题背景的文件入口；与聊天附件上传无关。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BACKGROUND_IMAGE_MAX_LENGTH } from '@monkeyai/host-bridge'

export async function prepareBackgroundImage(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('unsupported')
  if (file.size > 20 * 1024 * 1024) throw new Error('tooLarge')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('invalidImage'))
      image.src = url
    })
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('invalidImage')
    if (image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error('tooLarge')
    const scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('invalidImage')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.86, 0.72, 0.55, 0.35]) {
      const result = canvas.toDataURL('image/webp', quality)
      if (result.length <= BACKGROUND_IMAGE_MAX_LENGTH) return result
    }
    throw new Error('tooLarge')
  } finally {
    URL.revokeObjectURL(url)
  }
}

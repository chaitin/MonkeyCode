/**
 * [INPUT]: 用户选择的本地 PNG、JPEG 或 WebP 文件及浏览器解码、Canvas 能力。
 * [OUTPUT]: 提供头像文件类型和 prepareExpertAvatar，输出最长边 256px 的 WebP data URL。
 * [POS]: 个人专家头像的本机准备边界；只生成草稿，随专家表单统一保存，移除原图元数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const EXPERT_AVATAR_ACCEPT = 'image/png,image/jpeg,image/webp'
const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_PIXELS = 25_000_000
const MAX_EDGE = 256
const MAX_DATA_LENGTH = 'data:image/webp;base64,'.length + 4 * Math.ceil(256 * 1024 / 3)

export async function prepareExpertAvatar(file: File): Promise<string> {
  if (!EXPERT_AVATAR_ACCEPT.split(',').includes(file.type)) throw new Error('unsupported')
  if (!file.size) throw new Error('invalidImage')
  if (file.size > MAX_FILE_BYTES) throw new Error('tooLarge')
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(file) } catch { throw new Error('invalidImage') }
  try {
    if (!bitmap.width || !bitmap.height) throw new Error('invalidImage')
    if (bitmap.width * bitmap.height > MAX_PIXELS) throw new Error('tooLarge')
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('invalidImage')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const result = canvas.toDataURL('image/webp', 0.9)
    if (!result.startsWith('data:image/webp;base64,')) throw new Error('invalidImage')
    if (result.length > MAX_DATA_LENGTH) throw new Error('tooLarge')
    return result
  } finally {
    bitmap.close()
  }
}

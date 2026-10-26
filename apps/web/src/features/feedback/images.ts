/**
 * [INPUT]: 依赖反馈协议的图片类型与容量限制，以及浏览器 FileReader。
 * [OUTPUT]: 提供截图校验、图片筛选、data URL 读取与幂等键生成。
 * [POS]: 反馈图片进入草稿前的校验边界；弹窗与草稿仓库共用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { FEEDBACK_IMAGE_BYTES_MAX, FEEDBACK_IMAGE_TYPES, FEEDBACK_IMAGES_MAX, FEEDBACK_IMAGES_TOTAL_BYTES_MAX, type FeedbackImageType } from '@monkeyai/protocol'

// 截图在进入表单时就按服务端的规则拦下：类型、单张大小、张数和合计大小。

export const FEEDBACK_ACCEPT = FEEDBACK_IMAGE_TYPES.join(',')

export interface ImageLike {
  name: string
  type: string
  size: number
}

/** 表单里的一张截图：缩略图和上传都用同一份 dataUrl，不另开 object URL */
export interface ImageDraft extends ImageLike {
  dataUrl: string
}

/** 幂等键：服务端按"键 + 内容"去重，同一份内容的重试沿用，内容一变就换新 */
export function attemptKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export type ImageIssue = 'too_many' | 'unsupported_type' | 'too_large' | 'total_too_large'

export const isFeedbackImageType = (type: string): type is FeedbackImageType => (FEEDBACK_IMAGE_TYPES as readonly string[]).includes(type)

/** 按顺序逐张收下新图片，遇到第一张不合规的停下并说明原因；已收下的保留。 */
export function acceptImages<T extends ImageLike>(current: readonly ImageLike[], incoming: readonly T[]): { accepted: T[]; issue: ImageIssue | null } {
  const accepted: T[] = []
  let count = current.length
  let total = current.reduce((sum, image) => sum + image.size, 0)
  for (const image of incoming) {
    if (count >= FEEDBACK_IMAGES_MAX) return { accepted, issue: 'too_many' }
    if (!isFeedbackImageType(image.type)) return { accepted, issue: 'unsupported_type' }
    if (image.size <= 0 || image.size > FEEDBACK_IMAGE_BYTES_MAX) return { accepted, issue: 'too_large' }
    if (total + image.size > FEEDBACK_IMAGES_TOTAL_BYTES_MAX) return { accepted, issue: 'total_too_large' }
    accepted.push(image)
    count++
    total += image.size
  }
  return { accepted, issue: null }
}

/** 剪贴板或拖入的文件里只挑图片；截图没有路径但有类型 */
export function imageFiles(list: ArrayLike<File> | null | undefined): File[] {
  return Array.from(list ?? []).filter(file => file.type.startsWith('image/'))
}

/** FileReader 按 Blob 的 type 生成 data:image/…;base64, 前缀，正好是运行时认的格式 */
export function readImageDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('feedback_image_unreadable')))
    reader.onerror = () => reject(reader.error ?? new Error('feedback_image_unreadable'))
    reader.readAsDataURL(file)
  })
}

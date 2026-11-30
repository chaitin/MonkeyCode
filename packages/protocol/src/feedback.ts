/**
 * [INPUT]: 依赖 billing 的 OpenEnum 保留服务端返回的其他附件 MIME 类型。
 * [OUTPUT]: 提供反馈请求、回执、图片校验、正文码点上限及附件数量和字节上限。
 * [POS]: 客户端与运行时共用的反馈提交契约。草稿、截图和提示文案由界面持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { OpenEnum } from './billing'

// 用户反馈：取值与上限和服务端 POST /api/v1/feedback 一致。客户端先按同样的规则拦下，
// 服务端的 400 只兜底；图片以 dataUrl 跨进程传给运行时，由运行时解成字节再上传。

export const FEEDBACK_CATEGORIES = ['bug', 'feature', 'experience', 'other'] as const
export const FEEDBACK_PLATFORMS = ['desktop', 'mobile', 'web', 'other'] as const
export const FEEDBACK_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const
export type FeedbackCategory = typeof FEEDBACK_CATEGORIES[number]
export type FeedbackPlatform = typeof FEEDBACK_PLATFORMS[number]
export type FeedbackImageType = typeof FEEDBACK_IMAGE_TYPES[number]

/** 正文按码点计数 */
export const FEEDBACK_CONTENT_MAX = 5000
export const FEEDBACK_IMAGES_MAX = 3
export const FEEDBACK_IMAGE_BYTES_MAX = 5 * 1024 * 1024
export const FEEDBACK_IMAGES_TOTAL_BYTES_MAX = 15 * 1024 * 1024
export const FEEDBACK_RATING_MIN = 1
export const FEEDBACK_RATING_MAX = 5
export const FEEDBACK_IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{1,128}$/

export interface FeedbackSubmitRequest {
  category: FeedbackCategory
  content?: string
  /** 1–5 */
  rating?: number
  /** `data:image/(png|jpeg|webp);base64,…`，最多 3 张 */
  images?: string[]
  /** 同一次提交的每次重试沿用同一个键，服务端据此只建一条 */
  idempotencyKey?: string
}

export interface FeedbackAttachment {
  id: string
  mime_type: OpenEnum<FeedbackImageType>
  byte_size: number
  width: number
  height: number
  downloadable: boolean
}

export interface FeedbackSubmission {
  id: string
  created_at: string
  attachments: FeedbackAttachment[]
  /** 幂等键命中已有反馈时为 false */
  created: boolean
}

/**
 * unsupported：服务端没有这个接口；invalid：服务端拒绝了内容或图片；
 * conflict：同一幂等键的上一次提交还在处理或内容不同。
 */
export type FeedbackIssue = 'unsupported' | 'unauthorized' | 'invalid' | 'conflict' | 'unavailable' | 'invalid_response'
export type FeedbackResult = { data: FeedbackSubmission; error: null } | { data: null; error: FeedbackIssue }

const DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/

/** 拆开图片 dataUrl；类型不在白名单或 base64 不完整时返回 null。字节数由 base64 长度算出，不解码。 */
export function parseFeedbackImage(dataUrl: string): { mimeType: FeedbackImageType; base64: string; byteSize: number } | null {
  const match = DATA_URL.exec(dataUrl)
  if (!match) return null
  const base64 = match[2]!
  if (base64.length % 4 !== 0) return null
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const byteSize = (base64.length / 4) * 3 - padding
  return byteSize > 0 ? { mimeType: match[1] as FeedbackImageType, base64, byteSize } : null
}

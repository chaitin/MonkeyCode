/**
 * [INPUT]: 已核验目标、真实来源轮次和执行设备文件引用。
 * [OUTPUT]: 定义显式交付记录、实时通知与独立展示回执。
 * [POS]: 不将写文件、工具返回或正文链接自动转成交付。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeviceFileRef } from './devices'
export interface SessionDeliverable {
  id: string
  target: string
  title: string
  kind: 'file' | 'url'
  index: number
  preview?: 'html' | 'web' | 'ppt' | 'pdf' | 'word' | 'excel'
  loopback?: boolean
  verifiedAt: number
  fileRef?: DeviceFileRef
}
export interface DeliveryPresentation {
  /** dispatched 只确认面板已接到选择，不代表页面或文档已渲染成功。 */
  status: 'not_requested' | 'pending' | 'skipped' | 'dispatched' | 'failed'
  reason?: string
}
export interface SessionDelivery {
  id: string
  turnId: string
  messageId: string
  toolCallId: string
  inputId?: string
  at: number
  items: SessionDeliverable[]
  failed: { index: number; reason: string }[]
  explanation?: string
  first: boolean
  presentation: DeliveryPresentation
  revision: number
}
export interface SessionDeliveryNotification {
  sessionId: string
  delivery: SessionDelivery
  eventSeq: number
  /** 仅首次在线通知的原始发起连接为 true；历史与回执更新不设置。 */
  present: boolean
}

/**
 * [INPUT]: 仅在线的首次交付通知与当前页面登记的展示回调。
 * [OUTPUT]: 每轮最多领取一次展示；卸载、断线和账号切换使在途准备失效。
 * [POS]: 不保存待打开请求，挂载和历史回放不会补开。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeliveryPresentation, SessionDeliveryNotification } from '@monkeyai/protocol'
export type DeliveryPresentationResult = { status: Extract<DeliveryPresentation['status'], 'skipped' | 'dispatched' | 'failed'>; reason?: string }
type Handler = (notification: SessionDeliveryNotification, current: () => boolean) => Promise<DeliveryPresentationResult>
export class DeliveryPresentations {
  private handlers = new Map<string, Handler>()
  private attempted = new Set<string>()
  private generation = 0
  register(id: string, handler: Handler): () => void {
    this.handlers.set(id, handler)
    return () => { if (this.handlers.get(id) === handler) this.handlers.delete(id) }
  }
  clear(): void { this.generation++; this.attempted.clear() }
  async present(notification: SessionDeliveryNotification): Promise<DeliveryPresentationResult | undefined> {
    const { delivery, sessionId, present } = notification
    if (!present || !delivery.first || delivery.presentation.status !== 'pending') return
    const key = JSON.stringify([sessionId, delivery.turnId])
    if (this.attempted.has(key)) return
    this.attempted.add(key)
    if (this.attempted.size > 256) this.attempted.delete(this.attempted.values().next().value!)
    const handler = this.handlers.get(sessionId), generation = this.generation
    if (!handler) return { status: 'skipped', reason: '发起页面当前没有等待展示' }
    const current = () => generation === this.generation && this.handlers.get(sessionId) === handler
    try { return await handler(notification, current) }
    catch { return { status: 'failed', reason: '预览准备失败，成果卡片仍然保留' } }
  }
}
export const deliveryPresentations = new DeliveryPresentations()

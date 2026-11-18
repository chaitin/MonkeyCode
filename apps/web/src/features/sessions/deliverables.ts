/**
 * [INPUT]: 显式交付事实、消息真实轮次与独立修订。
 * [OUTPUT]: 合并交付通知与历史，按轮次去重并定位唯一成果区；本机原生浏览器可用时 HTML 文件即使没有显式预览声明也默认预览。
 * [POS]: 不读取普通文件改动、正文链接或任意工具返回。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionDeliverable, SessionDelivery, StoredMessage } from '@monkeyai/protocol'

export function mergeDeliveries(current: SessionDelivery[] = [], incoming: SessionDelivery[] = []): SessionDelivery[] {
  const records = new Map(current.map(delivery => [delivery.id, delivery]))
  for (const delivery of incoming) {
    const previous = records.get(delivery.id)
    if (!previous || delivery.revision > previous.revision) records.set(delivery.id, delivery)
  }
  return [...records.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function messageDeliveries(messages: StoredMessage[], deliveries: SessionDelivery[] = [], messageId: string): SessionDelivery[] {
  const message = messages.find(item => item.id === messageId)
  if (!message?.turnId || message.role !== 'assistant') return []
  const hosts = messages.filter(item => item.turnId === message.turnId && item.role === 'assistant' &&
    !item.parts.every(part => part.type === 'compaction' || part.type === 'error' || part.type === 'history_notice'))
  if (hosts.at(-1)?.id !== messageId) return []
  return deliveries.filter(delivery => delivery.turnId === message.turnId)
}

export function deliveredItems(deliveries: SessionDelivery[]): SessionDeliverable[] {
  const items = new Map<string, SessionDeliverable>()
  for (const delivery of deliveries) for (const item of delivery.items) items.set(item.id, item)
  return [...items.values()]
}

export const deliverableMode = (item: SessionDeliverable, htmlBrowser = false): 'preview' | 'content' =>
  item.preview || htmlBrowser && /\.html?$/i.test(item.target) || /\.(?:md|markdown|png|jpe?g|gif|webp|bmp|svg|avif|heic|mp4|m4v|webm|mov|ogv)$/i.test(item.target) ? 'preview' : 'content'

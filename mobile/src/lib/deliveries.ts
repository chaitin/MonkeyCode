/**
 * [INPUT]: 交付事实（runtime 的 PresentFiles 记录）与助手消息的真实轮次。
 * [OUTPUT]: 按 id/修订合并、按轮次定位唯一宿主消息、按 id 去重成果项。
 * [POS]: 移动端交付回执的纯函数层；不读文件改动或正文链接。
 * [PROTOCOL]: 与桌面端 apps/web/src/features/sessions/deliverables.ts 同一口径。
 */
import type { SessionDeliverable, SessionDelivery } from '@monkeyai/protocol';
import type { ChatMessage } from '../types';

/** 同一 id 取更大 revision；按时间与 id 稳定排序。 */
export function mergeDeliveries(
  current: readonly SessionDelivery[] = [],
  incoming: readonly SessionDelivery[] = [],
): SessionDelivery[] {
  const records = new Map(current.map(delivery => [delivery.id, delivery]));
  for (const delivery of incoming) {
    const previous = records.get(delivery.id);
    if (!previous || delivery.revision > previous.revision)
      records.set(delivery.id, delivery);
  }
  return [...records.values()].sort(
    (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * 一轮的交付只挂在该轮最后一条「有内容」的助手消息上。
 *
 * 只有压缩/错误/历史提示的记录不算宿主；否则回执会贴到一条看不见的消息后面。
 */
export function deliveryCardsByMessage(
  messages: readonly ChatMessage[],
  deliveries: readonly SessionDelivery[] = [],
): Map<string, SessionDeliverable[]> {
  const cards = new Map<string, SessionDeliverable[]>();
  if (!deliveries.length) return cards;
  const origins = new Map(deliveries.map(d => [d.messageId, d.turnId]));
  const hosts = new Map<string, ChatMessage>();
  for (const m of messages) {
    const turn = m.turnId || origins.get(m.id);
    if (turn && m.role === 'assistant' && m.parts.some(p => p.type !== 'compaction' && p.type !== 'error')) hosts.set(turn, m);
  }
  const groups = new Map<string, SessionDelivery[]>();
  for (const d of deliveries) {
    const host = hosts.get(d.turnId);
    if (!host?.endedAt) continue;
    const group = groups.get(host.id) ?? [];
    group.push(d);
    groups.set(host.id, group);
  }
  for (const [id, group] of groups) cards.set(id, deliveredItems(group));
  return cards;
}

/** 多条交付里的成果按 id 去重，保留最后一条。 */
export function deliveredItems(
  deliveries: readonly SessionDelivery[],
): SessionDeliverable[] {
  const items = new Map<string, SessionDeliverable>();
  for (const delivery of deliveries)
    for (const item of delivery.items) items.set(item.id, item);
  return [...items.values()];
}

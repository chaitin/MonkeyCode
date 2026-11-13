/**
 * [INPUT]: 依赖协议里的队列快照与排队消息类型。
 * [OUTPUT]: 提供 sendableQueuedMessages，按队列顺序排除暂停、正在提交、待确认、补充指令和编辑中的条目。
 * [POS]: 待发送队列的纯选择规则；“空输入回车发送下一条”共用，不发起请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { QueuedMessage, SessionQueueSnapshot } from '@monkeyai/protocol'

/** 当前可以安全交给 sendNow 的条目；暂停、在途、补充指令和编辑中的条目都不参与自动插队。 */
export function sendableQueuedMessages(queue: SessionQueueSnapshot | undefined): QueuedMessage[] {
  if (!queue || queue.paused) return []
  return queue.messages.filter((message) =>
    message.id !== queue.submittingId
    && message.id !== queue.dispatchingId
    && !message.steer
    && !queue.editingIds?.includes(message.id),
  )
}

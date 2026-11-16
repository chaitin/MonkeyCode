/**
 * [INPUT]: 引擎发送并由会话投影保留的历史兼容提醒原文。
 * [OUTPUT]: 普通灰色信息行，不当成错误，不解释成完整迁移成功，不要求重发。
 * [POS]: 实时回复与独立历史记录共用；提醒只作可选择的纯文本渲染。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MessagePart } from '@monkeyai/protocol'

export function HistoryNotice({ part }: { part: Extract<MessagePart, { type: 'history_notice' }> }) {
  return <div className="message-history-notice min-w-0 whitespace-pre-wrap break-words py-0.5 text-sm text-muted-foreground select-text" role="note">{part.text}</div>
}

/**
 * [INPUT]: 已加载的真实轮次、工具调用和媒体类型判断。
 * [OUTPUT]: 按轮次汇总、去重并锚定到最后一条可渲染助手消息的媒体组。
 * [POS]: 图片和视频共用的整轮汇总，不混合媒体类型或无轮次的旧消息。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { StoredMessage } from '@monkeyai/protocol'
import type { ToolCallView } from '@/entities/tool-call/types'

export function turnMediaGroups(messages: readonly StoredMessage[], toolCalls: Record<string, ToolCallView>, matches: (call: ToolCallView | undefined) => boolean) {
  const groups = new Map<string, { key: string; messageId: string; calls: ToolCallView[]; seen: Set<string> }>()
  for (const message of messages) {
    if (message.role !== 'assistant' || message.parts.length > 0 && message.parts.every(part => part.type === 'compaction' || part.type === 'error' || part.type === 'history_notice')) continue
    const key = message.turnId ? 'turn:' + message.turnId : 'message:' + message.id
    let group = groups.get(key)
    if (!group) {
      group = { key, messageId: message.id, calls: [], seen: new Set() }
      groups.set(key, group)
    }
    group.messageId = message.id
    for (const part of message.parts) {
      if (part.type !== 'tool_call' || group.seen.has(part.toolCallId)) continue
      const call = toolCalls[part.toolCallId]
      if (!call || !matches(call)) continue
      group.seen.add(part.toolCallId)
      group.calls.push(call)
    }
  }
  return [...groups.values()].filter(group => group.calls.length > 0).map(({ key, messageId, calls }) => ({ key, messageId, calls }))
}

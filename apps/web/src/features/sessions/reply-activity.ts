/**
 * [INPUT]: 依赖一条助手回复的内容片段、它引用的工具调用状态与工具动作描述。
 * [OUTPUT]: 导出 replyActivity，推导这条回复当前在做什么、有没有工具在跑、已经输出了多少字。
 * [POS]: 回复末尾活动行的数据来源；纯函数，组件只管计时和展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MessagePart } from '@monkeyai/protocol'
import { describeTool } from '@/entities/tool-call/presentation'
import type { ViewToolCall } from './types'

export type ReplyPhase = { kind: 'working' | 'thinking' | 'replying' } | { kind: 'tool'; action: string }

export interface ReplyActivity {
  phase: ReplyPhase
  /** 有工具还在跑：这时没有新内容是正常的，不能说成在等模型 */
  busy: boolean
  /** 这一轮已经输出的正文和思考字数；工具参数不在视图里，不计 */
  chars: number
}

const unfinished = (call?: ViewToolCall) => call?.status === 'in_progress' || call?.status === 'pending'

/**
 * 阶段按最后一段内容判断：最后是思考就在思考，是正文就在回复；有工具在跑时说最后一个在跑的工具。
 * 工具都跑完、模型还没给出下一段（或一段内容都还没有）时是"正在处理"。
 */
export function replyActivity(parts: MessagePart[], toolCalls: Record<string, ViewToolCall>): ReplyActivity {
  let chars = 0
  let running: ViewToolCall | undefined
  for (const part of parts) {
    if (part.type === 'text' || part.type === 'thought') chars += part.text.length
    if (part.type === 'tool_call' && unfinished(toolCalls[part.toolCallId])) running = toolCalls[part.toolCallId]
  }
  const last = parts.at(-1)
  const phase: ReplyPhase = running ? { kind: 'tool', action: describeTool(running).action }
    : last?.type === 'thought' ? { kind: 'thinking' }
    : last?.type === 'text' ? { kind: 'replying' }
    : { kind: 'working' }
  return { phase, busy: Boolean(running), chars }
}

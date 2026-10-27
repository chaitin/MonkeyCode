/**
 * [INPUT]: 依赖会话状态、历史位置、提交队列，以及助手内容片段与工具动作描述。
 * [OUTPUT]: 导出 hasReplyActivity 与 replyActivity，推导活动行阶段、工具忙闲、实际操作及已输出字数。
 * [POS]: 回复末尾活动行的数据来源；会话页与转录共用可见条件，避免输入框重复显示运行摘要。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MessagePart } from '@monkeyai/protocol'
import { describeTool, toolProgress } from '@/entities/tool-call/presentation'
import { groupAssistantParts, groupExecutionSteps } from './message-blocks'
import type { SessionView, ViewToolCall } from './types'
import { submittingMessage } from './transcript'

export function hasReplyActivity(view: Pick<SessionView, 'status' | 'newerCursor' | 'queue'>): boolean {
  return view.status === 'running' && view.newerCursor === null && !submittingMessage(view.queue)
}

export type ReplyPhase = { kind: 'working' | 'thinking' | 'replying' } | { kind: 'tool'; action: string }

export interface ReplyActivity {
  phase: ReplyPhase
  /** 有工具还在跑：这时没有新内容是正常的，不能说成在等模型 */
  busy: boolean
  /** 当前或最近实际执行的操作；工具结束后保留用途，但不宣称仍在执行。 */
  operation?: ReturnType<typeof toolProgress> & { status: ViewToolCall['status'] }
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
  const block = groupAssistantParts(parts, toolCalls).at(-1)
  let operation: ReplyActivity['operation']
  if (block?.type === 'process') {
    const calls = groupExecutionSteps(block.steps, toolCalls)
      .flatMap(group => group.children.length ? group.children : [group])
      .flatMap(({ part }) => part.type === 'tool_call' && toolCalls[part.toolCallId] ? [toolCalls[part.toolCallId]] : [])
    const current = calls.filter(unfinished).at(-1) ?? calls.at(-1)
    if (current) operation = { ...toolProgress(calls, block.summary, true), status: current.status }
  }
  return { phase, busy: Boolean(running), chars, ...(operation ? { operation } : {}) }
}

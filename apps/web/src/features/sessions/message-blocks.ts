/**
 * [INPUT]: 消息分片与工具名称、批次摘要。
 * [OUTPUT]: 合并相邻过程步骤并按调用 ID 去重，实际工具保留事件顺序，隐藏已有内层动作的成功程序但保留程序失败。
 * [POS]: AssistantMessage 的分组投影；跳过计划工具，压缩与错误记录独立成块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CompactionPart, ErrorPart, MessagePart } from '@monkeyai/protocol'

type ProcessPart = Extract<MessagePart, { type: 'thought' | 'tool_call' }>
export interface ProcessStep {
  index: number
  part: ProcessPart
}
/** 只隐藏已有实际动作的成功包装程序，不移动内层调用或思考的位置，也不从程序输出补造步骤。 */
export function visibleExecutionSteps(steps: ProcessStep[], toolCalls: Record<string, { name?: string; parentToolCallId?: string; status?: string }>): ProcessStep[] {
  const parents = new Set(steps.flatMap(({ part }) => {
    const call = part.type === 'tool_call' ? toolCalls[part.toolCallId] : undefined
    return call?.parentToolCallId ? [call.parentToolCallId] : []
  }))
  return steps.filter(({ part }) => {
    if (part.type !== 'tool_call') return true
    const call = toolCalls[part.toolCallId]
    return call?.name !== 'ExecuteCode' || !parents.has(part.toolCallId) || call.status === 'failed'
  })
}

export interface ProcessBlock {
  type: 'process'
  index: number
  steps: ProcessStep[]
  /**
   * 段标题上显示的小结。引擎按工具批次生成，一轮里可能有好几批；
   * 这里只取最新拿到的那句当标题，随执行推进自己刷新，不按批次把执行过程切碎。
   */
  summary?: string
}
export type AssistantBlock =
  | { type: 'text'; index: number; text: string }
  | ProcessBlock
  | { type: 'compaction'; index: number; part: CompactionPart }
  | { type: 'error'; index: number; part: ErrorPart }

// 计划工具由右栏呈现，不在聊天正文重复显示。
const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'])

/** 只合并相邻的过程步骤，正文仍留在原来的时间位置。源下标让流式追加时的展开状态保持稳定。 */
export function groupAssistantParts(parts: MessagePart[], toolCalls: Record<string, { name?: string; summary?: string }>): AssistantBlock[] {
  const blocks: AssistantBlock[] = []
  const seen = new Set<string>()
  parts.forEach((part, index) => {
    if (part.type === 'file' || part.type === 'canvas_node') return
    // 压缩记录自成一段分隔，不并入执行过程
    if (part.type === 'compaction') {
      blocks.push({ type: 'compaction', index, part })
      return
    }
    // 错误同样自成一段：并进执行过程会被当成一个没有工具的步骤，渲染时直接抛错
    if (part.type === 'error') {
      blocks.push({ type: 'error', index, part })
      return
    }
    if (part.type === 'text') {
      if (part.text.trim()) blocks.push({ type: 'text', index, text: part.text })
      return
    }
    if (part.type === 'thought' && !part.text.trim()) return
    const tool = part.type === 'tool_call' ? toolCalls[part.toolCallId] : undefined
    if (part.type === 'tool_call') {
      if (!tool || PLAN_TOOLS.has(tool.name ?? '') || seen.has(part.toolCallId)) return
      seen.add(part.toolCallId)
    }
    const previous = blocks.at(-1)
    if (previous?.type === 'process') previous.steps.push({ index, part })
    else blocks.push({ type: 'process', index, steps: [{ index, part }] })
    // 标题取段内最后拿到的那句小结：执行推进时它自己往前刷，收起后停在最后做完的事上
    const current = blocks.at(-1)!
    if (current.type === 'process' && tool?.summary) current.summary = tool.summary
  })
  return blocks
}

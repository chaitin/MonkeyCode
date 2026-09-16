import type { CompactionPart, MessagePart } from '@monkeyai/protocol'

type ProcessPart = Extract<MessagePart, { type: 'thought' | 'tool_call' }>
export interface ProcessStep {
  index: number
  part: ProcessPart
}
export interface ProcessBlock {
  type: 'process'
  index: number
  steps: ProcessStep[]
}
export type AssistantBlock = { type: 'text'; index: number; text: string } | ProcessBlock | { type: 'compaction'; index: number; part: CompactionPart }

// 计划工具由右栏呈现，不在聊天正文重复显示。
const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'])

/** 只合并相邻的过程步骤，正文仍留在原来的时间位置。源下标让流式追加时的展开状态保持稳定。 */
export function groupAssistantParts(parts: MessagePart[], toolCalls: Record<string, { name?: string }>): AssistantBlock[] {
  const blocks: AssistantBlock[] = []
  parts.forEach((part, index) => {
    if (part.type === 'file') return
    // 压缩记录自成一段分隔，不并入执行过程
    if (part.type === 'compaction') {
      blocks.push({ type: 'compaction', index, part })
      return
    }
    if (part.type === 'text') {
      if (part.text.trim()) blocks.push({ type: 'text', index, text: part.text })
      return
    }
    if (part.type === 'thought' && !part.text.trim()) return
    if (part.type === 'tool_call') {
      const tool = toolCalls[part.toolCallId]
      if (!tool || PLAN_TOOLS.has(tool.name ?? '')) return
    }
    const previous = blocks.at(-1)
    if (previous?.type === 'process') previous.steps.push({ index, part })
    else blocks.push({ type: 'process', index, steps: [{ index, part }] })
  })
  return blocks
}

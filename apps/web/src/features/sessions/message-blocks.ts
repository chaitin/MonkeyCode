import type { MessagePart } from '@monkeyai/protocol'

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
export type AssistantBlock = { type: 'text'; index: number; text: string } | ProcessBlock

// 计划工具由右栏呈现，不在聊天正文重复显示。
const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'])

/** 只合并相邻的过程步骤，正文仍留在原来的时间位置。源下标让流式追加时的展开状态保持稳定。 */
export function groupAssistantParts(parts: MessagePart[], toolCalls: Record<string, { name?: string }>): AssistantBlock[] {
  const blocks: AssistantBlock[] = []
  parts.forEach((part, index) => {
    if (part.type === 'file') return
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

/** 工具参数的一行摘要；完整参数和输出保留在展开详情中。 */
export function summarizeInput(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const value = input as Record<string, unknown>
  for (const key of ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description']) {
    if (typeof value[key] === 'string') return value[key] as string
  }
  return ''
}

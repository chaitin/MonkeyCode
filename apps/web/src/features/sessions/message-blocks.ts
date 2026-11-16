/**
 * [INPUT]: 消息分片与工具名称、批次摘要。
 * [OUTPUT]: 导出执行过程、附件块、groupAssistantParts 与 completedReplyStart，统一分组和最终答复分界。
 * [POS]: AssistantMessage 与消息复制共用的正文投影；隐藏计划内容的重复读取，保留任务更新的真实操作，压缩、错误与历史兼容提醒独立成块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CompactionPart, ErrorPart, MessagePart } from '@monkeyai/protocol'

type ProcessPart = Extract<MessagePart, { type: 'thought' | 'tool_call' }>
export interface ProcessStep {
  index: number
  part: ProcessPart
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
  | { type: 'file'; index: number; part: Extract<MessagePart, { type: 'file' }> }
  | ProcessBlock
  | { type: 'compaction'; index: number; part: CompactionPart }
  | { type: 'error'; index: number; part: ErrorPart }
  | { type: 'history_notice'; index: number; part: Extract<MessagePart, { type: 'history_notice' }> }

// 计划内容由右栏呈现；任务更新仍作为执行操作保留，供代码模式识别真实子调用。
const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskList', 'TaskGet'])

/** 返回最终答复所在的块下标；尚未完成或停止在执行过程中时返回 0，保留全部正文。 */
export function completedReplyStart(blocks: readonly AssistantBlock[], completed: boolean): number {
  if (!completed) return 0
  const finalIndex = blocks.map(block => block.type).lastIndexOf('text')
  if (finalIndex <= 0 || blocks.slice(finalIndex + 1).some(block => block.type === 'process')) return 0
  return blocks.slice(0, finalIndex).some(block => block.type === 'text' || block.type === 'process') ? finalIndex : 0
}

/** 只合并相邻的过程步骤，正文仍留在原来的时间位置。源下标让流式追加时的展开状态保持稳定。 */
export function groupAssistantParts(parts: MessagePart[], toolCalls: Record<string, { name?: string; summary?: string }>): AssistantBlock[] {
  const blocks: AssistantBlock[] = []
  parts.forEach((part, index) => {
    if (part.type === 'canvas_node') return
    if (part.type === 'file') {
      blocks.push({ type: 'file', index, part })
      return
    }
    if (part.type === 'compaction') {
      blocks.push({ type: 'compaction', index, part })
      return
    }
    // 错误同样自成一段：并进执行过程会被当成一个没有工具的步骤，渲染时直接抛错
    if (part.type === 'error') {
      blocks.push({ type: 'error', index, part })
      return
    }
    if (part.type === 'history_notice') {
      blocks.push({ type: 'history_notice', index, part })
      return
    }
    if (part.type === 'text') {
      if (part.text.trim()) blocks.push({ type: 'text', index, text: part.text })
      return
    }
    if (part.type === 'thought' && !part.text.trim()) return
    const tool = part.type === 'tool_call' ? toolCalls[part.toolCallId] : undefined
    if (part.type === 'tool_call' && (!tool || PLAN_TOOLS.has(tool.name ?? ''))) return
    const previous = blocks.at(-1)
    if (previous?.type === 'process') previous.steps.push({ index, part })
    else blocks.push({ type: 'process', index, steps: [{ index, part }] })
    // 标题取段内最后拿到的那句小结：执行推进时它自己往前刷，收起后停在最后做完的事上
    const current = blocks.at(-1)!
    if (current.type === 'process' && tool?.summary) current.summary = tool.summary
  })
  return blocks
}

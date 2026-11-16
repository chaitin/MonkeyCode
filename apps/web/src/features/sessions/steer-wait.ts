import type { QueuedMessage } from '@monkeyai/protocol'
import { continuedAgentId, describeTool } from '@/entities/tool-call/presentation'
import type { SessionView } from './types'

// 引擎只在两次模型调用之间读取插入的消息：模型输出、工具执行、审批和提问都会让它继续等。
// 原因只由会话视图已有的状态推导，不增加协议字段；任务引用沿用执行步骤的名称展示。

export type SteerWait =
  | { kind: 'approval' | 'question' | 'compact' | 'model' }
  | { kind: 'tool'; action: string; summary: string }
  | { kind: 'agent'; summary: string }

/** 已被引擎接收、尚未进入对话的插入消息；真实消息先到时不再重复显示 */
export function pendingSteers(view: Pick<SessionView, 'queue' | 'messages'>): QueuedMessage[] {
  const steers = view.queue?.messages.filter(message => message.steer?.state === 'pending' && message.id !== view.queue?.submittingId) ?? []
  if (!steers.length) return steers
  const landed = new Set(view.messages.slice(-20).flatMap(message => message.queueMessageId ? [message.queueMessageId] : []))
  return steers.filter(message => !landed.has(message.id))
}

export function steerWaitReason(view: Pick<SessionView, 'ask' | 'question' | 'compacting' | 'messages' | 'toolCalls' | 'cwd' | 'tasks'>, labels?: ReadonlyMap<string, string>): SteerWait {
  if (view.ask) return { kind: 'approval' }
  if (view.question) return { kind: 'question' }
  if (view.compacting) return { kind: 'compact' }
  let last: SessionView['messages'][number] | undefined
  for (let i = view.messages.length - 1; i >= 0 && !last; i--) if (view.messages[i].role === 'assistant') last = view.messages[i]
  for (const part of last?.parts ?? []) {
    if (part.type !== 'tool_call') continue
    const call = view.toolCalls[part.toolCallId]
    if (!call || call.status !== 'pending' && call.status !== 'in_progress') continue
    const { action, summary } = describeTool(call, view.cwd, labels, view.tasks)
    if (call.name === 'Agent' || continuedAgentId(call)) return { kind: 'agent', summary }
    return { kind: 'tool', action, summary }
  }
  return { kind: 'model' }
}

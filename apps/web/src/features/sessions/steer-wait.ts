/**
 * [INPUT]: 会话执行状态、全会话任务名称和真实工具记录。
 * [OUTPUT]: 插入消息的等待原因；按真实父子关系选择活动叶子调用，与执行步骤共用名称关联，无名称时不展示 ID。
 * [POS]: 等待提示的纯展示转换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { QueuedMessage } from '@monkeyai/protocol'
import { continuedAgentId, describeTool } from '@/entities/tool-call/presentation'
import type { SessionView } from './types'
import { sessionTaskSubjects } from './task-subjects'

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

export function steerWaitReason(view: Pick<SessionView, 'ask' | 'question' | 'compacting' | 'messages' | 'toolCalls' | 'cwd' | 'tasks' | 'taskSubjects'>, labels?: ReadonlyMap<string, string>): SteerWait {
  if (view.ask) return { kind: 'approval' }
  if (view.question) return { kind: 'question' }
  if (view.compacting) return { kind: 'compact' }
  let last: SessionView['messages'][number] | undefined
  for (let i = view.messages.length - 1; i >= 0 && !last; i--) if (view.messages[i].role === 'assistant') last = view.messages[i]
  const activeCalls = (last?.parts ?? []).flatMap(part => {
    const call = part.type === 'tool_call' ? view.toolCalls[part.toolCallId] : undefined
    return call && (call.status === 'pending' || call.status === 'in_progress') ? [call] : []
  })
  // 父脚本会随子调用一起保持运行；等待提示应描述没有活动子调用的工具。
  const parents = new Set(activeCalls.map(call => call.parentToolCallId))
  const call = activeCalls.find(call => !parents.has(call.id)) ?? activeCalls[0]
  if (call) {
    const { action, summary } = describeTool(call, view.cwd, labels, view.tasks, sessionTaskSubjects(view))
    if (call.name === 'Agent' || continuedAgentId(call)) return { kind: 'agent', summary }
    return { kind: 'tool', action, summary }
  }
  return { kind: 'model' }
}

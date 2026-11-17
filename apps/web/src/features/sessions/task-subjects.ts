/**
 * [INPUT]: 会话级任务名称与已加载的真实工具记录。
 * [OUTPUT]: 执行步骤和等待提示共用的名称映射，完整会话快照优先于旧历史记录。
 * [POS]: 缓存纯展示投影，不依赖 React，不修改工具记录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { taskUpdateSubjects } from '@/entities/tool-call/task-subjects'
import type { SessionView } from './types'

type TaskSubjectView = Pick<SessionView, 'toolCalls' | 'messages' | 'taskSubjects'>
const EMPTY: ReadonlyMap<string, string> = new Map()
const cache = new WeakMap<SessionView['toolCalls'], { messages: SessionView['messages']; persisted: SessionView['taskSubjects']; subjects: ReadonlyMap<string, string> }>()

export function sessionTaskSubjects(view?: TaskSubjectView): ReadonlyMap<string, string> {
  if (!view) return EMPTY
  const cached = cache.get(view.toolCalls)
  if (cached?.messages === view.messages && cached.persisted === view.taskSubjects) return cached.subjects
  const calls = view.messages.flatMap(message => message.parts.flatMap(part => part.type === 'tool_call' && view.toolCalls[part.toolCallId] ? [view.toolCalls[part.toolCallId]] : []))
  const subjects = new Map(taskUpdateSubjects(calls))
  for (const [id, subject] of Object.entries(view.taskSubjects ?? {})) if (subject.trim()) subjects.set(id, subject.trim())
  cache.set(view.toolCalls, { messages: view.messages, persisted: view.taskSubjects, subjects })
  return subjects
}

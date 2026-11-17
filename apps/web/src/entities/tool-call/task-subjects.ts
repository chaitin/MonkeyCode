/**
 * [INPUT]: 当前会话按对话顺序排列的真实工具调用记录。
 * [OUTPUT]: 从成功的任务创建、读取、清单及重命名记录提取 ID 与名称映射。
 * [POS]: 清单任务名称的纯展示投影，不解析脚本或修改原始记录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ToolCallView } from './types'

/** 按对话顺序读取真实任务记录；不从脚本、描述或展示小结猜任务名称。 */
export function taskUpdateSubjects(calls: Iterable<ToolCallView>): ReadonlyMap<string, string> {
  const subjects = new Map<string, string>()
  for (const call of calls) {
    if (call.status !== 'completed') continue
    if (call.name === 'TaskCreate' || call.name === 'TaskGet') {
      try {
        const task = (JSON.parse(call.output ?? '') as { task?: { id?: unknown; subject?: unknown } } | null)?.task
        if (typeof task?.id === 'string' && task.id && typeof task.subject === 'string' && task.subject.trim()) subjects.set(task.id, task.subject.trim())
      } catch { /* 未收到完整结果时保留通用动作名称。 */ }
    } else if (call.name === 'TaskList') {
      if (call.outputTruncated) continue
      // manual 没有结果预览；进程输出与代理描述不能充当清单任务名称。
      for (const line of (call.output ?? '').split(/\r?\n/)) {
        const match = /^- (\S+) \[manual\]: (?:pending|in_progress|completed) — (.+)$/.exec(line)
        const subject = match?.[2].replace(/ \[(?:blocked by|deps): [^\r\n]*\]$/, '').trim()
        if (match && subject) subjects.set(match[1], subject)
      }
    } else if (call.name === 'TaskUpdate') {
      const input = call.input as { task_id?: unknown; subject?: unknown } | null
      if (typeof input?.task_id === 'string' && input.task_id && typeof input.subject === 'string' && input.subject.trim() && call.output?.startsWith(`Updated task ${input.task_id}:`)) subjects.set(input.task_id, input.subject.trim())
    }
  }
  return subjects
}

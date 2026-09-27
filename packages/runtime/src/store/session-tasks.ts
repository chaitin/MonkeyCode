import type { SessionInfo, SessionTask, StoredToolCall } from '@monkeyai/protocol'

// 会话任务的投影：后台命令和子代理的身份与状态，从父会话自己的工具调用、结果和任务通知里得出。
// 子代理的过程在它的子会话里；这里只记它是谁、跑没跑完、子会话是哪个。纯函数，实时路径和恢复重放共用。

const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
/** 引擎会把这些工具的前台命令转入后台；别的工具输出里碰巧有同样的 JSON 不算任务 */
const SHELL_TOOLS = new Set(['Bash', 'Cmd', 'PowerShell'])

function parseOutput(output: string | undefined): Record<string, unknown> {
  if (!output) return {}
  try {
    return record(JSON.parse(output))
  } catch {
    return {}
  }
}

export function findTask(info: SessionInfo, predicate: (task: SessionTask) => boolean): SessionTask | undefined {
  return info.tasks?.find(predicate)
}

function upsert(info: SessionInfo, task: SessionTask): SessionTask {
  const tasks = (info.tasks ??= [])
  const index = tasks.findIndex((item) => item.type === task.type && item.id === task.id)
  if (index >= 0) {
    tasks[index] = { ...tasks[index], ...task }
    return tasks[index]
  }
  tasks.push(task)
  return task
}

/** Agent 工具一被调用就登记为子代理任务；前台和后台都算，状态由结果或任务通知收尾 */
export function launchAgentTask(info: SessionInfo, tool: StoredToolCall, at: number): SessionTask | undefined {
  if (tool.name !== 'Agent') return undefined
  const input = record(tool.input)
  const existing = findTask(info, (task) => task.type === 'agent' && task.id === tool.id)
  if (existing) return existing
  const agentType = text(input.subagent_type) || undefined
  return upsert(info, {
    id: tool.id,
    type: 'agent',
    status: 'running',
    subject: text(input.description) || text(input.name) || agentType || tool.title,
    ...(agentType ? { agentType } : {}),
    background: input.run_in_background === true,
    toolCallId: tool.id,
    startedAt: at,
  })
}

/**
 * 工具结果或 agent_result 到达：后台命令由 `{status:"running",task_id}` 登记，
 * 显式 run_in_background 和前台跑满 10 秒被引擎转入后台（结果带 task_type:"process"）都算；
 * 子代理记下引擎给的 agent id，后台启动保持运行中，其余按结果收尾
 */
export function settleTask(info: SessionInfo, tool: StoredToolCall, at: number): SessionTask | undefined {
  const output = parseOutput(tool.output)
  const input = record(tool.input)
  if (tool.name === 'SendMessage') {
    const agentId = text(output.agentId)
    if (tool.isError || output.status !== 'async_launched' || !agentId) return undefined
    const existing = findTask(info, task => task.type === 'agent' && task.agentId === agentId)
    // 同一结果重投不能把已经完成的这一轮重新标成运行中。
    if (existing?.lastToolCallId === tool.id) return existing
    return upsert(info, {
      ...existing,
      id: existing?.id ?? tool.id,
      type: 'agent',
      status: 'running',
      subject: text(input.summary) || existing?.subject || text(input.message) || tool.title,
      agentId,
      background: true,
      toolCallId: existing?.toolCallId ?? tool.id,
      lastToolCallId: tool.id,
      startedAt: at,
      finishedAt: undefined,
      ready: undefined,
      exitCode: undefined,
    })
  }
  if (tool.name === 'Agent') {
    const task = launchAgentTask(info, tool, tool.startedAt)
    if (!task) return undefined
    const agentId = text(output.agentId) || text(output.task_id) || text(output.agent_id)
    if (agentId) task.agentId = agentId
    if (output.status === 'running') return task
    if (task.status !== 'running') return task
    task.status = tool.isError || output.status === 'error' ? 'error' : 'completed'
    task.finishedAt = at
    return task
  }
  const promoted = SHELL_TOOLS.has(tool.name) && output.task_type === 'process'
  if ((input.run_in_background !== true && !promoted) || output.status !== 'running' || !text(output.task_id)) return undefined
  const command = text(input.command) || undefined
  return upsert(info, {
    id: text(output.task_id),
    type: 'process',
    status: 'running',
    subject: text(input.description) || command || tool.title,
    ...(command ? { command } : {}),
    background: true,
    toolCallId: tool.id,
    startedAt: at,
  })
}

/** 任务通知按 task_id 找任务：进程按自己的 id，子代理按引擎的 agent id */
export function taskOfNotification(info: SessionInfo, data: Record<string, unknown>): SessionTask | undefined {
  const taskId = text(data.task_id)
  const agentId = text(data.agent_id) || taskId
  if (!taskId && !agentId) return undefined
  return data.task_type === 'process'
    ? findTask(info, (task) => task.type === 'process' && task.id === taskId)
    : findTask(info, (task) => task.type === 'agent' && task.agentId !== undefined && (task.agentId === taskId || task.agentId === agentId))
}

/** 任务通知：就绪匹配只标记 ready，终态写状态、退出码和结束时间 */
export function applyTaskNotification(info: SessionInfo, data: Record<string, unknown>, at: number): SessionTask | undefined {
  const task = taskOfNotification(info, data)
  if (!task) return undefined
  const status = text(data.status)
  if (status === 'matched') {
    task.ready = true
    return task
  }
  if (status !== 'completed' && status !== 'error' && status !== 'stopped') return task
  if (task.status === 'running') {
    task.status = status
    task.finishedAt = at
  }
  if (typeof data.exit_code === 'number') task.exitCode = data.exit_code
  return task
}

/** 轮次结束：前台子代理随轮次一起结束，还在运行中的就是没等到结果，标为已停止 */
export function stopForegroundTasks(info: SessionInfo, at: number): boolean {
  let changed = false
  for (const task of info.tasks ?? []) {
    if (task.type !== 'agent' || task.background || task.status !== 'running') continue
    task.status = 'stopped'
    task.finishedAt = at
    changed = true
  }
  return changed
}

/** 引擎退出或运行时重启：引擎里的进程和子代理都没了，运行中的一律标为已停止 */
export function stopAllTasks(info: SessionInfo, at: number): boolean {
  let changed = false
  for (const task of info.tasks ?? []) {
    if (task.status !== 'running') continue
    task.status = 'stopped'
    task.finishedAt = at
    changed = true
  }
  return changed
}

export const hasRunningTasks = (info: SessionInfo): boolean => Boolean(info.tasks?.some((task) => task.status === 'running'))

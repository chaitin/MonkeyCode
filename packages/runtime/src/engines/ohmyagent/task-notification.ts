/**
 * task_notification 的展示文案。引擎把后台子代理、后台进程和 SendMessage 续跑统一成任务回报：
 * 必有 task_id / task_type / status，Agent 任务另带 agent_id；进程就绪时 status 为 matched，终态可带 exit_code。
 */
export function taskNotificationSubject(data: Record<string, unknown>): string {
  return String(data.description ?? data.name ?? data.agent_type ?? data.task_id ?? data.agent_id ?? '')
}

export function taskNotificationText(data: Record<string, unknown>): string {
  const process = data.task_type === 'process'
  const kind = process ? '后台命令' : '后台子代理'
  const subject = taskNotificationSubject(data)
  const exit = typeof data.exit_code === 'number' ? `，退出码 ${data.exit_code}` : ''
  const status = String(data.status ?? '')
  const outcome =
    status === 'completed' ? '已完成' + exit
    : status === 'error' ? '出错' + exit
    : status === 'stopped' ? '已停止'
    : status === 'matched' ? '已就绪' + (typeof data.pattern === 'string' && data.pattern ? `（匹配 ${data.pattern}）` : '')
    : status
  return `${kind}「${subject}」${outcome}`
}

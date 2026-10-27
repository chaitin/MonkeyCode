/**
 * [INPUT]: 依赖 ToolCallView 与工具的原始输入、输出。
 * [OUTPUT]: 提供用途进度、真实工具身份、单行参数摘要、路径展示和结构化输出解析；代码模式只拆分 output/error，并提取程序级错误，不恢复内层调用，也不从旧标题回显源码。
 * [POS]: 工具展示的纯转换层，不翻译或修改引擎原始数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ToolCallView } from './types'

// 翻译只发生在展示层；工具名、参数与输出始终保留引擎原值。
const ACTIONS: Record<string, string> = {
  Bash: 'command',
  PowerShell: 'command',
  Cmd: 'command',
  Read: 'read',
  Write: 'write',
  Edit: 'edit',
  NotebookEdit: 'editNotebook',
  apply_patch: 'patch',
  Glob: 'glob',
  Grep: 'grep',
  LSP: 'code',
  Agent: 'agent',
  TaskOutput: 'taskOutput',
  TaskStop: 'taskStop',
  WebFetch: 'webFetch',
  WebSearch: 'webSearch',
  browser_research: 'webSearch',
  'mcp__monkeyai_browser__browser_research': 'webSearch',
  browser_builtin_open: 'webFetch',
  'mcp__monkeyai_browser__browser_builtin_open': 'webFetch',
  Skill: 'skill',
  SkillLoad: 'skillLoad',
  SkillSearch: 'skillSearch',
  ToolSearch: 'toolSearch',
  CapabilitySearch: 'capabilitySearch',
  ToolLoad: 'toolLoad',
  McpListResources: 'listResources',
  McpReadResource: 'readResource',
  EnterPlanMode: 'enterPlan',
  ExitPlanMode: 'exitPlan',
  AskUserQuestion: 'ask',
  SendMessage: 'sendMessage',
  SendUserMessage: 'sendUserMessage',
  Workflow: 'workflow',
  EnterWorktree: 'enterWorktree',
  ExitWorktree: 'exitWorktree',
  MemoryRead: 'memoryRead',
  MemoryWrite: 'memoryWrite',
  MemorySearch: 'memorySearch',
  MemoryDelete: 'memoryDelete',
  CronCreate: 'schedule',
  ScheduleWakeup: 'schedule',
  CronList: 'scheduleList',
  CronDelete: 'scheduleDelete',
  ReportFindings: 'report',
  StructuredOutput: 'structured',
  ExecuteCode: 'executeCode',
}

export function inputRecord(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
}

export function inputText(input: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) if (typeof input[key] === 'string' && input[key]) return input[key] as string
  return ''
}

/** MCP 工具的展示名：引擎里是 mcp__<服务名>__<工具>，服务名由运行时派生，界面换成「连接名 · 工具」；认不出的原样返回 */
export function mcpToolLabel(name: string, labels?: ReadonlyMap<string, string>): string {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  const label = match && labels?.get(match[1])
  return match && label ? label + ' · ' + match[2] : name
}

/** 只拆解引擎约定的 MCP 包装；工具自身的 cs-… 等命名空间保留原样。 */
export function toolIdentity(name: string, labels?: ReadonlyMap<string, string>) {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  return { name: match ? match[2] : name, source: match ? labels?.get(match[1]) ?? match[1] : '' }
}

/** 按原参数顺序取一项；字段名和值不翻译，完整数据留在详情中。 */
export function toolInputPreview(input: unknown): { key: string; value: string } | undefined {
  const entry = Object.entries(inputRecord(input))[0]
  if (!entry) return undefined
  const [key, value] = entry
  const text = typeof value === 'string' && value ? value : JSON.stringify(value) ?? String(value)
  return { key, value: text.length > 160 ? text.slice(0, 160) + '…' : text }
}

export function capabilityName(id: string, labels?: ReadonlyMap<string, string>): string {
  const parts = id.split(':')
  let names: string[]
  if (parts[0] === 'tool' && parts[1] === 'builtin' && parts.length === 3) names = parts.slice(2)
  else if (parts[0] === 'tool' && parts[1] === 'mcp' && parts.length === 4) {
    try {
      const server = decodeURIComponent(parts[2])
      return (labels?.get(server) ?? server) + ' / ' + decodeURIComponent(parts[3])
    } catch { return id }
  } else if (parts[0] === 'skill' && parts[1] === 'root' && parts.length === 4) names = parts.slice(3)
  else if (parts[0] === 'skill' && parts[1] === 'catalog' && parts.length === 3) names = parts.slice(2)
  else return id
  try { return names.map(decodeURIComponent).join(' / ') } catch { return id }
}

export function capabilityTargets(input: Record<string, unknown>, labels?: ReadonlyMap<string, string>): string[] {
  if (Array.isArray(input.ids)) return input.ids.filter((id): id is string => typeof id === 'string').map(id => capabilityName(id, labels))
  const name = inputText(input, 'id', 'skill')
  return name ? [capabilityName(name, labels)] : []
}

export interface CodeModeResult {
  output: string
  error?: string
}

/** 只读取程序输出与错误；内层调用只能来自实时事件，不能从结果账本恢复。 */
export function codeModeResult(output: string): CodeModeResult | null {
  try {
    const value = JSON.parse(output) as Partial<CodeModeResult> | null
    if (!value || typeof value !== 'object' || typeof value.output !== 'string') return null
    return {
      output: value.output,
      ...(typeof value.error === 'string' && value.error ? { error: value.error } : {}),
    }
  } catch { return null }
}

/** 程序错误独立于内层工具状态；成功执行工具后，JavaScript 仍可能失败。 */
export function codeModeError(call: Pick<ToolCallView, 'name' | 'status' | 'output'>): string | undefined {
  if (call.name !== 'ExecuteCode') return undefined
  const result = call.output !== undefined ? codeModeResult(call.output) : null
  return result?.error ?? (call.status === 'failed' ? result?.output || call.output || '' : undefined)
}

export interface CapabilityResult { id: string; name: string; description?: string; status?: string; type?: 'tool' | 'skill'; generation?: string; load_with?: 'ToolLoad' | 'SkillLoad' }

/** Keep legacy and partially streamed output readable through the raw fallback. */
export function capabilityResults(output: string): CapabilityResult[] | null {
  try {
    const value = JSON.parse(output)
    if (!Array.isArray(value?.results) || !value.results.every((item: CapabilityResult | null) => item && typeof item.id === 'string' && typeof item.name === 'string' && (item.description === undefined || typeof item.description === 'string') && (item.status === undefined || typeof item.status === 'string') && (item.type === undefined || item.type === 'tool' || item.type === 'skill'))) return null
    return value.results
  } catch { return null }
}

export function loadedCapabilities(output: string, labels?: ReadonlyMap<string, string>): { loaded: string[]; alreadyLoaded: string[] } | null {
  const match = output.match(/^(?:Loaded for the next model call: (.+?)\.)?(?: ?Already loaded: (.+)\.)?$/)
  if (!match || !match[1] && !match[2]) return null
  // 引擎列的可能是能力 id，也可能是 mcp__<服务名>__<工具> 形式的工具名
  const names = (value?: string) => value ? value.split(', ').map(id => id.startsWith('mcp__') ? mcpToolLabel(id, labels) : capabilityName(id, labels)) : []
  return { loaded: names(match[1]), alreadyLoaded: names(match[2]) }
}

/** 工作区内显示相对路径；工作区外只显示文件名，避免把宿主机路径带进用户界面。 */
export function displayPath(path: string, cwd = ''): string {
  if (!path) return path
  const normalized = path.replaceAll('\\', '/')
  const root = cwd.replaceAll('\\', '/').replace(/\/+$/, '')
  if (!root && cwd !== '/') return normalized.startsWith('/') || /^[a-z]:\//i.test(normalized) ? normalized.split('/').filter(Boolean).at(-1) ?? normalized : path
  const windows = /^[a-z]:\//i.test(normalized) && /^[a-z]:/i.test(root)
  const target = windows ? normalized.toLowerCase() : normalized
  const base = windows ? root.toLowerCase() : root
  if (target === base || (!base && target === '/')) return '.'
  if (target.startsWith(base + '/')) return normalized.slice(root.length + 1)
  return normalized.split('/').filter(Boolean).at(-1) ?? normalized
}

/** 只有工作区路径可以安全地作为复制值；外部路径不能通过 title 或复制按钮绕过脱敏。 */
export function isWorkspacePath(path: string, cwd = ''): boolean {
  if (!path || !cwd) return !path.startsWith('/') && !/^[a-z]:[\\/]/i.test(path)
  const normalized = path.replaceAll('\\', '/')
  const root = cwd.replaceAll('\\', '/').replace(/\/+$/, '')
  const windows = /^[a-z]:\//i.test(normalized) && /^[a-z]:/i.test(root)
  const target = windows ? normalized.toLowerCase() : normalized
  const base = windows ? root.toLowerCase() : root
  return target === base || target.startsWith(base + '/')
}

export function describeTool(call: Pick<ToolCallView, 'name' | 'kind' | 'title' | 'input'>, cwd = '', labels?: ReadonlyMap<string, string>) {
  const input = inputRecord(call.input)
  const name = call.name ?? ''
  const base = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : 'other'
  // 后台运行的命令和子代理在这里只是启动，结果另行经任务通知送达，标签要能和前台调用区分
  const action = input.run_in_background === true && (base === 'command' || base === 'agent') ? base + 'Background' : base
  let summary = ''
  let code = false
  let path = false
  switch (base) {
    case 'command':
      summary = inputText(input, 'command', 'description')
      code = Boolean(inputText(input, 'command'))
      break
    case 'read':
    case 'write':
    case 'edit':
    case 'editNotebook':
    case 'code':
      summary = inputText(input, 'file_path', 'notebook_path', 'path')
      path = code = true
      break
    case 'glob':
    case 'grep':
      summary = inputText(input, 'pattern', 'path')
      path = !inputText(input, 'pattern')
      code = true
      break
    case 'agent':
      summary = inputText(input, 'description', 'name', 'subagent_type', 'prompt')
      break
    case 'toolLoad':
    case 'skillLoad':
      summary = capabilityTargets(input, labels).join(', ')
      break
    case 'webSearch':
      summary = inputText(input, 'query') || (Array.isArray(input.queries) ? input.queries.filter((item): item is string => typeof item === 'string' && item.length > 0).join('；') : '')
      break
    // 程序本身放在详情里按代码展示，标题行不再截断整段 JavaScript。
    case 'executeCode':
      summary = ''
      break
    default:
      summary = inputText(input, 'description', 'summary', 'query', 'url', 'skill', 'name', 'operation', 'task_id', 'to', 'path', 'command')
  }
  if (base !== 'executeCode' && !summary && call.title && call.title !== name) {
    summary = name && call.title.startsWith(name + ' ') ? call.title.slice(name.length + 1) : call.title
  }
  if (action === 'other' && name) {
    summary = toolIdentity(name, labels).name
    code = true
  }
  return { action, summary: path ? displayPath(summary, cwd) : summary, fullSummary: path ? displayPath(summary, cwd) : summary, code, isPath: path }
}

/** 标题只说明用途；没有明确说明时回退动作与文件目标，绝不拿命令或参数冒充进度。 */
export function toolProgress(calls: ToolCallView[], summary: string | undefined, running: boolean, cwd = '') {
  const active = running ? calls.filter(call => call.status === 'in_progress' || call.status === 'pending').at(-1) : undefined
  const current = active ?? calls.at(-1)
  const description = inputText(inputRecord(current?.input), 'description').trim()
  const text = (active ? description || active.summary : summary || description)?.replace(/\s+/g, ' ').trim()
  const { action, summary: target, isPath } = describeTool(current ?? { title: '' }, cwd)
  return { text: text || undefined, action, target: isPath ? target : '' }
}

export interface FileLine {
  number: number
  text: string
}

/** Read 的原生格式是“行号 + tab + 内容”；只有整段格式一致时才拆分。 */
export function readFileLines(output: string): FileLine[] | null {
  const lines = output.replace(/\n$/, '').split('\n')
  const result: FileLine[] = []
  for (const line of lines) {
    const match = /^(\d+)\t(.*)$/.exec(line)
    if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) < 1) return null
    const number = Number(match[1])
    if (result.length && number !== result.at(-1)!.number + 1) return null
    result.push({ number, text: match[2] })
  }
  return result
}

export interface FileMatch {
  path: string
  bytes: number
}

/** Glob 原生结果保留大小；无法完整识别时使用原始文本，不猜测文件名。 */
export function globFiles(output: string): FileMatch[] | null {
  const result: FileMatch[] = []
  for (const line of output.replace(/\n$/, '').split('\n')) {
    const match = /^(.*) \((\d+) bytes\)$/.exec(line)
    if (!match || !match[1] || !Number.isSafeInteger(Number(match[2]))) return null
    result.push({ path: match[1], bytes: Number(match[2]) })
  }
  return result
}

export interface SearchMatch {
  path: string
  line: number
  text: string
}

export function searchMatches(output: string): SearchMatch[] | null {
  const result: SearchMatch[] = []
  for (const line of output.replace(/\n$/, '').split('\n')) {
    const match = /^(.+?):(\d+):(.*)$/.exec(line)
    if (!match || !Number.isSafeInteger(Number(match[2])) || Number(match[2]) < 1) return null
    result.push({ path: match[1], line: Number(match[2]), text: match[3] })
  }
  return result
}

export function editReplacements(input: Record<string, unknown>): { before: string; after: string; all: boolean }[] {
  const items = Array.isArray(input.edits) ? input.edits : [input]
  return items.flatMap((item) => {
    const edit = inputRecord(item)
    return typeof edit.old_string === 'string' && typeof edit.new_string === 'string' ? [{ before: edit.old_string, after: edit.new_string, all: edit.replace_all === true }] : []
  })
}

/** SendMessage 唤醒了哪个后台子代理：结果是 `{status:"async_launched",agentId}`，失败时是纯文本 */
export function continuedAgentId(call: Pick<ToolCallView, 'name' | 'output'> | undefined): string | undefined {
  if (call?.name !== 'SendMessage' || !call.output) return undefined
  try {
    const value = JSON.parse(call.output)
    return value && value.status === 'async_launched' && typeof value.agentId === 'string' && value.agentId ? value.agentId : undefined
  } catch {
    return undefined
  }
}

/** Agent 的同步结果有时带元信息外壳，主视图只提取正文，不改写会话记录。 */
export function agentResult(output: string): string {
  try {
    const value = JSON.parse(output)
    if (value && typeof value.content === 'string' && typeof value.agentId === 'string') return value.content
  } catch {
    /* 部分输出或普通文本直接展示 */
  }
  return output
}

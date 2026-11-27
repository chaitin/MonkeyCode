/**
 * [INPUT]: 依赖 ToolCallView、当前会话任务与工具的原始输入、输出。
 * [OUTPUT]: 提供内置成果交付动作与真实目标摘要、真实工具身份、实际执行脚本文件名、按真实任务记录关联的更新名称（缺失时不展示 ID）、按全会话任务名称展示的查看结果与停止任务对象（缺失时仅显示动作）、单行参数摘要、路径展示（文件操作摘要仅留文件名）、按动作归类且保留真实对象的批次摘要、安全导航目标、工作流真实名称和结构化输出解析；工具和技能搜索按真实调用展示 query，代码模式程序仅展示收到的批次小结，不回显源码或旧标题，结果按 output/error 拆分。
 * [POS]: 工具展示的纯转换层，不翻译或修改引擎原始数据；外部文件仅提供待验证原路径，不直接成为导航目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionTask } from '@monkeyai/protocol'
import type { ToolCallView } from './types'
import { workspaceRelativePath } from '../../shared/workspace-path.ts'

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
  TaskUpdate: 'taskUpdate',
  TaskOutput: 'taskOutput',
  TaskStop: 'taskStop',
  WebFetch: 'webFetch',
  WebSearch: 'webSearch',
  browser_research: 'webSearch',
  'mcp__monkeyai_browser__browser_research': 'webSearch',
  'mcp__monkey_browser__browser_research': 'webSearch',
  browser_builtin_open: 'webFetch',
  'mcp__monkeyai_browser__browser_builtin_open': 'webFetch',
  'mcp__monkey_browser__browser_builtin_open': 'webFetch',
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
  PresentFiles: 'presentFiles',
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
  tool_calls?: { id: string; name: string; status: string; error?: string }[]
}

/** 代码模式的工具结果是 JSON 文本；解析失败时交给调用方按原文展示。 */
export function codeModeResult(output: string): CodeModeResult | null {
  try {
    const value = JSON.parse(output) as Partial<CodeModeResult> | null
    if (!value || typeof value !== 'object' || typeof value.output !== 'string') return null
    return {
      output: value.output,
      ...(typeof value.error === 'string' && value.error ? { error: value.error } : {}),
      ...(Array.isArray(value.tool_calls) ? { tool_calls: value.tool_calls as CodeModeResult['tool_calls'] } : {}),
    }
  } catch { return null }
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

/** 只识别命令位置的脚本，不把 echo、读取文件、内联代码或参数中的文件名当成执行目标。 */
function commandScriptName(command: string): string {
  const tokens = command.match(/"(?:\\.|[^"\\])*"|'[^']*'|&&|\|\||[;|\n]|[^\s;&|]+/g) ?? []
  const names: string[] = []
  let start = true
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (/^(?:&&|\|\||[;|\n])$/.test(token)) { start = true; continue }
    if (!start) continue
    start = false
    const unquote = (value: string) => /^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value
    const executable = unquote(token).split(/[\\/]/).at(-1) ?? ''
    let candidate = unquote(token)
    if (/^(?:node(?:js)?|python(?:\d+(?:\.\d+)*)?|bash|sh|zsh|pwsh|powershell|bun|deno)(?:\.exe)?$/i.test(executable)) {
      let next = index + 1
      while (/^(?:--no-warnings|--test|--experimental-strip-types|-u|-B|-NoProfile|-NonInteractive|-File)$/i.test(tokens[next] ?? '')) next++
      if (/^(?:bun|deno)$/i.test(executable) && tokens[next] === 'run') next++
      candidate = unquote(tokens[next] ?? '')
    }
    if (!candidate || /^-/.test(candidate) || /[$`*?<>\r\n]/.test(candidate) || !/\.(?:[cm]?js|tsx?|py|sh|bash|zsh|ps1|cmd|bat)$/i.test(candidate)) continue
    const name = candidate.split(/[\\/]/).at(-1)!
    if (!names.includes(name)) names.push(name)
  }
  return names.join(', ')
}

function shortScheduleText(prompt: string) {
  const text = prompt.trim().replace(/\s+/gu, ' ')
  const chars = Array.from(text)
  const colon = chars.findIndex(c => c === ':' || c === '：')
  if (colon > 0 && colon <= 8) {
    const time = /\p{Nd}/u.test(chars[colon - 1]) && /\p{Nd}/u.test(chars[colon + 1] ?? '')
    const scheme = chars[colon + 1] === '/' && chars[colon + 2] === '/'
    if (!time && !scheme) return chars.slice(0, colon).join('').trimEnd()
  }
  return chars.length > 8 ? chars.slice(0, 8).join('') + '…' : text
}

type ListCaption = (titles: string[], total: number) => string

export function describeTool(call: Pick<ToolCallView, 'name' | 'kind' | 'title' | 'input' | 'summary' | 'output' | 'schedulePreview' | 'scheduleEmpty' | 'scheduleList'> & Partial<Pick<ToolCallView, 'status'>>, cwd = '', labels?: ReadonlyMap<string, string>, tasks?: readonly SessionTask[], taskSubjects?: ReadonlyMap<string, string>, listCaption?: ListCaption) {
  const input = inputRecord(call.input)
  const name = call.name ?? ''
  const base = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : 'other'
  // 后台运行的命令和子代理在这里只是启动，结果另行经任务通知送达，标签要能和前台调用区分
  let action = input.run_in_background === true && (base === 'command' || base === 'agent') ? base + 'Background' : base
  let summary = ''
  const scriptName = base === 'command' ? commandScriptName(inputText(input, 'command')) : ''
  let code = false
  let path = false
  let patchPaths: string[] = []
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
    case 'patch':
      patchPaths = [...new Set([...inputText(input, 'patch').matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)\r?$/gm)].map(match => match[1].trim()).filter(Boolean))]
      patchPaths = patchPaths.map(path => workspaceRelativePath(path, cwd) ?? displayPath(path, cwd))
      summary = patchPaths.map(path => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path).join(', ')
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
    case 'taskUpdate': {
      const taskId = inputText(input, 'task_id')
      summary = inputText(input, 'subject').trim() || taskSubjects?.get(taskId) || tasks?.find(task => task.id === taskId)?.subject.trim() || ''
      break
    }
    case 'schedule':
    case 'scheduleDelete': {
      let id = inputText(input, 'id')
      if (name === 'ScheduleWakeup' && !input.prompt && call.output) {
        try { id = inputText(inputRecord(JSON.parse(call.output)), 'loop_id') } catch { /* 等待完整结果，不猜任务。 */ }
      }
      const prompt = base === 'schedule' ? inputText(input, 'prompt').trim() : ''
      summary = prompt ? shortScheduleText(prompt) : call.schedulePreview || taskSubjects?.get('cron:' + id) || ''
      break
    }
    case 'scheduleList': {
      if (call.status !== 'completed') break
      let list = call.scheduleList
      if (!list && call.output) {
        try {
          const jobs = JSON.parse(call.output)
          if (Array.isArray(jobs)) list = { total: jobs.length, titles: jobs.slice(0, 2).map(job => shortScheduleText(inputText(inputRecord(job), 'prompt'))).filter(Boolean) }
        } catch { /* 未知结果不等于空列表。 */ }
      }
      if (list?.total === 0 || !list && call.scheduleEmpty) action = 'scheduleListEmpty'
      else if (list) summary = listCaption ? listCaption(list.titles, list.total) : list.titles.join(', ') + (list.total > list.titles.length ? ' … (' + list.total + ')' : '')
      else summary = call.schedulePreview || ''
      break
    }
    case 'taskOutput':
    case 'taskStop': {
      const taskId = inputText(input, 'task_id')
      const task = tasks?.find(task => task.id === taskId) ?? tasks?.find(task => task.type === 'agent' && task.agentId === taskId)
      summary = taskSubjects?.get(taskId) || task?.subject.trim() || ''
      break
    }
    case 'toolSearch':
    case 'skillSearch':
      summary = inputText(input, 'query')
      break
    case 'toolLoad':
    case 'skillLoad':
      summary = capabilityTargets(input, labels).join(', ')
      break
    case 'workflow':
      summary = /^# Workflow: ([^\r\n]+)\r?\n\r?\n/.exec(call.output ?? '')?.[1].trim() ?? ''
      break
    case 'presentFiles':
      summary = (Array.isArray(input.items) ? input.items : []).map(item => {
        const file = inputRecord(item)
        return inputText(file, 'title').trim() || displayPath(inputText(file, 'target'), cwd)
      }).filter(Boolean).join(', ')
      break
    case 'webFetch':
      summary = inputText(input, 'url')
      break
    case 'webSearch':
      summary = inputText(input, 'query') || (Array.isArray(input.queries) ? input.queries.filter((item): item is string => typeof item === 'string' && item.length > 0).join('；') : '')
      break
    // 程序本身留在详情里；只有收到批次小结后才显示行内说明。
    case 'executeCode':
      summary = call.summary?.trim() ?? ''
      break
    default:
      summary = inputText(input, 'description', 'summary', 'query', 'url', 'skill', 'name', 'operation', 'task_id', 'to', 'path', 'command')
  }
  const rawSummary = summary
  if (!['executeCode', 'workflow', 'taskUpdate', 'taskOutput', 'taskStop', 'schedule', 'scheduleDelete', 'scheduleList'].includes(base) && !summary && call.title && call.title !== name) {
    summary = name && call.title.startsWith(name + ' ') ? call.title.slice(name.length + 1) : call.title
  }
  if (action === 'other' && name) {
    summary = toolIdentity(name, labels).name
    code = true
  }
  let target: { kind: 'url'; url: string } | { kind: 'file'; path: string; directory: boolean } | undefined
  if (path && rawSummary && cwd) {
    const relative = workspaceRelativePath(rawSummary, cwd)
    if (relative !== null) target = { kind: 'file', path: relative, directory: base === 'glob' || base === 'grep' }
  } else if (base === 'webFetch' && rawSummary) {
    try {
      const url = new URL(rawSummary)
      if (url.protocol === 'http:' || url.protocol === 'https:') target = { kind: 'url', url: url.href }
    } catch { /* 流式未完成或非网页地址保持普通文字。 */ }
  }
  const filenameOnly = base === 'read' || base === 'write' || base === 'edit' || base === 'editNotebook'
  const fullSummary = patchPaths.length ? patchPaths.join(', ') : filenameOnly && target?.kind === 'file' ? target.path : path ? displayPath(summary, cwd) : summary
  return { ...(filenameOnly && rawSummary && cwd ? { filePath: rawSummary } : {}), ...(scriptName ? { scriptName } : {}), action, summary: patchPaths.length ? summary : filenameOnly ? fullSummary.split(/[\\/]/).filter(Boolean).at(-1) ?? fullSummary : fullSummary, fullSummary, code, isPath: path, ...(target ? { target } : {}) }
}

/** 批次标题只汇总真实子操作；未知工具沿用工具名，不把任意参数或父程序当作对象。 */
export function describeToolBatch(calls: readonly ToolCallView[], cwd = '', labels?: ReadonlyMap<string, string>, separator = ', ', tasks?: readonly SessionTask[], taskSubjects?: ReadonlyMap<string, string>, listCaption?: ListCaption) {
  const groups = new Map<string, { summary: string; fullSummary: string }[]>()
  for (const call of calls) {
    const described = describeTool(call, cwd, labels, tasks, taskSubjects, listCaption)
    const description = described.action === 'command' || described.action === 'commandBackground'
      ? inputText(inputRecord(call.input), 'description').trim() : ''
    const commandLabel = described.scriptName ? [description, described.scriptName].filter(Boolean).join(' ') : ''
    const item = { summary: commandLabel || description || described.summary, fullSummary: commandLabel || description || described.fullSummary }
    const objects = groups.get(described.action) ?? []
    if (item.summary && !objects.some(object => object.fullSummary === item.fullSummary)) objects.push(item)
    groups.set(described.action, objects)
  }
  return [...groups].map(([action, objects]) => ({
    action,
    summary: objects.map(object => object.summary).join(separator),
    fullSummary: objects.map(object => object.fullSummary).join(separator),
  }))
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

/** 只识别完整的 JSON 对象和数组。解析用于判型，不重新序列化原文。 */
export function isStructuredJson(text: string): boolean {
  if (!/^\s*[[{]/.test(text)) return false
  try { JSON.parse(text); return true } catch { return false }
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

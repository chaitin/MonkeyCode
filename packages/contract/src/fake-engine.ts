/**
 * [INPUT]: 依赖 stdio 协议、测试环境变量和临时引擎目录。
 * [OUTPUT]: 按消息剧本返回会话、工具、审批与生命周期事件。
 * [POS]: 契约测试的引擎替身；可控复现断线、超时和并发，不调用模型服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 假引擎：按剧本回应的 OhMyAgent stdio 替身。契约套件和能力进程的集成测试用它在没有引擎二进制的机器上覆盖核心路径，
// 并稳定复现崩溃、假死和超时。协议形状以 vendor/ohmyagent/internal/transport/{protocol.go,wire.go,stdio.go}
// 和 vendor/ohmyagent/docs/integration-guide.md 为准；按 Go 代码推断的地方在对应位置注明。
//
// 拉起方式：launch.ts 写一个包装脚本（sh 或 .cmd）当作引擎可执行文件交给 runtime 的 --engine-bin，
// 脚本里用 node 运行本文件，runtime 的引擎适配器会追加 --stdio。本文件不依赖仓库里其它模块，Node 直接剥离类型运行。
//
// 消息剧本（取用户消息第一行的指令）：
//   echo:<文本>                          流式吐出文本后结束
//   tool:<名称>[:<输出>]                  发 tool_call；非 bypassPermissions 且未被记住时请求审批，按回复完成或失败
//   question:<标题>|<问题>|<选项1>,<选项2>  发 question/request，回答后结束
//   slow[:毫秒]                           等待后再回复，默认 1500ms
//   error:<文本>                          发 error 事件并以 stop_reason=error 收尾
//   agent:<描述>[:<结果>]                 前台子代理：Agent 工具调用，子会话事件（带 parent_* 标记），agent_result 与 tool_result 收尾
//   bgagent:<描述>[:<毫秒>]               后台子代理：启动后本轮结束，过这么久（默认 80ms）task_notification 完成并触发一轮通知续跑
//   resumeagent:<agentId>[:<毫秒>]       SendMessage 续跑同一个后台子代理，复用子会话并再次通知完成
//   background:<描述>[:<毫秒>]            后台命令：Bash run_in_background，tool_result 是 {status:running,task_id}，过这么久通知完成
//   summary:<小结>                        两个免审批工具，中途发 tool_progress_summary，整批完成后发 tool_use_summary
//   hang                                  这一轮永不结束，直到 cancel / destroy
//   crash                                 发出一段增量后 process.exit(1)
//   其它                                  回显 "fake: <消息>"
//
// 环境变量：
//   FAKE_ENGINE_READY_DELAY_MS        延迟发送 system/ready
//   FAKE_ENGINE_EXIT_ON_START         启动即以退出码 3 退出，不发 ready
//   FAKE_ENGINE_IGNORE_STDIN_CLOSE    stdin 关闭后不退出，只能被信号结束
//   FAKE_ENGINE_HANG_METHODS          逗号分隔的方法名，这些请求永不回复
//   FAKE_ENGINE_RESUME_DELAYS_MS      逗号分隔的毫秒数，依次给每个 resume 的 session/create 拖延这么久再回复；用完不再拖延。
//                                     拖延期间同一 id 再来 resume 报 "Session already active"，destroy 报 "Session not found"（同 stdio.go 的 creating 集合）
//   FAKE_ENGINE_PERMISSION_TIMEOUT_MS 审批等待上限，超时发 permission/cancelled(timeout) 并按拒绝处理
//   FAKE_ENGINE_LOG                   每条收发消息追加成 JSON 行，供测试断言
//   FAKE_ENGINE_ECHO_DELAY_MS         回显（"其它"那一类消息）之前先等这么久，给测试时间在这一轮里插入工具调用
//   FAKE_ENGINE_STEER_MODE           missing: 接收但不发消费事件；reject-stopping/reject-stopped: 收尾后拒收；默认立即消费
//   FAKE_ENGINE_DROP_STOPPED         丢掉前 N 条 turn/stopped，模拟引擎已结束但宿主没收到结束通知
//   FAKE_ENGINE_DROP_STEER_ECHOES    前 N 次插话只回复接收，不回显；后续沿用所选模式
//   FAKE_ENGINE_CANCEL_DELAY_MS      cancel 先回 stopped:false，延迟后才发 turn/stopped
//   FAKE_ENGINE_BUSY_SENDS           前 N 次 session/sendMessage 回"Session is busy processing a previous message"，
//                                    且不发任何轮次事件（模拟引擎占着会话但收尾事件不会来）
//   OHMYAGENT_CONFIG_DIR              引擎数据目录（适配器会传）；已知会话记在这里，重启后可 resume

import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'

type Json = Record<string, unknown>
type Id = number | string | null

interface Request {
  jsonrpc?: string
  id?: Id
  method?: string
  params?: Json
}

interface ResourceRef {
  id: string
  path: string
  version: string
  enabled?: boolean
}

interface ResourceConfig {
  revision: number
  rules: ResourceRef[]
  skills: ResourceRef[]
  experts: ResourceRef[]
  builtin_tools: { whitelist?: string[]; blacklist?: string[] }
  mcp_config: { servers: { name: string; enabled?: boolean }[] }
}

interface Pending {
  kind: 'permission' | 'question'
  requestId: string
  resolve: (answer: Json) => void
  timer?: NodeJS.Timeout
}

interface Turn {
  deferredSteers?: string[]
  id: string
  cancelled: boolean
  pending: Pending | null
}

interface Session {
  id: string
  cwd: string
  model: string
  contextWindow: number
  /** 累计占用的上下文，turn/stopped 汇报；session/compact 按比例缩减 */
  contextUsed: number
  mode: string
  thinking: { enabled: boolean; effort: string }
  config: ResourceConfig
  stateVersion: number
  seq: number
  turn: Turn | null
  /** permission/respond {remember:true} 记住的工具，之后不再请求审批（引擎侧的审批记忆） */
  remembered: Set<string>
  /** 后台任务（task/list、task/get、task/cancel、subagent/cancel 的对象） */
  tasks: Map<string, FakeTask>
}

interface FakeTask {
  id: string
  type: 'process' | 'agent'
  status: 'running' | 'completed' | 'error' | 'stopped'
  subject: string
  result: string
  startedAt: number
  childId?: string
  toolCallId?: string
}

interface Known {
  cwd: string
  model: string
  last_active: number
}

const env = process.env
const configDir = env.OHMYAGENT_CONFIG_DIR ?? join(process.cwd(), '.fake-ohmyagent')
const knownFile = join(configDir, 'fake-sessions.json')
const hangMethods = new Set((env.FAKE_ENGINE_HANG_METHODS ?? '').split(',').map((name) => name.trim()).filter(Boolean))
const resumeDelays = (env.FAKE_ENGINE_RESUME_DELAYS_MS ?? '').split(',').map((value) => value.trim()).filter(Boolean).map(Number)
/** 正在拖延中的 resume；对应 stdio.go 的 s.creating */
const creating = new Set<string>()
const permissionTimeout = Number(env.FAKE_ENGINE_PERMISSION_TIMEOUT_MS ?? 0)
/** 还有多少次 session/sendMessage 要回"忙"：模拟引擎里上一轮的收尾还没做完，而运行时这边看不到任何轮次 */
let busySends = Number(env.FAKE_ENGINE_BUSY_SENDS ?? 0)
let droppedStops = Number(env.FAKE_ENGINE_DROP_STOPPED ?? 0)
let droppedSteerEchoes = Number(env.FAKE_ENGINE_DROP_STEER_ECHOES ?? 0)
const MODES = new Set(['default', 'plan', 'auto', 'bypassPermissions'])
const DEFAULT_CONTEXT_WINDOW = 128_000
/** 真实引擎宿主候选工具的一部分；清单里按 builtin_tools 过滤标记（integration-guide "统一资源模式"） */
const BUILTIN_TOOLS = ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob']
// 抄自 stdio.go 的 caps 列表（sessionQuerier 存在时追加 sessionQuery/sessionDelete）；designSelection 的绑定常量未列入
const CAPABILITIES = [
  'session/resume', 'session/generate_id', 'expertResourcesV1', 'messageRuntimeConfig', 'session/handoff', 'expert/list', 'expert/recommend',
  'sessionResources', 'session/resources/update', 'session/resources/list', 'session/resources/changed',
  'session/mcp/update', 'session/mcp/status', 'session/mcp/changed',
  'session/switchModel', 'session/setThinking', 'session/switchMode', 'session/compact', 'session/clear', 'session/steer', 'skill/list',
  'permission_mode', 'profile', 'question/request', 'designTemplateSelection', 'request_cancelled', 'turn/started', 'turn/stopped',
  'session/publishEvent', 'interactive', 'permissionRemember', 'modelDoneText', 'structuredToolResult', 'eventSeq',
  'streamingToolExecution', 'toolUseSummary', 'toolProgressSummary', 'permissionToolCallId', 'subagentEventMetadata', 'taskControl', 'subagentControl',
  'sessionQuiescence', 'sessionSafeReclaim', 'runtimeConfig', 'sessionQuery', 'sessionDelete',
]

const sessions = new Map<string, Session>()

// ---------- 收发 ----------

function log(direction: 'in' | 'out', message: unknown): void {
  if (env.FAKE_ENGINE_LOG) appendFileSync(env.FAKE_ENGINE_LOG, JSON.stringify({ direction, message }) + '\n')
}

function send(message: Json): void {
  log('out', message)
  process.stdout.write(JSON.stringify(message) + '\n')
}

const notify = (method: string, params: Json): void => send({ jsonrpc: '2.0', method, params })
const reply = (id: Id, result: Json): void => send({ jsonrpc: '2.0', id, result })
const fail = (id: Id, code: number, message: string): void => send({ jsonrpc: '2.0', id, error: { code, message } })

/** event/stream 载荷：types.AgentEvent 的字段（type/session_id/turn_id/tool_call_id/data/timestamp/seq） */
function event(s: Session, type: string, data: Json | null, toolCallId = ''): void {
  notify('event/stream', { type, session_id: s.id, turn_id: s.turn?.id ?? '', tool_call_id: toolCallId, data, timestamp: Date.now(), seq: ++s.seq })
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// ---------- 会话持久化（模拟引擎的磁盘会话存储）----------

function readKnown(): Record<string, Known> {
  try {
    return JSON.parse(readFileSync(knownFile, 'utf8')) as Record<string, Known>
  } catch {
    return {}
  }
}

function remember(s: Session): void {
  mkdirSync(configDir, { recursive: true })
  const known = readKnown()
  known[s.id] = { cwd: s.cwd, model: s.model, last_active: Date.now() }
  writeFileSync(knownFile, JSON.stringify(known))
}

// ---------- 资源清单 ----------

function validConfig(value: unknown): value is ResourceConfig {
  const config = value as Partial<ResourceConfig> | undefined
  return Boolean(
    config && typeof config === 'object' && typeof config.revision === 'number' && Array.isArray(config.rules) && Array.isArray(config.skills)
    && Array.isArray(config.experts) && config.builtin_tools && typeof config.builtin_tools === 'object' && config.mcp_config && Array.isArray(config.mcp_config.servers),
  )
}

/** 与 session/create 响应、session/resources/list 结果、session/resources/changed 通知同结构的完整快照 */
function snapshot(s: Session): Json {
  const items: Json[] = []
  const refs: [string, ResourceRef[]][] = [['rule', s.config.rules], ['skill', s.config.skills], ['expert', s.config.experts]]
  for (const [kind, list] of refs) {
    for (const ref of list) {
      const enabled = ref.enabled !== false
      // 运行时按 digest === version 判断规则已生效（resource-library.unavailableRules），版本即内容摘要
      items.push({ id: ref.id, kind, name: kind === 'skill' ? skillName(ref) : ref.id, source: 'client', version: ref.version, digest: ref.version, enabled, available: enabled, status: enabled ? 'ready' : 'disabled', ...(enabled ? {} : { reason: 'resource_disabled' }) })
    }
  }
  const filter = s.config.builtin_tools
  for (const name of BUILTIN_TOOLS) {
    const allowed = (!filter.whitelist?.length || filter.whitelist.includes(name)) && !(filter.blacklist ?? []).includes(name)
    items.push({ id: 'builtin-tool/' + name, kind: 'tool', name, source: 'builtin', enabled: allowed, available: allowed, status: allowed ? 'ready' : 'disabled', ...(allowed ? {} : { reason: 'tool_disabled' }) })
  }
  for (const server of s.config.mcp_config.servers) {
    const enabled = server.enabled !== false
    items.push({ id: 'mcp-server/' + encodeURIComponent(server.name), kind: 'mcp_server', name: server.name, source: 'client', enabled, available: false, status: enabled ? 'disconnected' : 'disabled', ...(enabled ? {} : { reason: 'resource_disabled' }) })
  }
  return { revision: s.config.revision, state_version: s.stateVersion, items }
}

/** 真实引擎用 SKILL.md 元数据里的名字；这里读 frontmatter 的 name，读不到用目录名 */
function skillName(ref: ResourceRef): string {
  try {
    const text = readFileSync(join(ref.path, 'SKILL.md'), 'utf8')
    const match = /^name:\s*(.+)$/m.exec(text)
    if (match) return match[1].trim()
  } catch {}
  return basename(ref.path) || ref.id
}

// ---------- 一轮对话 ----------

function parse(message: string): { kind: string; arg: string } {
  const line = message.split('\n')[0].trim()
  const colon = line.indexOf(':')
  const kind = colon === -1 ? line : line.slice(0, colon)
  if (kind === 'echo') return { kind, arg: message.slice(message.indexOf(':') + 1) }
  if (['tool', 'question', 'slow', 'error', 'hang', 'crash', 'failquiet', 'agent', 'bgagent', 'resumeagent', 'background', 'summary'].includes(kind)) return { kind, arg: colon === -1 ? '' : line.slice(colon + 1) }
  return { kind: 'default', arg: message }
}

function finish(s: Session, turn: Turn, stopReason: string, extra: Json): void {
  if (s.turn !== turn) return
  // 和真实引擎一样，在最后一次模型调用之后、停止回执之前保留插话。
  for (const message of turn.deferredSteers ?? []) event(s, 'user_message', { message, source: 'steer' })
  s.turn = null
  if (droppedStops > 0) { droppedStops--; return }
  // turn/stopped 是会话空闲的权威信号（TurnStoppedParams）
  notify('turn/stopped', { session_id: s.id, stop_reason: stopReason, ...extra })
}

/** cancel / destroy：作废挂起的审批或提问，以 interrupted 收尾 */
function interrupt(s: Session): boolean {
  const turn = s.turn
  if (!turn) return false
  turn.cancelled = true
  const pending = turn.pending
  if (pending) {
    turn.pending = null
    clearTimeout(pending.timer)
    notify(`${pending.kind}/cancelled`, { request_id: pending.requestId, session_id: s.id, reason: 'cancelled' })
    pending.resolve({ cancelled: true, approved: false })
  }
  finish(s, turn, 'interrupted', {})
  return true
}

function waitFor(turn: Turn, kind: Pending['kind'], requestId: string, onTimeout?: () => void): Promise<Json> {
  return new Promise((resolve) => {
    const pending: Pending = { kind, requestId, resolve }
    if (kind === 'permission' && permissionTimeout > 0) {
      pending.timer = setTimeout(() => {
        if (turn.pending !== pending) return
        turn.pending = null
        onTimeout?.()
        resolve({ approved: false })
      }, permissionTimeout)
    }
    turn.pending = pending
  })
}

/** 审批：bypassPermissions 与已记住的工具直接放行，其余发 permission/request 等宿主回复 */
async function approve(s: Session, turn: Turn, tool: string, input: Json, toolCallId: string): Promise<boolean> {
  if (s.mode === 'bypassPermissions' || s.remembered.has(tool)) return true
  const requestId = randomUUID()
  notify('permission/request', { request_id: requestId, session_id: s.id, tool_call_id: toolCallId, tool, input })
  const answer = await waitFor(turn, 'permission', requestId, () => notify('permission/cancelled', { request_id: requestId, session_id: s.id, reason: 'timeout' }))
  if (answer.approved === true && answer.remember === true) s.remembered.add(tool)
  return answer.approved === true
}

function stream(s: Session, text: string): void {
  for (const chunk of text.match(/[\s\S]{1,5}/g) ?? []) event(s, 'model_delta', { text: chunk })
}

// ---------- 子代理与后台任务 ----------

/** 子代理的一轮：事件带自己的 session_id 和 parent_* 标记（subagentEventCollector.OnEvent 的形状） */
function runChild(s: Session, childId: string, toolCallId: string, description: string, result: string): void {
  const child = (type: string, data: Json | null, tcId = ''): void =>
    notify('event/stream', {
      type, session_id: childId, parent_session_id: s.id, parent_tool_call_id: toolCallId, parent_name: 'explorer', parent_agent_type: 'explore', parent_description: description,
      turn_id: '', tool_call_id: tcId, data, timestamp: Date.now(), seq: ++s.seq,
    })
  const tc = 'tc-child-' + randomUUID().slice(0, 8)
  child('user_message', { message: 'do ' + description })
  child('model_start', null)
  child('tool_call', { id: tc, name: 'Read', input: { file_path: join(s.cwd, 'notes.md') } }, tc)
  child('tool_result', { tool: 'Read', content: 'notes', is_error: false }, tc)
  child('model_delta', { text: result })
  child('model_done', { text: result, thinking: '' })
}

/** 任务结束：发 task_notification，会话空闲时以 source=notification 的一轮续跑（loop.go deliverNotifications） */
function completeTask(s: Session, id: string, status: FakeTask['status'], suppressContinuation = false): void {
  const task = s.tasks.get(id)
  if (!task || task.status !== 'running') return
  task.status = status
  task.result = 'output of ' + task.subject
  const deliver = (): void => {
    if (s.turn) {
      setTimeout(deliver, 20)
      return
    }
    const exit = status === 'completed' ? 0 : -1
    event(s, 'task_notification', {
      message: `<task-notification>${task.subject} ${status}</task-notification>`, task_id: id, status, description: task.subject,
      ...(task.type === 'process' ? { task_type: 'process', exit_code: exit } : { task_type: 'agent', agent_id: id, agent_type: 'explore', name: 'explorer' }),
    })
    if (suppressContinuation) return
    const turn: Turn = { id: randomUUID(), cancelled: false, pending: null }
    s.turn = turn
    notify('turn/started', { session_id: s.id, source: 'notification' })
    const text = 'noticed ' + task.subject
    event(s, 'model_start', null)
    stream(s, text)
    event(s, 'model_done', { text, thinking: '' })
    event(s, 'turn_done', null)
    finish(s, turn, 'complete', { usage: { input_tokens: 5, output_tokens: text.length }, context_used: s.contextUsed, context_window: s.contextWindow })
  }
  deliver()
}

async function runTurn(s: Session, message: string): Promise<void> {
  const turn: Turn = { id: randomUUID(), cancelled: false, pending: null }
  s.turn = turn
  const live = (): boolean => s.turn === turn && !turn.cancelled
  event(s, 'user_message', { message })
  const script = parse(message)
  let text = ''
  switch (script.kind) {
    case 'hang':
      return
    case 'crash':
      event(s, 'model_start', null)
      event(s, 'model_delta', { text: 'crashing' })
      process.exit(1)
    case 'slow':
      await sleep(Number(script.arg) || 1500)
      if (!live()) return
      text = 'slow done'
      break
    case 'error':
      event(s, 'model_start', null)
      event(s, 'error', { error: script.arg })
      finish(s, turn, 'error', { error: script.arg })
      return
    // 转录里不会留下痕迹的失败：横幅是它唯一的出口
    case 'failquiet':
      event(s, 'model_start', null)
      finish(s, turn, 'error', { error: script.arg })
      return
    case 'tool': {
      const colon = script.arg.indexOf(':')
      const name = colon === -1 ? script.arg : script.arg.slice(0, colon)
      const output = colon === -1 ? `${name} ok` : script.arg.slice(colon + 1)
      const toolCallId = 'tc-' + randomUUID().slice(0, 8)
      const input = { command: `fake ${name}` }
      event(s, 'model_start', null)
      event(s, 'tool_call', { id: toolCallId, name, input }, toolCallId)
      event(s, 'model_done', { text: '', thinking: '' })
      const approved = await approve(s, turn, name, input, toolCallId)
      if (!live()) return
      event(s, 'tool_result', approved ? { tool: name, content: output, is_error: false } : { tool: name, content: 'Error: permission denied', is_error: true }, toolCallId)
      text = approved ? 'tool finished' : 'tool was denied'
      break
    }
    // 两个工具都不经审批，专门覆盖摘要事件的时序：进度快照在批次中途，批次小结在整批跑完之后。
    // 真引擎在 stdio 模式下恒发它们（vendor root.go:2481 EnableToolUseSummaries: p.Stdio）。
    case 'summary': {
      const label = script.arg || 'checked the code'
      const first = 'tc-' + randomUUID().slice(0, 8)
      const second = 'tc-' + randomUUID().slice(0, 8)
      event(s, 'model_start', null)
      event(s, 'tool_call', { id: first, name: 'Read', input: { path: '/a' } }, first)
      event(s, 'tool_progress_summary', { summary: 'reading files', sequence: 0, trigger: 'tool_start', active_tool_call_ids: [first], completed_tool_call_ids: [] })
      event(s, 'tool_result', { tool: 'Read', content: 'a', is_error: false }, first)
      event(s, 'tool_call', { id: second, name: 'Grep', input: { pattern: 'x' } }, second)
      event(s, 'tool_result', { tool: 'Grep', content: 'b', is_error: false }, second)
      event(s, 'tool_use_summary', { summary: label, tool_call_ids: [first, second] })
      event(s, 'tool_progress_summary', { summary: label, sequence: 1, trigger: 'batch', active_tool_call_ids: [], completed_tool_call_ids: [first, second] })
      text = 'summary finished'
      break
    }
    case 'question': {
      const [header = 'choice', question = 'Which?', options = 'A,B'] = script.arg.split('|')
      const toolCallId = 'tc-' + randomUUID().slice(0, 8)
      const questions = [{ question, header, multiSelect: false, options: options.split(',').map((label) => ({ label: label.trim(), description: '' })) }]
      const requestId = randomUUID()
      event(s, 'model_start', null)
      event(s, 'tool_call', { id: toolCallId, name: 'AskUserQuestion', input: { questions } }, toolCallId)
      event(s, 'model_done', { text: '', thinking: '' })
      notify('question/request', { request_id: requestId, session_id: s.id, questions })
      const answer = await waitFor(turn, 'question', requestId)
      if (!live()) return
      const answers = answer.cancelled ? [] : ((answer.answers as { selected?: string[] }[] | undefined) ?? [])
      text = answers.length ? 'answered: ' + answers.map((item) => (item.selected ?? []).join('+')).join(';') : 'question cancelled'
      event(s, 'tool_result', { tool: 'AskUserQuestion', content: text, is_error: false }, toolCallId)
      break
    }
    case 'agent': {
      const colon = script.arg.indexOf(':')
      const description = (colon === -1 ? script.arg : script.arg.slice(0, colon)) || 'delegate'
      const result = colon === -1 ? 'child result' : script.arg.slice(colon + 1)
      const toolCallId = 'tc-' + randomUUID().slice(0, 8)
      const agentId = 'agent-' + randomUUID().slice(0, 8)
      const childId = 'sub-' + randomUUID().slice(0, 8)
      event(s, 'model_start', null)
      event(s, 'tool_call', { id: toolCallId, name: 'Agent', input: { description, prompt: 'do ' + description, subagent_type: 'explore' } }, toolCallId)
      event(s, 'model_done', { text: '', thinking: '' })
      runChild(s, childId, toolCallId, description, result)
      event(s, 'agent_result', { status: 'completed', agentId, agentType: 'explore', sessionId: childId, content: result }, toolCallId)
      event(s, 'tool_result', { tool: 'Agent', content: JSON.stringify({ status: 'completed', agentId, agentType: 'explore', content: result }), is_error: false }, toolCallId)
      text = 'delegated: ' + result
      break
    }
    case 'bgagent': {
      const [description = 'background agent', delay = '80'] = script.arg.split(':')
      const toolCallId = 'tc-' + randomUUID().slice(0, 8)
      const agentId = 'agent-' + randomUUID().slice(0, 8)
      const childId = 'sub-' + randomUUID().slice(0, 8)
      event(s, 'model_start', null)
      event(s, 'tool_call', { id: toolCallId, name: 'Agent', input: { description, prompt: 'do ' + description, subagent_type: 'explore', run_in_background: true } }, toolCallId)
      event(s, 'model_done', { text: '', thinking: '' })
      runChild(s, childId, toolCallId, description, 'background result')
      s.tasks.set(agentId, { id: agentId, type: 'agent', status: 'running', subject: description, result: '', startedAt: Date.now(), childId, toolCallId })
      event(s, 'tool_result', { tool: 'Agent', content: JSON.stringify({ status: 'running', agentId, task_id: agentId, agentType: 'explore' }), is_error: false }, toolCallId)
      setTimeout(() => completeTask(s, agentId, 'completed'), Number(delay) || 80)
      text = 'launched agent'
      break
    }
    case 'resumeagent': {
      const [agentId, delay = '80'] = script.arg.split(':')
      const task = s.tasks.get(agentId)
      const toolCallId = 'tc-resume-' + randomUUID().slice(0, 8)
      const summary = 'recheck ' + (task?.subject ?? agentId)
      event(s, 'model_start', null)
      event(s, 'tool_call', { id: toolCallId, name: 'SendMessage', input: { to: agentId, message: 'check again', summary } }, toolCallId)
      event(s, 'model_done', { text: '', thinking: '' })
      if (!task?.childId || !task.toolCallId || !['completed', 'error'].includes(task.status)) {
        event(s, 'tool_result', { tool: 'SendMessage', content: 'Agent cannot be resumed', is_error: false }, toolCallId)
        text = 'resume rejected'
        break
      }
      task.status = 'running'
      task.startedAt = Date.now()
      // 真实引擎的子事件可能先于工具结果到达，仍使用首次 Agent 调用的 parent_tool_call_id。
      runChild(s, task.childId, task.toolCallId, summary, 'resumed result')
      event(s, 'tool_result', { tool: 'SendMessage', content: JSON.stringify({ status: 'async_launched', agentId }), is_error: false }, toolCallId)
      setTimeout(() => completeTask(s, agentId, 'completed'), Number(delay) || 80)
      text = 'resumed agent'
      break
    }
    case 'background': {
      const [description = 'background command', delay = '80'] = script.arg.split(':')
      const toolCallId = 'tc-' + randomUUID().slice(0, 8)
      const taskId = 'proc-' + randomUUID().slice(0, 8)
      event(s, 'model_start', null)
      event(s, 'tool_call', { id: toolCallId, name: 'Bash', input: { command: 'sleep 1', description, run_in_background: true } }, toolCallId)
      event(s, 'model_done', { text: '', thinking: '' })
      s.tasks.set(taskId, { id: taskId, type: 'process', status: 'running', subject: description, result: '', startedAt: Date.now() })
      event(s, 'tool_result', { tool: 'Bash', content: JSON.stringify({ status: 'running', task_id: taskId, task_type: 'process' }), is_error: false }, toolCallId)
      setTimeout(() => completeTask(s, taskId, 'completed'), Number(delay) || 80)
      text = 'started command'
      break
    }
    case 'echo':
      text = script.arg
      break
    default:
      if (process.env.FAKE_ENGINE_ECHO_DELAY_MS) {
        await sleep(Number(process.env.FAKE_ENGINE_ECHO_DELAY_MS))
        if (!live()) return
      }
      text = 'fake: ' + script.arg
  }
  event(s, 'model_start', null)
  stream(s, text)
  event(s, 'model_done', { text, thinking: '' })
  event(s, 'turn_done', null)
  const usage = { input_tokens: 10 + message.length, output_tokens: text.length }
  s.contextUsed += usage.input_tokens + usage.output_tokens
  finish(s, turn, 'complete', { usage, context_used: s.contextUsed, context_window: s.contextWindow })
}

// ---------- 请求处理 ----------

function session(id: Id, p: Json): Session | undefined {
  const s = sessions.get(String(p.session_id))
  if (!s) fail(id, -32000, 'Session not found: ' + String(p.session_id))
  return s
}

function create(id: Id, p: Json): void {
  const config = p.resource_config
  if (!validConfig(config)) {
    fail(id, -32602, 'resource_config must include revision, rules, skills, experts, builtin_tools and mcp_config.servers')
    return
  }
  const mode = typeof p.permission_mode === 'string' && p.permission_mode ? p.permission_mode : 'auto'
  if (!MODES.has(mode)) {
    fail(id, -32602, 'unknown permission mode: ' + mode)
    return
  }
  const modelConfig = p.model_config as { name?: string; model?: string; context_window?: number; thinking?: { enabled?: boolean; effort?: string } } | undefined
  // 有 model_config 时 name 是会话模型 ID，缺省用 wire model（SessionCreateParams.ModelConfig 注释）
  const model = modelConfig?.name ?? modelConfig?.model ?? (typeof p.model === 'string' && p.model ? p.model : 'fake-model')
  const resume = typeof p.resume === 'string' && p.resume ? p.resume : undefined
  let sessionId: string
  let cwd: string
  if (resume) {
    // 与 stdio.go handleSessionCreate 同一句话：活着的和正在建的都拒绝
    if (sessions.has(resume) || creating.has(resume)) {
      fail(id, -32000, 'Session already active: ' + resume)
      return
    }
    const known = readKnown()[resume]
    if (!known) {
      fail(id, -32000, 'Session not found: ' + resume)
      return
    }
    sessionId = resume
    cwd = known.cwd
  } else {
    sessionId = typeof p.session_id === 'string' && p.session_id ? p.session_id : randomUUID()
    cwd = typeof p.cwd === 'string' && p.cwd ? p.cwd : process.cwd()
  }
  const s: Session = {
    id: sessionId,
    cwd,
    model,
    contextWindow: modelConfig?.context_window ?? DEFAULT_CONTEXT_WINDOW,
    contextUsed: 0,
    mode,
    thinking: { enabled: modelConfig?.thinking?.enabled ?? false, effort: modelConfig?.thinking?.effort ?? '' },
    config,
    stateVersion: 1,
    seq: 0,
    turn: null,
    remembered: new Set(),
    tasks: new Map(),
  }
  const register = () => {
    creating.delete(sessionId)
    sessions.set(sessionId, s)
    remember(s)
    reply(id, {
      session_id: sessionId,
      thread_id: sessionId,
      model,
      context_window: s.contextWindow,
      ...(resume ? { resumed: true } : {}),
      ...(typeof p.expert_id === 'string' && p.expert_id ? { expert_id: p.expert_id } : {}),
      resources: snapshot(s),
    })
  }
  const delay = resume ? resumeDelays.shift() ?? 0 : 0
  if (delay > 0) {
    creating.add(sessionId)
    setTimeout(register, delay)
  } else register()
}

function respond(id: Id, kind: Pending['kind'], p: Json, answer: Json): void {
  const requestId = String(p.request_id)
  for (const s of sessions.values()) {
    const pending = s.turn?.pending
    if (!pending || pending.kind !== kind || pending.requestId !== requestId) continue
    s.turn!.pending = null
    clearTimeout(pending.timer)
    reply(id, { status: 'ok' })
    pending.resolve(answer)
    return
  }
  fail(id, -32000, `Unknown or expired ${kind} request: ${requestId}`)
}

function handle(req: Request): void {
  const method = req.method ?? ''
  const id = req.id
  const p = req.params ?? {}
  if (hangMethods.has(method)) return
  if (id === undefined || id === null) return
  switch (method) {
    case 'ping':
      reply(id, { status: 'pong' })
      return
    case 'session/generate_id':
      reply(id, { session_id: randomUUID(), session_dir: '', skills_dir: '' })
      return
    case 'session/create':
      create(id, p)
      return
    case 'session/sendMessage': {
      const s = session(id, p)
      if (!s) return
      if (s.turn) {
        fail(id, -32000, 'Session is busy processing a previous message')
        return
      }
      if (busySends > 0) {
        // 引擎还占着这个会话（上一轮的收尾没做完），却没有任何轮次事件会发出来：运行时只能自己回滚状态再重试
        busySends--
        fail(id, -32000, 'Session is busy processing a previous message')
        return
      }
      reply(id, { status: 'ok' })
      void runTurn(s, String(p.message ?? ''))
      return
    }
    case 'session/steer': {
      const s = session(id, p)
      if (!s) return
      if (!s.turn) { fail(id, -32000, 'Session is not running'); return }
      // The two rejection messages and queued ACK match handleSteer in stdio.go.
      // Consumption is a user_message event, independently of that ACK.
      const mode = env.FAKE_ENGINE_STEER_MODE
      if (mode === 'reject-stopping' || mode === 'reject-stopped') {
        finish(s, s.turn, 'complete', {})
        fail(id, -32000, mode === 'reject-stopping' ? 'Session is no longer accepting steer messages' : 'Session is not running')
        return
      }
      reply(id, { status: 'queued' })
      if (droppedSteerEchoes > 0) { droppedSteerEchoes--; return }
      if (mode === 'on-stop') {
        (s.turn.deferredSteers ??= []).push(String(p.message ?? ''))
      } else if (mode !== 'missing') {
        event(s, 'user_message', { message: String(p.message ?? ''), source: 'steer' })
        event(s, 'model_start', {})
        stream(s, 'steered: ' + String(p.message ?? ''))
      }
      return
    }
    case 'cancel': {
      const s = session(id, p)
      if (!s) return
      const delay = Number(env.FAKE_ENGINE_CANCEL_DELAY_MS ?? 0)
      if (delay > 0 && s.turn) {
        reply(id, { status: 'ok', stopped: false })
        setTimeout(() => interrupt(s), delay)
        return
      }
      interrupt(s)
      reply(id, { status: 'ok', stopped: true })
      return
    }
    case 'session/destroy': {
      const s = session(id, p)
      if (!s) return
      interrupt(s)
      sessions.delete(s.id)
      reply(id, { status: 'ok' })
      return
    }
    case 'session/delete': {
      // 永久删除（对应 stdio.go handleSessionDelete）：活动实例先停掉，再从磁盘会话索引里移除，之后不能 resume
      const sessionId = String(p.session_id ?? '')
      if (!sessionId) {
        fail(id, -32602, 'Invalid params')
        return
      }
      const s = sessions.get(sessionId)
      if (s) {
        interrupt(s)
        sessions.delete(sessionId)
      }
      const known = readKnown()
      delete known[sessionId]
      mkdirSync(configDir, { recursive: true })
      writeFileSync(knownFile, JSON.stringify(known))
      reply(id, { status: 'ok' })
      return
    }
    case 'session/switchMode': {
      const s = session(id, p)
      if (!s) return
      const mode = String(p.permission_mode ?? '')
      if (!MODES.has(mode)) {
        fail(id, -32602, 'invalid permission_mode: ' + mode)
        return
      }
      s.mode = mode
      reply(id, { permission_mode: mode })
      return
    }
    case 'session/setThinking': {
      const s = session(id, p)
      if (!s) return
      s.thinking = { enabled: typeof p.enabled === 'boolean' ? p.enabled : s.thinking.enabled, effort: typeof p.effort === 'string' ? p.effort : '' }
      reply(id, { enabled: s.thinking.enabled, ...(s.thinking.effort ? { effort: s.thinking.effort } : {}) })
      return
    }
    case 'session/switchModel': {
      const s = session(id, p)
      if (!s) return
      if (s.turn) {
        fail(id, -32000, 'cannot switch model while running')
        return
      }
      const modelConfig = p.model_config as { name?: string; model?: string; context_window?: number } | undefined
      const model = modelConfig?.name ?? modelConfig?.model ?? (typeof p.model === 'string' ? p.model : '')
      if (!model) {
        fail(id, -32602, 'model or model_config is required')
        return
      }
      s.model = model
      s.contextWindow = modelConfig?.context_window ?? s.contextWindow
      reply(id, { model, context_window: s.contextWindow })
      return
    }
    case 'session/compact': {
      // 对应 stdio.go handleSessionCompact：运行中拒绝；低于目标水位（60%）只发 skipped 事件；否则发 compaction 与 usage 事件并缩减用量
      const s = session(id, p)
      if (!s) return
      if (s.turn) {
        fail(id, -32000, 'Session is busy; cancel the current turn before compacting')
        return
      }
      const before = s.contextUsed
      const target = Math.floor(s.contextWindow * 0.6)
      if (before < target) {
        event(s, 'compaction', { status: 'skipped', kind: 'manual', reason: 'context_below_target', before_tokens: before, target_tokens: target })
        reply(id, { context_used: before, context_window: s.contextWindow })
        return
      }
      const after = Math.floor(before / 4)
      s.contextUsed = after
      event(s, 'compaction', { kind: 'manual', tokens_saved: before - after, before_tokens: before, after_tokens: after, target_reached: true })
      event(s, 'usage', { context_used: after, context_window: s.contextWindow })
      reply(id, { context_used: after, context_window: s.contextWindow })
      return
    }
    case 'session/resources/update': {
      const s = session(id, p)
      if (!s) return
      const config = p.resource_config
      if (!validConfig(config)) {
        fail(id, -32602, 'invalid resource_config')
        return
      }
      if (config.revision < s.config.revision || (config.revision === s.config.revision && JSON.stringify(config) !== JSON.stringify(s.config))) {
        fail(id, -32602, `resource_config.revision ${config.revision} is not newer than ${s.config.revision}`)
        return
      }
      s.config = config
      reply(id, { session_id: s.id, revision: config.revision, status: 'accepted' })
      s.stateVersion++
      notify('session/resources/changed', { session_id: s.id, ...snapshot(s) })
      return
    }
    case 'session/resources/list': {
      const s = session(id, p)
      if (!s) return
      reply(id, { session_id: s.id, ...snapshot(s) })
      return
    }
    case 'task/get': {
      const s = session(id, p)
      if (!s) return
      const task = s.tasks.get(String(p.task_id))
      if (!task) {
        fail(id, -32000, 'Task not found: ' + String(p.task_id))
        return
      }
      reply(id, { task_id: task.id, task_type: task.type, status: task.status, subject: task.subject, description: task.subject, result: task.status === 'running' ? 'partial output of ' + task.subject : task.result, started_at: task.startedAt })
      return
    }
    case 'task/cancel':
    case 'subagent/cancel': {
      const s = session(id, p)
      if (!s) return
      const taskId = String(method === 'task/cancel' ? p.task_id : p.agent_id)
      const task = s.tasks.get(taskId)
      if (!task) {
        fail(id, -32000, 'Task not found: ' + taskId)
        return
      }
      const stopped = task.status === 'running'
      reply(id, { status: 'ok', state: 'stopped', stopped })
      if (stopped) completeTask(s, taskId, 'stopped', p.suppress_continuation === true)
      return
    }
    case 'skill/list': {
      const s = session(id, p)
      if (!s) return
      reply(id, { skills: s.config.skills.filter((ref) => ref.enabled !== false).map((ref) => ({ name: skillName(ref), description: '', source: 'client' })) })
      return
    }
    case 'expert/list':
      reply(id, { experts: [] })
      return
    case 'session/list':
      reply(id, { sessions: Object.entries(readKnown()).map(([sid, known]) => ({ id: sid, cwd: known.cwd, model: known.model, last_active: known.last_active, summary: '' })) })
      return
    case 'session/exists':
      reply(id, { exists: Boolean(readKnown()[String(p.session_id)]) })
      return
    case 'permission/respond':
      respond(id, 'permission', p, { approved: p.approved === true, remember: p.remember === true })
      return
    case 'question/respond':
      respond(id, 'question', p, p.cancelled === true ? { cancelled: true } : { answers: p.answers ?? [] })
      return
    default:
      fail(id, -32601, 'Method not found: ' + method)
  }
}

// ---------- 启动 ----------

console.error('fake-engine pid ' + process.pid)
if (env.FAKE_ENGINE_EXIT_ON_START) process.exit(3)
process.stdout.on('error', () => process.exit(0))
const reader = createInterface({ input: process.stdin })
reader.on('line', (line) => {
  if (!line.trim()) return
  let req: Request
  try {
    req = JSON.parse(line) as Request
  } catch {
    return
  }
  log('in', req)
  handle(req)
})
reader.on('close', () => {
  if (!env.FAKE_ENGINE_IGNORE_STDIN_CLOSE) process.exit(0)
})
if (env.FAKE_ENGINE_IGNORE_STDIN_CLOSE) setInterval(() => {}, 1000)
setTimeout(() => {
  // shutdownGraceMs 与真实引擎一致（stdio.go 的 shutdownGrace = 5s）
  notify('system/ready', { version: 'fake', protocolVersion: '1.0', shutdownGraceMs: 5000, capabilities: CAPABILITIES })
}, Number(env.FAKE_ENGINE_READY_DELAY_MS ?? 0))

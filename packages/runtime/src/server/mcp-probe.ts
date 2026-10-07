import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { truncateCodePoints, type LocalMcpTestFailure, type LocalMcpTestResult, type LocalMcpTestTool } from '@monkeyai/protocol'
import type { EngineMcpServer } from '../engines/types.ts'
import { repairedPath, stripRuntimeSecrets } from './child-env.ts'

// 本机 MCP 的连接测试：不经引擎，运行时自己按同一份配置做一次 initialize → tools/list 握手。
// 引擎没有脱离会话的探测方法，而开会话又要模型和上下文；这里只回答"这条配置能不能连上、有哪些工具"。
// 与引擎保持一致的地方：stdio 继承完整进程环境并叠加配置的 env、用登录 shell 的 PATH 找命令、每台服务器 30 秒上限、
// 错误文本里抹掉配置里的凭据值。

export interface McpProbeOptions {
  /** 整次测试的上限；引擎每台服务器的连接上限也是 30 秒 */
  timeoutMs?: number
  /** 外部取消（运行时关停）；探测结束时连同子进程一起收掉 */
  signal?: AbortSignal
  clientInfo?: { name: string; version: string }
  /** stdio 子进程环境的底，缺省为当前进程环境；测试用来固定 */
  baseEnv?: NodeJS.ProcessEnv
  /** stdio 子进程的 PATH 来源，缺省是当前 PATH 并上登录 shell 的 PATH；测试注入 */
  pathOf?: () => Promise<string>
}

const DEFAULT_TIMEOUT_MS = 30_000
/** 关闭传输（stdio 要等子进程退出，SDK 自己会 SIGTERM → SIGKILL）的预算 */
const CLOSE_TIMEOUT_MS = 6_000
const STDERR_TAIL_CHARS = 4_000
const MAX_TOOLS = 1_000
const MAX_DESCRIPTION_CHARS = 1_000
const REDACTED = '[REDACTED]'
/** 太短的值不当凭据：把 "k" 从错误文本里抹掉只会把 "key" 变成乱码，真正的令牌不会只有两三个字符 */
const MIN_SECRET_CHARS = 4

class ProbeTimeout extends Error {
  constructor(ms: number) {
    super(`no response within ${ms}ms`)
    this.name = 'ProbeTimeout'
  }
}

/** 与引擎 ResolveConfig 相同的形状要求：名字、传输方式、命令或地址 */
export function validateProbeTarget(server: EngineMcpServer): void {
  const name = server?.name
  if (typeof name !== 'string' || !name || /[\s/]/.test(name) || name.includes('__')) throw new Error('MCP names must be nonempty without spaces, slashes or double underscores')
  if (server.transport === 'stdio') {
    if (typeof server.command !== 'string' || !server.command.trim()) throw new Error(`MCP server "${name}" requires a command`)
    if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some((a) => typeof a !== 'string'))) throw new Error(`MCP server "${name}" has invalid arguments`)
    return
  }
  if (server.transport === 'streamable-http') {
    let url: URL
    try {
      url = new URL(String(server.url))
    } catch {
      throw new Error(`MCP server "${name}" requires a valid HTTP URL`)
    }
    if (!['http:', 'https:'].includes(url.protocol) || !url.host || url.username || url.password) throw new Error(`MCP server "${name}" requires a valid HTTP URL without embedded credentials`)
    return
  }
  throw new Error(`MCP server "${name}" has invalid transport`)
}

/** 配置里所有可能是凭据的值：env 与 header 的值、Bearer 后面的令牌、URL 查询参数的值；长的先抹，免得短的先把长的切碎 */
export function secretValues(server: EngineMcpServer): string[] {
  const values = new Set<string>()
  const add = (value: string | undefined) => {
    if (value && value.length >= MIN_SECRET_CHARS) values.add(value)
  }
  for (const value of Object.values(server.env ?? {})) add(value)
  for (const [name, value] of Object.entries(server.headers ?? {})) {
    add(value)
    if (name.toLowerCase() === 'authorization') add(value?.trim().split(/\s+/, 2)[1])
  }
  if (server.url) {
    try {
      for (const value of new URL(server.url).searchParams.values()) add(value)
    } catch {
      // 地址不合法在校验阶段已经拒绝
    }
  }
  return [...values].sort((a, b) => b.length - a.length)
}

export function redactSecrets(text: string, secrets: string[]): string {
  let out = text
  for (const secret of secrets) out = out.replaceAll(secret, REDACTED)
  return out
}

function stringEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

interface Classified {
  code: LocalMcpTestFailure
  message: string
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause
    const detail = cause instanceof Error ? ((cause as NodeJS.ErrnoException).code ?? cause.message) : typeof cause === 'string' ? cause : ''
    return detail && !error.message.includes(detail) ? `${error.message}: ${detail}` : error.message
  }
  return String(error)
}

function classify(error: unknown, transport: EngineMcpServer['transport'], closedEarly: boolean): Classified {
  const message = describe(error)
  if (error instanceof ProbeTimeout) return { code: 'timeout', message }
  if (error instanceof StreamableHTTPError) {
    const status = error.code ?? -1
    const described = status > 0 ? `HTTP ${status}: ${message}` : message
    if (status === 401 || status === 403) return { code: 'unauthorized', message: described }
    if (status === -1) return { code: 'protocol_error', message: described }
    return { code: status >= 400 ? 'http_error' : 'unknown', message: described }
  }
  const code = (error as { code?: unknown } | null)?.code
  if (error instanceof Error && error.name === 'McpError') {
    if (code === -32001) return { code: 'timeout', message }
    // -32000 也是服务器自定义错误常用的码；只有 stdio 的传输先断了才算进程退出。HTTP 传输关闭是同步的，握手失败时 SDK 自己就会关，不能据此归类
    if (transport === 'stdio' && (closedEarly || (code === -32000 && /connection closed/i.test(message)))) return { code: 'process_exited', message }
    return { code: 'unknown', message }
  }
  if (transport === 'stdio' && closedEarly) return { code: 'process_exited', message }
  if (code === 'ENOENT') return { code: 'command_not_found', message }
  if (error instanceof Error && error.name === 'ZodError') return { code: 'protocol_error', message }
  if (/protocol version|invalid initialize result|unknown message type/i.test(message)) return { code: 'protocol_error', message }
  if (error instanceof TypeError && /fetch failed/i.test(error.message)) {
    const causeCode = String((error.cause as { code?: unknown } | undefined)?.code ?? '')
    return { code: /TIMEOUT|ETIMEDOUT/i.test(causeCode) ? 'timeout' : 'connection_refused', message }
  }
  if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH/.test(message)) return { code: 'connection_refused', message }
  return { code: 'unknown', message }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref())
}

/**
 * 按配置连一次并列出工具。只有配置本身不合法才抛错；连不上是正常的测试结果，放在返回值里。
 * 结束时无论成败都关闭传输，stdio 的子进程由 SDK 结束（stdin 关闭 → SIGTERM → SIGKILL）。
 */
export async function probeMcpServer(server: EngineMcpServer, options: McpProbeOptions = {}): Promise<LocalMcpTestResult> {
  validateProbeTarget(server)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const secrets = secretValues(server)
  const redact = (text: string) => redactSecrets(text, secrets)
  const started = Date.now()
  const controller = new AbortController()
  const cancel = () => controller.abort(options.signal?.reason ?? new Error('cancelled'))
  if (options.signal?.aborted) cancel()
  options.signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => controller.abort(new ProbeTimeout(timeoutMs)), timeoutMs)

  let stderr = ''
  let transport: StdioClientTransport | StreamableHTTPClientTransport
  if (server.transport === 'stdio') {
    const base = stripRuntimeSecrets(options.baseEnv ?? process.env)
    const PATH = await (options.pathOf ?? repairedPath)()
    transport = new StdioClientTransport({ command: server.command!, args: server.args ?? [], env: { ...stringEnv(base), PATH, ...(server.env ?? {}) }, stderr: 'pipe' })
    const stream = transport.stderr as NodeJS.ReadableStream | null
    stream?.setEncoding('utf8')
    stream?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL_CHARS)
    })
  } else {
    transport = new StreamableHTTPClientTransport(new URL(server.url!), { requestInit: { headers: server.headers ?? {} } })
  }
  // Protocol.connect 会把已有的 onclose 串在自己的前面：握手没完传输就关了，记下来用于归类
  let done = false, closedEarly = false
  transport.onclose = () => { closedEarly ||= !done }
  const client = new Client(options.clientInfo ?? { name: 'monkeyai', version: '0.1.0' }, { capabilities: {} })
  const requestOptions = { signal: controller.signal, timeout: timeoutMs }
  const finish = (result: Omit<LocalMcpTestResult, 'durationMs' | 'stderr'>): LocalMcpTestResult => ({ ...result, ...(stderr ? { stderr: redact(stderr) } : {}), durationMs: Date.now() - started })
  try {
    await client.connect(transport, requestOptions)
    const tools: LocalMcpTestTool[] = []
    let cursor: string | undefined
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, requestOptions)
      for (const tool of page.tools) {
        if (tools.length >= MAX_TOOLS) break
        tools.push({ name: tool.name, ...(tool.description ? { description: truncateCodePoints(tool.description, MAX_DESCRIPTION_CHARS) } : {}) })
      }
      cursor = tools.length >= MAX_TOOLS ? undefined : page.nextCursor
    } while (cursor)
    const info = client.getServerVersion()
    done = true
    return finish({ ok: true, ...(info ? { server: { name: info.name, version: info.version } } : {}), tools })
  } catch (error) {
    done = true
    const { code, message } = classify(controller.signal.aborted ? controller.signal.reason : error, server.transport, closedEarly)
    return finish({ ok: false, code, error: redact(message), tools: [] })
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', cancel)
    await Promise.race([client.close().catch(() => {}), sleep(CLOSE_TIMEOUT_MS)])
  }
}

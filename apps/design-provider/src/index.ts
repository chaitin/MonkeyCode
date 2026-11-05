/**
 * [INPUT]: 依赖能力工具包、宿主 WebSocket、内置 CA、设计能力与标准验证的 fetch。
 * [OUTPUT]: 启动设计能力进程；仅宿主选定服务端启用内置 CA，切换后销毁旧连接池，按 runtime 身份变化撤销旧凭据缓存。
 * [POS]: 独立设计进程入口；传输由入口显式注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { CapabilityHost } from '@monkeyai/capability-kit'
import type { RuntimeEndpoint } from '@monkeyai/protocol'
import { DesignCapability } from './capability.ts'
import { runtimeIdentityChanged } from './runtime-endpoint.ts'
import { createServerFetch } from './server-fetch.ts'

// 设计能力进程入口（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。main 用 utilityProcess 拉起，经 parentPort 交来：
//   {type:'init', version, expertDir, ca}            启动参数
//   {type:'runtime', endpoint: {httpBase, token} | null, serverUrl?}   本机 HTTP 面与服务端信任范围；null 表示停了
// 进程自己连 runtime 的 /acp 注册设计能力，runtime 换了就重连、重新注册。token 只在内存里，不进日志。
// 不 import Electron：sharp 等原生模块随它加载，崩了只影响设计，不影响对话。

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown
  postMessage(message: unknown): void
}

const log = (line: string) => process.stderr.write(`[design] ${line}\n`)
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (!parentPort) {
  log('no host: the design provider runs inside the desktop app')
  process.exit(2)
}

let endpoint: RuntimeEndpoint | null = null
let capability: DesignCapability | null = null
let host: CapabilityHost | null = null
let network: ReturnType<typeof createServerFetch> | null = null
let serverUrl: string | undefined
let certificates: string | undefined

function validEndpoint(value: unknown): RuntimeEndpoint | null {
  const candidate = value as Partial<RuntimeEndpoint> | null
  if (typeof candidate?.httpBase !== 'string' || typeof candidate.token !== 'string' || !candidate.token) return null
  try { if (new URL(candidate.httpBase).hostname !== '127.0.0.1') return null } catch { return null }
  return { httpBase: candidate.httpBase, token: candidate.token }
}

async function init(version: string, expertDir: string, debugAllowed: boolean, ca: string): Promise<void> {
  certificates = ca
  network = createServerFetch(ca, serverUrl)
  const runtime = host = new CapabilityHost({
    WebSocket,
    name: 'monkeyai-design',
    providers: [],
    onSessionDeleted: sessionId => capability?.sessions.forget(sessionId),
    // 换账号后旧身份签发的 respub token 与目录缓存全部作废，下次取源重新申请
    onAuthChanged: () => capability?.credentialsChanged(),
    log,
  })
  // 生产构建由宿主传 debug=false：即使环境变量存在也不读取 secret。
  capability = new DesignCapability({
    version, expertDir, request: (method, params) => runtime.request(method, params), endpoint: () => endpoint, log,
    fetch: (input, init) => network!.fetch(input, init),
    // development 与 debug 同源：未打包构建才允许读取调试 secret，也才输出设计资源失败与慢请求日志。
    ...(debugAllowed ? { development: true } : { debug: null }),
  })
  await capability.start()
  runtime.addProvider(capability)
  if (endpoint) runtime.connect(endpoint)
  log(`ready version=${version}`)
}

parentPort.on('message', ({ data }) => {
  const message = (data ?? {}) as { type?: string; version?: unknown; expertDir?: unknown; endpoint?: unknown; debug?: unknown; ca?: unknown; serverUrl?: unknown }
  if (message.type === 'init' && !capability && typeof message.version === 'string' && typeof message.expertDir === 'string' && typeof message.ca === 'string') {
    void init(message.version, message.expertDir, message.debug === true, message.ca).catch(error => { log(`start failed: ${(error as Error).message}`); process.exit(1) })
  } else if (message.type === 'runtime') {
    const next = validEndpoint(message.endpoint)
    // 切账号会停掉旧 runtime 再起新的，旧进程来不及广播 auth/changed；端点一变就丢掉旧身份缓存。
    if (runtimeIdentityChanged(endpoint, next)) capability?.credentialsChanged()
    endpoint = next
    const nextServer = endpoint && typeof message.serverUrl === 'string' ? message.serverUrl : undefined
    if (serverUrl !== nextServer) {
      serverUrl = nextServer
      const previous = network
      network = certificates ? createServerFetch(certificates, serverUrl) : null
      void previous?.close().catch(() => {})
    }
    if (endpoint) host?.connect(endpoint)
    else host?.disconnect()
  }
})

async function shutdown(): Promise<void> {
  host?.disconnect()
  await capability?.close().catch(() => {})
  await network?.close().catch(() => {})
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())
process.on('uncaughtException', error => { log(`uncaught exception: ${error.stack ?? error.message}`); process.exit(1) })
process.on('unhandledRejection', reason => { log(`unhandled rejection: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`); process.exit(1) })

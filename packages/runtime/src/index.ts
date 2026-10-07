import { localMcpFile } from './store/resource-paths.ts'
// MonkeyAI Agent 运行时入口。两种宿主模式：
//   --stdio                      ACP over stdio（CLI 调试、以后的容器宿主）
//   （Electron utilityProcess）   从 parentPort 收一个 MessagePort，ACP 跑在上面
// Electron 宿主下另起本机 HTTP 面（http/server.ts），页面经 /acp 用 WebSocket 连进来。地址和 token 只经 ready 消息交给宿主，
// 不落盘：引擎执行的命令以同一用户身份运行，读得到文件就能拿 token 连进来改掉审批模式。
// 运行时不 import 任何 Electron 模块（不变量 6）。
import { parseArgs } from 'node:util'
import type { Stream } from '@agentclientprotocol/sdk'
import { messagePortStream, type PortLike } from './acp/message-port.ts'
import { stdioStream } from './acp/stdio.ts'
import { OhmyagentEngine } from './engines/ohmyagent/engine.ts'
import type { PermissionMode } from './engines/types.ts'
import { HostLink, type HostInit } from './host.ts'
import { Runtime, RUNTIME_VERSION } from './runtime.ts'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { GatewayKey } from '@monkeyai/protocol'
import { open, seal } from './crypto.ts'
import { AgentApi } from './server/api.ts'
import { BillingClient } from './server/billing-client.ts'
import { FeedbackClient } from './server/feedback-client.ts'
import { startHttpServer, type RuntimeHttpServer } from './http/server.ts'
import type { WorkspaceFiles } from './http/files.ts'
import { readJson, writeJson } from './store/files.ts'
import { LocalConfig } from './store/local-config.ts'
import { ConfigSync } from './sync/config-sync.ts'
import { ResourceSync } from './sync/resources.ts'


const { values: args } = parseArgs({
  args: process.argv.slice(2),
  options: {
    stdio: { type: 'boolean', default: false },
    'profile-dir': { type: 'string' },
    'engine-bin': { type: 'string' },
    'permission-mode': { type: 'string', default: 'auto' },
  },
})

const log = (line: string) => process.stderr.write(`[runtime] ${line}\n`)

const parentPort = (process as unknown as { parentPort?: ConstructorParameters<typeof HostLink>[0] }).parentPort

const profileDirArg = args['profile-dir'] ?? process.env.MONKEYAI_PROFILE_DIR
if (!profileDirArg) {
  log('missing --profile-dir (or MONKEYAI_PROFILE_DIR)')
  process.exit(2)
}
const profileDir: string = profileDirArg

let configSync: ConfigSync | null = null
let resourceSync: ResourceSync | null = null
let local: LocalConfig | null = null

const engine = new OhmyagentEngine({
  bin: args['engine-bin'] ?? process.env.MONKEYAI_OHMYAGENT_BIN,
  profileDir,
  permissionMode: args['permission-mode'] as PermissionMode,
  additionalDirectories: () => local?.additionalDirectories() ?? [],
})

log(`engine dir: ${engine.engineDir}`)
let runtime: Runtime | null = null
let hostLink: HostLink | null = null
let httpServer: RuntimeHttpServer | null = null
let files: WorkspaceFiles | null = null

function attach(stream: Stream, transport: 'websocket' | 'message-port'): void {
  log(`acp connection opened (${transport})`)
  const conn = runtime!.app.connect(stream)
  void conn.closed.then(() => log(`acp connection closed (${transport})`))
}

/** 起本机 HTTP 面。过渡期起不来不算启动失败：宿主拿不到地址，页面退回 MessagePort */
async function startHttp(origins: readonly string[]): Promise<RuntimeHttpServer | null> {
  let server: RuntimeHttpServer
  try {
    server = await startHttpServer({
      origins,
      acp: (stream) => attach(stream, 'websocket'),
      log,
      capability: (name) => runtime?.capabilityTarget(name),
      files: (request, response, grant, path) => files?.serve(request, response, grant, path) ?? response.writeHead(404).end(),
    })
  } catch (error) {
    log(`http server failed to start: ${(error as Error).message}`)
    return null
  }
  if (exiting) {
    await server.close()
    return null
  }
  httpServer = server
  files = runtime!.attachHttp(`http://127.0.0.1:${server.port}`)
  // token 只进 ready 消息，不进日志
  log(`http listening on 127.0.0.1:${server.port}`)
  return server
}

async function setup(init: HostInit, token: () => Promise<string | null>, persistKey: (key: GatewayKey | null) => Promise<void>): Promise<void> {
  const dataKey = Buffer.from(init.dataKey, 'base64')
  if (dataKey.length !== 32) throw new Error('Missing profile data key')
  let gatewayKey = init.gatewayKey
  const keys = {
    get: () => gatewayKey,
    set: async (key: GatewayKey | null) => {
      await persistKey(key)
      gatewayKey = key
    },
  }
  const l = new LocalConfig(profileDir, dataKey, { ephemeralKey: Boolean(init.ephemeralDataKey) })
  local = l
  let billing: BillingClient | undefined
  let feedback: FeedbackClient | undefined
  if (init.serverUrl && init.userId) {
    const api = new AgentApi(init.serverUrl, token)
    billing = new BillingClient(api, init.userId)
    feedback = new FeedbackClient(api, { clientVersion: init.clientVersion, platform: init.platform })
    resourceSync = new ResourceSync({ profileDir, api, log, userId: init.userId })
    configSync = new ConfigSync({ api, userId: init.userId, deviceName: init.deviceName, keys, resources: resourceSync, log })
  }
  runtime = new Runtime({ engine, profileDir, log, local: l, configSync: configSync ?? undefined, resourceSync: resourceSync ?? undefined,
    billing, feedback,
    onSessionDeleted: sessionId => parentPort?.postMessage({ type: 'session/deleted', sessionId }),
  })
  configSync?.start()
}

let exiting = false
async function shutdown(): Promise<void> {
  if (exiting) return
  exiting = true
  // 宿主等 10 秒后强杀并在同一 profile 上拉起新进程；必须更早自行退出，避免两个运行时并存。
  setTimeout(() => {
    log('shutdown deadline reached, exiting')
    process.exit(1)
  }, 9_000).unref()
  // 先停 HTTP 面：不再接受新连接，已连上的立即断开，客户端随即开始重连
  await httpServer?.close()
  await runtime?.shutdown().catch(() => {})
  hostLink?.close()
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())
// 进程级 fail-stop：只做能同步完成的收尾，然后退出，由宿主带退避重启。
function crash(kind: string, error: unknown): void {
  log(`${kind}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  try { runtime?.flush() } catch {}
  process.exit(1)
}
process.on('uncaughtException', (error) => crash('uncaught exception', error))
process.on('unhandledRejection', (reason) => crash('unhandled rejection', reason))

if (args.stdio) {
  void (async () => {
    const keyFile = join(profileDir, 'gateway.enc.json')
    const encrypted = [keyFile, localMcpFile(profileDir)].filter((file) => existsSync(file))
    if (!process.env.MONKEYAI_DATA_KEY && encrypted.length)
      throw new Error(`MONKEYAI_DATA_KEY is not set, but this profile already has encrypted data: ${encrypted.join(', ')}. Set it to the base64 32-byte key those files were created with.`)
    // 没有给数据密钥时用一把只在内存里的临时密钥：什么都解不开也不允许写加密文件，退出即失效
    const ephemeral = !process.env.MONKEYAI_DATA_KEY
    if (ephemeral) log('MONKEYAI_DATA_KEY is not set: local MCP configuration cannot be saved and the gateway credential stays in memory only')
    const dataKey = Buffer.from(process.env.MONKEYAI_DATA_KEY ?? randomBytes(32).toString('base64'), 'base64')
    const stored = readJson<{ ciphertext: string; nonce: string }>(keyFile)
    const gatewayKey = stored
      ? (JSON.parse(open(dataKey, { ciphertext: Buffer.from(stored.ciphertext, 'base64'), nonce: Buffer.from(stored.nonce, 'base64') })) as GatewayKey | null)
      : null
    await setup(
      { serverUrl: process.env.MONKEYAI_SERVER_URL ?? null, userId: process.env.MONKEYAI_USER_ID ?? '', deviceName: 'stdio', dataKey: dataKey.toString('base64'), gatewayKey, ephemeralDataKey: ephemeral, clientVersion: process.env.MONKEYAI_CLIENT_VERSION ?? 'stdio', platform: 'other' },
      async () => process.env.MONKEYAI_ACCESS_TOKEN ?? null,
      async (key) => {
        // stdio 没有系统密钥库宿主；显式提供数据密钥时才持久化调用凭证，否则明确说明没有保存。
        if (ephemeral) {
          if (key) log('gateway credential created but not persisted: set MONKEYAI_DATA_KEY to keep it across restarts')
          return
        }
        const value = seal(dataKey, JSON.stringify(key))
        writeJson(keyFile, { ciphertext: value.ciphertext.toString('base64'), nonce: value.nonce.toString('base64') })
      },
    )
    const conn = runtime!.app.connect(stdioStream())
    void conn.closed.then(() => void shutdown())
  })().catch((error: Error) => {
    log(error.message)
    process.exit(1)
  })
} else if (parentPort) {
  const host = hostLink = new HostLink(parentPort)
  host.once('close', () => void shutdown())
  const pendingPorts: PortLike[] = []
  host.on('acp', (port: PortLike) => (runtime ? attach(messagePortStream(port), 'message-port') : pendingPorts.push(port)))
  host.on('logout', () => {
    void (configSync?.revokeKey() ?? Promise.resolve()).catch((err: Error) => log(`revoke key failed: ${err.message}`)).finally(() => host.logoutDone())
  })
  host.once('init', (init: HostInit) => {
    void setup(
      init,
      () => host.requestToken(),
      (key) => host.saveGatewayKey(key),
    )
      .then(() => startHttp(init.webOrigin ? [init.webOrigin] : []))
      .then((http) => {
        for (const p of pendingPorts.splice(0)) attach(messagePortStream(p), 'message-port')
        host.ready(RUNTIME_VERSION, http ? { port: http.port, token: http.token } : undefined)
      })
      .catch((error: Error) => {
        log(error.message)
        process.exit(1)
      })
  })
} else {
  log('no host: use --stdio or run inside an Electron utilityProcess')
  process.exit(2)
}

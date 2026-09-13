import { localMcpFile } from './store/resource-paths.ts'
// MonkeyAI Agent 运行时入口。两种宿主模式：
//   --stdio                      ACP over stdio（CLI 调试、以后的容器宿主）
//   （Electron utilityProcess）   从 parentPort 收一个 MessagePort，ACP 跑在上面
// 运行时不 import 任何 Electron 模块（不变量 6）。
import { parseArgs } from 'node:util'
import { messagePortStream, type PortLike } from './acp/message-port.ts'
import { stdioStream } from './acp/stdio.ts'
import { OhmyagentEngine } from './engines/ohmyagent/engine.ts'
import type { PermissionMode } from './engines/types.ts'
import { HostLink, type HostInit } from './host.ts'
import { Runtime } from './runtime.ts'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { GatewayKey } from '@monkeyai/protocol'
import { open, seal } from './crypto.ts'
import { AgentApi } from './server/api.ts'
import { readJson, writeJson } from './store/files.ts'
import { LocalConfig } from './store/local-config.ts'
import { ConfigSync } from './sync/config-sync.ts'
import { ResourceSync } from './sync/resources.ts'

export const RUNTIME_VERSION = '0.1.0'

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
  const l = new LocalConfig(profileDir, dataKey)
  local = l
  if (init.serverUrl && init.userId) {
    const api = new AgentApi(init.serverUrl, token)
    resourceSync = new ResourceSync({ profileDir, api, log, userId: init.userId })
    configSync = new ConfigSync({ api, userId: init.userId, deviceName: init.deviceName, keys, resources: resourceSync, log })
  }
  runtime = new Runtime({ engine, profileDir, log, local: l, configSync: configSync ?? undefined, resourceSync: resourceSync ?? undefined,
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
  await runtime?.shutdown().catch(() => {})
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
    if (!process.env.MONKEYAI_DATA_KEY && (existsSync(keyFile) || existsSync(localMcpFile(profileDir))))
      throw new Error('MONKEYAI_DATA_KEY is required to unlock this profile')
    const dataKey = Buffer.from(process.env.MONKEYAI_DATA_KEY ?? randomBytes(32).toString('base64'), 'base64')
    const stored = readJson<{ ciphertext: string; nonce: string }>(keyFile)
    const gatewayKey = stored
      ? (JSON.parse(open(dataKey, { ciphertext: Buffer.from(stored.ciphertext, 'base64'), nonce: Buffer.from(stored.nonce, 'base64') })) as GatewayKey | null)
      : null
    await setup(
      { serverUrl: process.env.MONKEYAI_SERVER_URL ?? null, userId: process.env.MONKEYAI_USER_ID ?? '', deviceName: 'stdio', dataKey: dataKey.toString('base64'), gatewayKey },
      async () => process.env.MONKEYAI_ACCESS_TOKEN ?? null,
      async (key) => {
        // stdio 没有系统密钥库宿主；显式提供数据密钥时才持久化调用凭证。
        if (!process.env.MONKEYAI_DATA_KEY) return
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
  const host = new HostLink(parentPort)
  const pendingPorts: PortLike[] = []
  const attach = (port: PortLike) => {
    const conn = runtime!.app.connect(messagePortStream(port))
    void conn.closed.then(() => log('acp connection closed'))
  }
  host.on('acp', (port: PortLike) => (runtime ? attach(port) : pendingPorts.push(port)))
  host.on('logout', () => {
    void (configSync?.revokeKey() ?? Promise.resolve()).catch((err: Error) => log(`revoke key failed: ${err.message}`)).finally(() => host.logoutDone())
  })
  host.once('init', (init: HostInit) => {
    void setup(
      init,
      () => host.requestToken(),
      (key) => host.saveGatewayKey(key),
    )
      .then(() => {
        for (const p of pendingPorts.splice(0)) attach(p)
        host.ready(RUNTIME_VERSION)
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

// MonkeyAI Agent 运行时入口。两种宿主模式：
//   --stdio                      ACP over stdio（CLI 调试、以后的容器宿主）
//   （Electron utilityProcess）   从 parentPort 收一个 MessagePort，ACP 跑在上面
// 运行时不 import 任何 Electron 模块（不变量 6）。
import { parseArgs } from 'node:util'
import { messagePortStream, type PortLike } from './acp/message-port.ts'
import { stdioStream } from './acp/stdio.ts'
import { OhmyagentEngine } from './engines/ohmyagent/engine.ts'
import type { PermissionMode } from './engines/types.ts'
import { Runtime } from './runtime.ts'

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

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown; ports?: PortLike[] }) => void): unknown
  postMessage(message: unknown): void
  start?(): void
}
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort

const profileDir = args['profile-dir'] ?? process.env.MONKEYAI_PROFILE_DIR
if (!profileDir) {
  log('missing --profile-dir (or MONKEYAI_PROFILE_DIR)')
  process.exit(2)
}

const engine = new OhmyagentEngine({
  bin: args['engine-bin'] ?? process.env.MONKEYAI_OHMYAGENT_BIN,
  profileDir,
  permissionMode: args['permission-mode'] as PermissionMode,
})
log(`models source: ${engine.modelsSource}; engine dir: ${engine.engineDir}`)
const runtime = new Runtime({ engine, profileDir, log })

async function shutdown(): Promise<void> {
  await runtime.shutdown().catch(() => {})
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())

if (args.stdio) {
  const conn = runtime.app.connect(stdioStream())
  void conn.closed.then(() => void shutdown())
} else if (parentPort) {
  // utilityProcess：等宿主把 MessagePort 递过来
  parentPort.on('message', (e) => {
    const port = e.ports?.[0]
    if (!port) return
    const conn = runtime.app.connect(messagePortStream(port))
    void conn.closed.then(() => log('acp connection closed'))
    log('acp connection over MessagePort established')
  })
  parentPort.postMessage({ type: 'ready', version: RUNTIME_VERSION })
  parentPort.start?.()
} else {
  log('no host: use --stdio or run inside an Electron utilityProcess')
  process.exit(2)
}

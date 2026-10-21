/**
 * [INPUT]: 从 stdin 读取隔离 runtime 的端点、会话与平台，使用真实 ACP 和终端客户端。
 * [OUTPUT]: 验证真实 WS/yamux 的输入、续接、接管与结束；stdout 只输出验收结果。
 * [POS]: Go 远程测试启动的跨语言客户端，不复制终端传输或恢复实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import type { ClientContext } from '@agentclientprotocol/sdk'
import { TERMINAL_SCROLLBACK, TerminalUtf8, parseTerminalCapabilities, terminalBytes, type RuntimeEndpoint, type TerminalState } from '@monkeyai/protocol'
import { TerminalClient, type TerminalDisplay } from '../../src/services/terminal/client.ts'
import { terminalReplyGuard } from '../../src/features/workspace/terminal-display.ts'
import { Wire } from '../../../../packages/contract/src/wire.ts'

const require = createRequire(import.meta.url)
const { Terminal } = require('@xterm/xterm') as typeof import('@xterm/xterm')
const { UnicodeGraphemesAddon } = require('@xterm/addon-unicode-graphemes') as typeof import('@xterm/addon-unicode-graphemes')
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
const firstLine = await new Promise<string>((resolve, reject) => { input.once('line', resolve); input.once('close', () => reject(new Error('missing test configuration'))) })
input.close()
const config = JSON.parse(firstLine) as { endpoint: RuntimeEndpoint; sessionId: string; platform: string; marker: string }
const wire = await Wire.connect(config.endpoint)
const clients: TerminalClient[] = []
const displays: ReturnType<typeof createDisplay>[] = []
const scope = { accountId: 'interop', sessionId: config.sessionId }
// 单个条件 20s：外层 Go 探针给整个客户端 30s（terminal_test.go 的 terminalClientProbe），这里留出余量。
// 原来是 10s，在共享的 Linux runner 上会偶发超时——同一份代码本机 -race 下只需 1.5s，
// 但 CI 上 PTY 启动 + goja 里的 xterm 初始化在有其它 job 抢 CPU 时会明显变慢。
async function until(predicate: () => boolean | Promise<boolean>, description: string) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
  throw new Error('timeout: ' + description)
}
function createDisplay() {
  const terminal = new Terminal({ cols: 80, rows: 24, scrollback: TERMINAL_SCROLLBACK, allowProposedApi: true })
  terminal.loadAddon(new UnicodeGraphemesAddon())
  const decoder = new TerminalUtf8()
  let unexpectedReplies = 0
  const release = terminalReplyGuard(terminal, () => { unexpectedReplies++ })
  const write = (bytes: Uint8Array): Promise<void> => new Promise(resolve => bytes.length ? terminal.write(bytes, resolve) : resolve())
  const display: TerminalDisplay = {
    reset(size) { decoder.reset(); terminal.reset(); terminal.resize(size.cols, size.rows) },
    async write(frame) {
      if (frame.type === 'output') await write(decoder.write(terminalBytes(frame.data)))
      if (frame.type === 'size') terminal.resize(frame.cols, frame.rows)
      if (frame.type === 'exit') await write(decoder.finish())
    },
    memory() { return 1024 * 1024 },
    dispose() { release(); terminal.dispose() },
  }
  const count = (text: string) => {
    let result = 0
    const buffer = terminal.buffer.active
    for (let i = 0; i < buffer.length; i++) if (buffer.getLine(i)?.translateToString(true).trim() === text) result++
    return result
  }
  return { display, count, replies: () => unexpectedReplies }
}
try {
  const initialized = await wire.request<{ agentCapabilities: { _meta?: { terminal?: unknown } } }>('initialize', { protocolVersion: 1, clientCapabilities: {} })
  const capability = parseTerminalCapabilities(initialized.agentCapabilities._meta?.terminal)
  assert.ok(capability, 'remote terminal negotiated')
  const makeClient = () => {
    const client = new TerminalClient(async () => config.endpoint)
    client.attach(wire as unknown as ClientContext, config.endpoint, capability)
    clients.push(client)
    return client
  }
  const first = makeClient(), view = first.session(scope)
  await view.resume()
  assert.equal((await first.list()).activeCount, 0)
  await view.firstOpen()
  const display = createDisplay(); displays.push(display)
  view.show(display.display)
  await until(() => view.snapshot().controlling, 'first input controller: ' + JSON.stringify(view.snapshot()))
  const terminalId = view.snapshot().info!.terminalId!
  const command = config.platform === 'windows'
    ? 'echo ' + config.marker + '> terminal-client.txt & echo ' + config.marker + '\r'
    : "printf '%s\\n' '" + config.marker + "' > terminal-client.txt; printf '%s\\n' '" + config.marker + "'\r"
  view.input(new TextEncoder().encode(command))
  await until(() => display.count(config.marker) === 1, 'command executed and output rendered')
  view.hide()
  const detached = await wire.request<TerminalState>('_monkeyai/terminal/get', { sessionId: config.sessionId })
  assert.equal(detached.state, 'running')
  assert.equal(detached.terminalId, terminalId)
  view.show(display.display)
  await until(() => view.snapshot().controlling, 'same view resumed')
  assert.equal(view.snapshot().info?.terminalId, terminalId)
  assert.equal(display.count(config.marker), 1, 'continuous replay did not duplicate output')

  const second = makeClient(), observer = second.session(scope), secondDisplay = createDisplay()
  displays.push(secondDisplay); observer.show(secondDisplay.display)
  await until(() => observer.snapshot().phase === 'ready', 'second observer replay')
  assert.equal(observer.snapshot().controlling, false)
  assert.equal(secondDisplay.count(config.marker), 1)
  observer.claim()
  await until(() => observer.snapshot().controlling && !view.snapshot().controlling, 'input takeover')
  view.input(new TextEncoder().encode('echo forbidden > terminal-old-controller.txt\r'))
  observer.resize({ cols: 93, rows: 27 })
  await until(() => observer.snapshot().info?.cols === 93 && view.snapshot().info?.cols === 93, 'shared PTY size')
  assert.equal((await second.list()).activeCount, 1)
  await observer.end()
  await until(async () => (await wire.request<TerminalState>('_monkeyai/terminal/get', { sessionId: config.sessionId })).state === 'closed', 'explicit process cleanup')
  assert.equal((await first.list()).activeCount, 0)
  assert.ok(displays.every(item => item.replies() === 0), 'browser never writes automatic terminal replies')
  process.stdout.write(JSON.stringify({ ok: true, terminalId }) + '\n')
} finally {
  for (const client of clients) client.detach()
  for (const display of displays) display.display.dispose()
  await wire.close()
}

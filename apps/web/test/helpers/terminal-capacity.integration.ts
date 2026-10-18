/**
 * [INPUT]: 依赖真实 runtime、正式中转票据、既有会话及隔离的持续 SSE 服务。
 * [OUTPUT]: 验证满额候选超时、失败、连续替换和权限收缩后的流配额释放。
 * [POS]: 跨仓故障探针；直接构造终端帧以保留失联的旧附着，不替代正常客户端验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { runtimeTerminalTarget, parseTerminalCapabilities, parseTerminalFrame, type RuntimeEndpoint, type TerminalServerFrame, type TerminalState } from '@monkeyai/protocol'
import { Wire } from '../../../../packages/contract/src/wire.ts'

async function until(check: () => boolean | Promise<boolean>, label: string, timeout = 4000) {
  const deadline = Date.now() + timeout
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error('terminal capacity: ' + label)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
async function terminalSocket(endpoint: RuntimeEndpoint, candidate = false) {
  const target = runtimeTerminalTarget(endpoint, candidate)
  const socket = new WebSocket(target.url, target.protocols)
  let attached: Extract<TerminalServerFrame, { type: 'attached' }> | undefined
  let failure: Extract<TerminalServerFrame, { type: 'error' }> | undefined
  let replayed = false, ignoring = false
  socket.onmessage = event => {
    if (ignoring) return
    const frame = parseTerminalFrame(JSON.parse(String(event.data)))
    assert.ok(frame, 'valid terminal frame')
    if (frame.type === 'heartbeat') socket.send(JSON.stringify(frame))
    if (frame.type === 'attached') attached = frame
    if (frame.type === 'error') failure = frame
    if (frame.type === 'replay_end') replayed = true
    if (['output', 'size', 'exit', 'replay_end'].includes(frame.type)) socket.send(JSON.stringify({ type: 'ack', seq: (frame as { seq: number }).seq }))
  }
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve()
    socket.onerror = () => reject(new Error('terminal capacity: websocket upgrade failed'))
  })
  return {
    socket, get attached() { return attached }, get failure() { return failure }, get replayed() { return replayed },
    ignore() { ignoring = true },
    attach(state: TerminalState, viewId: string, viewGeneration: number) {
      socket.send(JSON.stringify({ type: 'attach', sessionId: state.sessionId, terminalId: state.terminalId, runtimeInstanceId: state.runtimeInstanceId, viewId, viewGeneration, afterSeq: 0, mode: 'control-if-free' }))
    },
  }
}

export async function terminalCapacityProbe(options: { host: Wire; endpoint: RuntimeEndpoint; sessionIds: string[]; restrict(): Promise<void>; renew(): Promise<RuntimeEndpoint> }) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    response.write('data: {"probe":true}\n\n')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const allSockets: Awaited<ReturnType<typeof terminalSocket>>[] = [], streams: Response[] = []
  const states: TerminalState[] = []
  let remote: Wire | undefined
  const newSocket = async (endpoint: RuntimeEndpoint, candidate = false) => {
    const result = await terminalSocket(endpoint, candidate); allSockets.push(result); return result
  }
  const openStreams = async (endpoint: RuntimeEndpoint) => {
    for (let index = 0; index < 7; index++) {
      const response = await fetch(new URL('cap/terminal-capacity/mcp', endpoint.httpBase), { headers: { Authorization: 'Bearer ' + endpoint.token } })
      assert.equal(response.status, 200, 'ordinary stream admitted')
      streams.push(response)
    }
    const extra = await fetch(new URL('cap/terminal-capacity/mcp', endpoint.httpBase), { headers: { Authorization: 'Bearer ' + endpoint.token } })
    await extra.body?.cancel()
    assert.equal(extra.status, 429, 'ordinary stream cannot use the reserved candidate slot')
  }
  try {
    await options.host.request('_monkeyai/capabilities/register', { manifest: {
      schema_version: 1, kind: 'capability', id: 'terminal-capacity', version: '1.0.0',
      provides: { mcp: [{ name: 'terminal-capacity', url: `http://127.0.0.1:${address.port}/mcp`, tools: ['probe'], remote_read: true }] },
    } })
    remote = await Wire.connect(options.endpoint)
    const initialized = await remote.request<{ agentCapabilities: { _meta?: { terminal?: unknown } } }>('initialize', { protocolVersion: 1, clientCapabilities: {} })
    const capability = parseTerminalCapabilities(initialized.agentCapabilities._meta?.terminal)
    assert.ok(capability)
    for (const sessionId of options.sessionIds) {
      const slot = await remote.request<TerminalState>('_monkeyai/terminal/get', { sessionId })
      await remote.request('_monkeyai/terminal/open', { sessionId, runtimeInstanceId: slot.runtimeInstanceId, expectedRevision: slot.slotRevision, terminalId: randomUUID(), cols: 80, rows: 24 })
      let state = slot
      await until(async () => { state = await remote!.request('_monkeyai/terminal/get', { sessionId }); return state.state === 'running' }, 'shell startup')
      states.push(state)
    }
    const views = Array.from({ length: 8 }, () => randomUUID())
    const regular: Awaited<ReturnType<typeof terminalSocket>>[] = []
    for (let index = 0; index < views.length; index++) {
      const socket = await newSocket(options.endpoint)
      socket.attach(states[index % states.length]!, views[index]!, 1)
      await until(() => socket.replayed, 'normal attachment')
      regular.push(socket)
    }
    await openStreams(options.endpoint)

    // 不发送 attach，保留名额仍必须在五秒握手期限后释放。
    const pending = await newSocket(options.endpoint, true)
    await remote.request('_monkeyai/terminal/list', {})
    await until(() => pending.socket.readyState === WebSocket.CLOSED, 'unattached candidate deadline', 7000)
    assert.ok(regular.every(item => item.socket.readyState === WebSocket.OPEN))

    const invalid = await newSocket(options.endpoint, true)
    invalid.attach(states[0]!, randomUUID(), 2)
    await until(() => invalid.socket.readyState === WebSocket.CLOSED, 'invalid candidate released')
    assert.equal(invalid.failure?.code, 'terminal_conflict')
    assert.ok(regular.every(item => item.socket.readyState === WebSocket.OPEN))

    let current = regular[0]!
    const started = Date.now()
    for (let generation = 2; generation <= 4; generation++) {
      current.ignore()
      const candidate = await newSocket(options.endpoint, true)
      candidate.attach(states[0]!, views[0]!, generation)
      await until(() => candidate.replayed && current.socket.readyState === WebSocket.CLOSED, 'candidate replacement')
      assert.equal(candidate.attached?.terminalId, states[0]!.terminalId)
      assert.notEqual(candidate.attached?.attachmentId, current.attached?.attachmentId)
      assert.equal(candidate.attached?.controller?.attachmentId, candidate.attached?.attachmentId, 'replacement retains input control')
      assert.ok(candidate.attached!.controlGeneration > current.attached!.controlGeneration)
      await remote.request('_monkeyai/terminal/list', {})
      current = candidate
    }
    assert.ok(Date.now() - started < 5000, 'replacements do not wait for the 45-second heartbeat timeout')

    await options.restrict()
    await until(() => allSockets.every(item => item.socket.readyState === WebSocket.CLOSED), 'revocation closes all terminal streams')
    for (const stream of streams.splice(0)) await stream.body?.cancel().catch(() => {})
    await remote.close(); remote = undefined

    const restored = await options.renew()
    for (let index = 0; index < 8; index++) {
      const socket = await newSocket(restored)
      socket.attach(states[index % states.length]!, randomUUID(), 1)
      await until(() => socket.replayed, 'regular quota after revocation')
    }
    await openStreams(restored)
    return { regularStreams: 15, replacements: 3, candidateTimeout: true, candidateRejected: true, revokedAndRefilled: true }
  } finally {
    for (const socket of allSockets) if (socket.socket.readyState === WebSocket.OPEN) socket.socket.close()
    for (const stream of streams) await stream.body?.cancel().catch(() => {})
    for (const state of states) await options.host.request('_monkeyai/terminal/close', { sessionId: state.sessionId, terminalId: state.terminalId, runtimeInstanceId: state.runtimeInstanceId }).catch(() => {})
    await remote?.close()
    await options.host.request('_monkeyai/capabilities/unregister', { id: 'terminal-capacity' }).catch(() => {})
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

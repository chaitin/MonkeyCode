import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as acp from '@agentclientprotocol/sdk'
import { runtimeAcpTarget, type SessionStateNotification } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { MODEL_ID, startRuntime, until } from '../test-helpers/runtime-harness.ts'
import { startHttpServer } from './server.ts'

// 页面实际用的传输层（apps/web），在 Node 自带的 WebSocket 上跑：真实握手、真实帧。
// 按路径动态加载：浏览器代码不进运行时的类型检查（两边的 lib 不同）
const pageTransport = new URL('../../../../apps/web/src/services/acp/websocket-stream.ts', import.meta.url).href
const { openWebSocket, webSocketStream } = (await import(pageTransport)) as {
  openWebSocket(target: { url: string; protocols: string[] }, signal: AbortSignal): Promise<WebSocket>
  webSocketStream(socket: WebSocket): acp.Stream
}

async function fixture(t: TestContext) {
  const harness = await startRuntime(t)
  const server = await startHttpServer({ origins: [], acp: (stream) => harness.runtime.app.connect(stream) })
  t.after(() => server.close())
  const received = { updates: [] as acp.SessionNotification[], states: [] as SessionStateNotification[], permissions: [] as acp.RequestPermissionRequest[] }
  const socket = await openWebSocket(runtimeAcpTarget({ httpBase: `http://127.0.0.1:${server.port}`, token: server.token }), new AbortController().signal)
  const connection = acp
    .client({ name: 'websocket-page' })
    .onNotification(acp.methods.client.session.update, ({ params }) => { received.updates.push(params) })
    .onNotification(M.sessionState.name, (p) => p as SessionStateNotification, ({ params }) => { received.states.push(params) })
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
      received.permissions.push(params)
      return { outcome: { outcome: 'selected' as const, optionId: 'allow' } }
    })
    .connect(webSocketStream(socket))
  t.after(() => connection.close())
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { _meta: { messageSnapshots: true } } })
  const { sessionId } = await connection.agent.request(acp.methods.agent.session.new, { cwd: harness.workspace, mcpServers: [], _meta: { model: MODEL_ID } })
  const prompt = (text: string) => connection.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text }] })
  return { harness, server, connection, received, sessionId, prompt }
}

test('a page connected over WebSocket streams replies and answers approvals on the same socket', { timeout: 30_000 }, async (t) => {
  const f = await fixture(t)
  assert.equal((await f.prompt('echo:你好，WebSocket')).stopReason, 'end_turn')
  const text = f.received.updates
    .map((u) => (u.update.sessionUpdate === 'agent_message_chunk' && u.update.content.type === 'text' ? u.update.content.text : ''))
    .join('')
  assert.equal(text, '你好，WebSocket')
  await until(() => f.received.states.some((s) => s.sessionId === f.sessionId && s.state.status === 'idle'), 'the idle state')

  assert.equal((await f.prompt('tool:Bash:listing')).stopReason, 'end_turn')
  assert.equal(f.received.permissions.length, 1)
  const tool = f.received.updates.filter((u) => u.update.sessionUpdate === 'tool_call_update').at(-1)!.update as { status?: string; rawOutput?: unknown }
  assert.equal(tool.status, 'completed')
  assert.equal(tool.rawOutput, 'listing')
})

test('closing the HTTP surface ends the page connection so the page can reconnect', { timeout: 30_000 }, async (t) => {
  const f = await fixture(t)
  const turn = f.prompt('hang')
  await until(() => f.received.states.some((s) => s.sessionId === f.sessionId && s.state.status === 'running'), 'the running state')
  await f.server.close()
  await f.connection.closed
  await assert.rejects(turn)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { Runtime } from '../runtime.ts'
import type { Engine, EngineAnswer } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'

// 客户端断线重连：运行中的审批不能因为发起连接消失而被静默拒绝。

async function until(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 60))

async function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-reconnect-'))
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      version: 'v1',
      model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
      models: [{ id: 'model', model: 'wire-model', display_name: 'Model', protocol: 'anthropic', ownership_type: 'user', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 2000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }],
    }),
  )
  const config = new ConfigSync({
    api: new AgentApi('https://server.invalid', async () => 'access-secret'),
    userId: 'owner',
    deviceName: 'test',
    keys: { get: () => ({ id: 'key', api_key: 'gateway-secret', key_prefix: 'prefix', scopes: [], expires_at: null }), set: async () => {} },
  })
  await config.refresh()
  const permissions: unknown[][] = []
  const answers: unknown[][] = []
  const emitter = new EventEmitter()
  const engine = Object.assign(emitter, {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => ({ name: 'test', version: '1', protocolVersion: '1', capabilities: [] }),
    stop: async () => {},
    createSession: async () => ({ sessionId: 'session', model: 'wire-model' }),
    destroySession: async () => {},
    listExperts: async () => [],
    sendMessage: async () => {},
    cancel: async () => ({ stopped: true }),
    respondPermission: async (...args: unknown[]) => {
      permissions.push(args)
    },
    respondQuestion: async (...args: unknown[]) => {
      answers.push(args)
    },
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: root, local: new LocalConfig(root, Buffer.alloc(32, 1)), configSync: config })
  t.after(async () => {
    await runtime.shutdown()
    rmSync(root, { recursive: true, force: true })
  })
  const client = (name: string, handlers: { permission?: () => Promise<acp.RequestPermissionResponse>; question?: () => Promise<{ answers?: EngineAnswer[]; cancelled?: boolean }> }) => {
    const received: { permissions: unknown[]; questions: unknown[]; updates: acp.SessionNotification[] } = { permissions: [], questions: [], updates: [] }
    const connection = acp
      .client({ name })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        received.updates.push(params)
      })
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
        received.permissions.push(params)
        return handlers.permission?.() ?? Promise.resolve({ outcome: { outcome: 'selected' as const, optionId: 'allow' } })
      })
      .onRequest(
        '_monkeyai/session/question',
        (p) => p as object,
        ({ params }) => {
          received.questions.push(params)
          return handlers.question?.() ?? Promise.resolve({ answers: [] })
        },
      )
      .connect(runtime.app)
    t.after(() => connection.close())
    return { connection, received, agent: connection.agent, init: () => connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} }) }
  }
  return { root, workspace, runtime, engine, emitter, permissions, answers, client }
}

const hang = <T,>() => new Promise<T>(() => {})

test('a permission left unanswered by a disconnected client is re-delivered to the next client that opens the session', async (t) => {
  const f = await fixture(t)
  const a = f.client('ui-a', { permission: () => hang() })
  await a.init()
  await a.agent.request(acp.methods.agent.session.new, { cwd: f.workspace, mcpServers: [] })
  // 轮次进行中：审批本来会优先发给发起轮次的连接
  void a.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Work' }] }).catch(() => {})
  await settle()
  f.emitter.emit('permission', { sessionId: 'session', requestId: 'permission-1', toolCallId: 'tool', tool: 'Write', input: { file_path: '/workspace/file' } })
  await until(() => a.received.permissions.length === 1, 'client A to receive the permission')
  a.connection.close()

  const b = f.client('ui-b', { permission: async () => ({ outcome: { outcome: 'selected' as const, optionId: 'allow_always' } }) })
  await b.init()
  await b.agent.request('_monkeyai/session/messages', { sessionId: 'session' })
  await until(() => b.received.permissions.length === 1, 'client B to receive the same permission')
  assert.equal((b.received.permissions[0] as { toolCall: { toolCallId: string } }).toolCall.toolCallId, 'tool')
  await until(() => f.permissions.length === 1, 'the engine to receive the answer')
  assert.deepEqual(f.permissions, [['permission-1', true, true]])

  // 后续的会话更新也改投新连接，而不是已经消失的发起方
  f.emitter.emit('event', { session_id: 'session', type: 'model_delta', data: { text: 'after reconnect' } })
  await until(() => b.received.updates.some((u) => u.update.sessionUpdate === 'agent_message_chunk'), 'client B to receive live updates')
})

test('questions wait in the queue while no client is connected and are neither dropped nor auto-declined', async (t) => {
  const f = await fixture(t)
  const a = f.client('ui-a', {})
  await a.init()
  await a.agent.request(acp.methods.agent.session.new, { cwd: f.workspace, mcpServers: [] })
  a.connection.close()
  await settle()
  f.emitter.emit('question', { sessionId: 'session', requestId: 'question-1', questions: [{ header: 'choice', question: 'Which?', options: [{ label: 'A' }], multiSelect: false }] })
  await settle()
  assert.deepEqual(f.answers, [], 'no client means no answer, not a cancellation')

  const b = f.client('ui-b', { question: async () => ({ answers: [{ header: 'choice', question: 'Which?', selected: ['A'] }] }) })
  await b.init()
  await b.agent.request(acp.methods.agent.session.load, { sessionId: 'session', cwd: f.workspace, mcpServers: [] })
  await until(() => f.answers.length === 1, 'the engine to receive the answer')
  assert.deepEqual(f.answers[0], ['question-1', [{ header: 'choice', question: 'Which?', selected: ['A'] }]])
})

test('requests cancelled by the engine leave the queue and are not delivered to later clients; closing the session declines the rest', async (t) => {
  const f = await fixture(t)
  const a = f.client('ui-a', {})
  await a.init()
  await a.agent.request(acp.methods.agent.session.new, { cwd: f.workspace, mcpServers: [] })
  a.connection.close()
  await settle()
  f.emitter.emit('permission', { sessionId: 'session', requestId: 'stale', toolCallId: 'stale-tool', tool: 'Bash', input: { command: 'ls' } })
  f.emitter.emit('requestCancelled', { sessionId: 'session', requestId: 'stale', reason: 'timeout' })
  f.emitter.emit('permission', { sessionId: 'session', requestId: 'open', toolCallId: 'open-tool', tool: 'Bash', input: { command: 'pwd' } })
  await settle()

  const b = f.client('ui-b', { permission: () => hang() })
  await b.init()
  await b.agent.request('_monkeyai/session/messages', { sessionId: 'session' })
  await until(() => b.received.permissions.length === 1, 'client B to receive the open permission')
  assert.deepEqual(b.received.permissions.map((p) => (p as { toolCall: { toolCallId: string } }).toolCall.toolCallId), ['open-tool'])

  await b.agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  assert.deepEqual(f.permissions, [['open', false]], 'closing the session answers the engine so it does not hang')
})

test('each request context shares its connection identity with the connect-time context', async (t) => {
  // 运行时用 SDK 的连接上下文区分连接；SDK 升级改了这个内部结构时这里会先失败。
  const f = await fixture(t)
  const seen: unknown[] = []
  const app = acp.agent({ name: 'probe' }).onConnect((conn) => {
    seen.push((conn.client as unknown as { connectionContext?: unknown }).connectionContext)
  })
  app.onRequest(acp.methods.agent.initialize, ({ client }) => {
    seen.push((client as unknown as { connectionContext?: unknown }).connectionContext)
    return { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {}, agentInfo: { name: 'probe', version: '0' } }
  })
  const connection = acp.client({ name: 'probe-client' }).connect(app)
  t.after(() => connection.close())
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  assert.equal(seen.length, 2)
  assert.ok(seen[0] !== undefined && seen[0] === seen[1])
  void f
})

test('shutdown stays within its budget when the engine stops answering session requests', async (t) => {
  const f = await fixture(t)
  const a = f.client('ui-a', {})
  await a.init()
  await a.agent.request(acp.methods.agent.session.new, { cwd: f.workspace, mcpServers: [] })
  f.engine.destroySession = () => new Promise(() => {})
  const started = Date.now()
  await f.runtime.shutdown()
  const elapsed = Date.now() - started
  assert.ok(elapsed >= 2000 && elapsed < 4500, `shutdown took ${elapsed}ms`)
  // 让 fixture 的清理再次关停时不再等待
  f.engine.destroySession = async () => {}
})

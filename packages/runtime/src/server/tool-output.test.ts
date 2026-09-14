import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { SessionHistoryPage, ToolOutputResponse } from '@monkeyai/protocol'
import { TOOL_OUTPUT_PREVIEW_CHARS } from '@monkeyai/protocol/sessions'
import { MONKEYAI_METHODS } from '@monkeyai/protocol/methods'
import { Runtime } from '../runtime.ts'
import type { Engine } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'

// 工具输出只把头部送给客户端：实时更新与历史分页都截到上限并带标记，磁盘记录不截断，全文按需读取。

async function until(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('oversized tool output is previewed in updates and pages while tool_output returns the full text', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-tool-output-'))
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
  const emitter = new EventEmitter()
  let rpcId = 0
  const raw = (method: string, params: Record<string, unknown>) =>
    emitter.emit('message', { sessionId: 'session', direction: 'in', message: { jsonrpc: '2.0', method, params } })
  const call = (method: string, params: Record<string, unknown>, result: unknown = {}) => {
    const id = ++rpcId
    emitter.emit('message', { sessionId: 'session', direction: 'out', message: { jsonrpc: '2.0', id, method, params } })
    emitter.emit('message', { sessionId: 'session', direction: 'in', requestMethod: method, message: { jsonrpc: '2.0', id, result } })
  }
  let sent = false
  const engine = Object.assign(emitter, {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => ({ name: 'test', version: '1', protocolVersion: '1', capabilities: [] }),
    stop: async () => {},
    createSession: async () => ({ sessionId: 'session', model: 'wire-model' }),
    destroySession: async () => {},
    listExperts: async () => [],
    sendMessage: async (sessionId: string, message: string) => {
      call('session/sendMessage', { session_id: sessionId, message })
      sent = true
    },
    cancel: async () => ({ stopped: true }),
    respondPermission: async () => {},
    respondQuestion: async () => {},
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: root, local: new LocalConfig(root, Buffer.alloc(32, 1)), configSync: config })
  const updates: acp.SessionNotification[] = []
  const connection = acp
    .client({ name: 'test-ui' })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      updates.push(params)
    })
    .connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(root, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  await connection.agent.request(acp.methods.agent.session.new, { cwd: workspace, mcpServers: [] })

  const prompt = connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'list everything' }] })
  await until(() => sent, 'prompt to reach the engine')
  const event = (type: string, data: object, tool_call_id: string) => {
    const params = { session_id: 'session', type, data, tool_call_id }
    raw('event/stream', params)
    emitter.emit('event', params)
  }
  const full = 'x'.repeat(TOOL_OUTPUT_PREVIEW_CHARS * 2 + 17)
  event('tool_call', { id: 'tool-1', name: 'Bash', input: { command: 'ls -R' } }, 'tool-1')
  event('tool_result', { content: full, is_error: false }, 'tool-1')
  emitter.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt

  // 实时更新：正文与 rawOutput 都是头部，_meta 带截断标记和完整长度
  const update = updates.find((u) => u.update.sessionUpdate === 'tool_call_update' && (u.update as { toolCallId?: string }).toolCallId === 'tool-1')!
  assert.ok(update, 'tool_call_update was delivered')
  const delivered = update.update as { rawOutput?: string; content?: { content: { text?: string } }[] }
  assert.equal(delivered.rawOutput?.length, TOOL_OUTPUT_PREVIEW_CHARS)
  assert.equal(delivered.content?.[0]?.content.text?.length, TOOL_OUTPUT_PREVIEW_CHARS)
  assert.equal(update._meta?.outputTruncated, true)
  assert.equal(update._meta?.outputLength, full.length)

  // 历史分页：同样只有头部并带标记
  const page = await connection.agent.request<SessionHistoryPage>(MONKEYAI_METHODS.sessionMessages.name, { sessionId: 'session' })
  const stored = page.toolCalls['tool-1']
  assert.equal(stored.output?.length, TOOL_OUTPUT_PREVIEW_CHARS)
  assert.equal(stored.outputTruncated, true)
  assert.equal(stored.outputLength, full.length)

  // 全文按需读取；磁盘上的 replay 保留完整内容
  const whole = await connection.agent.request<ToolOutputResponse>(MONKEYAI_METHODS.sessionToolOutput.name, { sessionId: 'session', toolCallId: 'tool-1' })
  assert.equal(whole.length, full.length)
  assert.equal(whole.output, full)
  assert.ok(readFileSync(join(root, 'runtime', 'sessions', 'session', 'replay.jsonl'), 'utf8').includes(full))
  await assert.rejects(connection.agent.request(MONKEYAI_METHODS.sessionToolOutput.name, { sessionId: 'session', toolCallId: 'missing' }), (error: { code?: number }) => error.code === -32002)

  // 短输出原样送出，不带标记
  const short = updates.filter((u) => u.update.sessionUpdate === 'tool_call_update')
  assert.equal(short.length, 1)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import type { SessionQueueRequest, SessionQueueResponse, SessionHistoryPage } from '@monkeyai/protocol'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import { Runtime } from '../runtime.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'

const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : process.platform
const binary = fileURLToPath(new URL('../../../../apps/desktop/resources/bin/' + platform + '-' + process.arch + '/ohmyagent' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url))
const until = async (check: () => boolean | Promise<boolean>) => {
  const deadline = Date.now() + 10_000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the real engine')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('real engine queues one turn at a time, steers at the model boundary, and pauses on stop', { timeout: 40000 }, async t => {
  assert.ok(existsSync(binary), 'Build the bundled engine before queue integration tests')
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-queue-integration-'))
  const requests: { messages: { role: string; content: unknown }[] }[] = []
  const responses: ServerResponse[] = []
  let baseUrl = ''
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/chat/completions') {
      let text = ''
      for await (const chunk of request) text += chunk
      const body = JSON.parse(text)
      if (!body.stream) { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Queue check' } }] })); return }
      // 标题摘要也使用流式模型调用，但不带主会话的工具目录。
      if (!body.tools?.length) {
        response.setHeader('content-type', 'text/event-stream')
        response.end('data: ' + JSON.stringify({ id: 'title', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'Queue check' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
        return
      }
      requests.push(body)
      responses.push(response)
      return
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ version: '1', model_gateway: { base_url: baseUrl + '/v1', authentication: 'api_key' }, models: [{ id: 'queue-model', model: 'queue-model', display_name: 'Queue model', protocol: 'openai_chat_completions', ownership_type: 'system', user: { id: '', name: 'Owner' }, context_window_tokens: 32000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }] }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  const config = new ConfigSync({ api: new AgentApi(baseUrl, async () => 'test-access'), userId: 'test', deviceName: 'queue-test', keys: { get: () => ({ id: 'key', api_key: 'test-key', key_prefix: 'test', scopes: [], expires_at: null }), set: async () => {} } })
  const engine = new OhmyagentEngine({ bin: binary, profileDir: profile })
  const logs: string[] = []
  const runtime = new Runtime({ profileDir: profile, engine, local: new LocalConfig(profile, Buffer.alloc(32)), configSync: config, log: line => logs.push(line) })
  const connection = acp.client({ name: 'queue-test' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(profile, { recursive: true, force: true })
  })
  await config.refresh()
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const { sessionId } = await connection.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [] })
  const queue = (action: Omit<SessionQueueRequest, 'sessionId'> & Record<string, unknown>) => connection.agent.request<SessionQueueResponse>('_monkeyai/session/queue', { sessionId, ...action })
  const state = async () => (await queue({ action: 'get' })).queue
  const finishModel = (index: number, text: string) => {
    const response = responses[index]
    if (response.destroyed) return
    response.setHeader('content-type', 'text/event-stream')
    for (const delta of [{ role: 'assistant', content: text }, {}]) response.write('data: ' + JSON.stringify({ id: 'queue-' + index, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: 'content' in delta ? null : 'stop' }] }) + '\n\n')
    response.end('data: [DONE]\n\n')
  }
  await queue({ action: 'add', id: 'a', text: 'QUEUE_A' })
  await until(() => requests.length >= 1).catch(async error => { throw new Error(JSON.stringify({ queue: await state(), logs: logs.slice(-15) }), { cause: error }) })
  await until(async () => !(await state()).submittingId)
  await queue({ action: 'add', id: 'b', text: 'QUEUE_B' })
  await queue({ action: 'beginEdit', id: 'b', editId: 'editing-b' })
  await queue({ action: 'add', id: 'c', text: 'QUEUE_C_STEER' })
  assert.equal(requests.length, 1)
  await queue({ action: 'sendNow', id: 'c' })
  assert.deepEqual((await state()).messages.map(message => message.id), ['b', 'c'])
  assert.equal((await state()).messages[1].steer?.state, 'pending')
  assert.equal(requests.length, 1, 'steer must wait for the current model call')
  finishModel(0, 'First answer')
  await until(() => requests.length === 2)
  assert.match(JSON.stringify(requests[1].messages), /QUEUE_C_STEER/)
  assert.doesNotMatch(JSON.stringify(requests[1].messages), /QUEUE_B/)
  assert.deepEqual((await state()).messages.map(message => message.id), ['b'])
  const steered = (await connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })).messages.find(message => message.origin?.type === 'steer')
  assert.equal(steered?.origin?.type === 'steer' && steered.origin.state, 'applied')
  assert.ok(steered?.origin?.type === 'steer' && steered.origin.appliedAt)
  finishModel(1, 'Steered answer')
  await until(async () => (await connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })).session.status === 'idle')
  assert.equal(requests.length, 2, 'the queue must wait for the editing head')
  assert.deepEqual((await state()).editingIds, ['b'])
  await queue({ action: 'update', id: 'b', editId: 'editing-b', text: 'QUEUE_B_EDITED' })
  await until(() => requests.length === 3)
  assert.match(JSON.stringify(requests[2].messages.at(-1)), /QUEUE_B_EDITED/)
  await queue({ action: 'add', id: 'd', text: 'QUEUE_D' })
  await connection.agent.notify(acp.methods.agent.session.cancel, { sessionId })
  await until(async () => (await state()).paused)
  assert.deepEqual((await state()).messages.map(message => message.id), ['d'])
  assert.equal(requests.length, 3)
  await queue({ action: 'add', id: 'after-stop', text: 'QUEUE_AFTER_STOP', sendIfIdle: true })
  await until(() => requests.length === 4)
  await until(async () => !(await state()).submittingId)
  assert.match(JSON.stringify(requests[3].messages.at(-1)), /QUEUE_AFTER_STOP/)
  assert.doesNotMatch(JSON.stringify(requests[3].messages), /QUEUE_D/)
  assert.deepEqual((await state()).messages.map(message => message.id), ['d'])
  assert.equal((await state()).paused, true)
  finishModel(3, 'Answer to the new request')
  await until(async () => (await connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })).session.status === 'idle')
  assert.deepEqual((await state()).messages.map(message => message.id), ['d'])
  await queue({ action: 'resume' })
  await until(() => requests.length === 5)
  finishModel(4, 'Final answer')
  await until(async () => {
    const page = await connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })
    return page.session.status === 'idle'
  })
  const page = await connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })
  assert.deepEqual(page.messages.filter(message => message.role === 'user').map(message => message.parts.filter(part => part.type === 'text').map(part => part.text).join('')), ['QUEUE_A', 'QUEUE_C_STEER', 'QUEUE_B_EDITED', 'QUEUE_AFTER_STOP', 'QUEUE_D'])
  assert.deepEqual((await state()).messages, [])
})

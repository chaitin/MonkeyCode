/**
 * [INPUT]: 依赖真实回环 HTTP 服务和可控 JSON/二进制处理器。
 * [OUTPUT]: 验证二进制须显式启用、独立块上限、原字节、鉴权和中断隔离。
 * [POS]: 共用 MCP 基础设施回归，防止上传优化改变其他服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { request } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { UiMcpEndpoint, startLoopbackMcp } from './mcp.ts'

test('binary routes are opt-in with independent limits and the same authentication as MCP', async t => {
  const bodies: Buffer[] = [], json: unknown[] = []
  const route = async (_req: unknown, res: import('node:http').ServerResponse, body: unknown) => { json.push(body); res.writeHead(200).end('json') }
  const server = await startLoopbackMcp({ name: 'test', authenticate: token => token === 'secret', maxBodyBytes: 8,
    routes: { '/ui': route, '/agent': route },
    binaryRoutes: { '/ui': { maxBodyBytes: 64, handle: async (_req, res, body) => { bodies.push(body); res.writeHead(200).end('binary') } } },
  })
  t.after(() => server.close())
  const send = (path: string, body: Uint8Array<ArrayBuffer> | string, headers = {}) => fetch(server.url(path), { method: 'POST', headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/octet-stream', ...headers }, body })
  const bytes = Buffer.from(Array.from({ length: 64 }, (_, i) => i * 4))
  const response = await send('/ui', bytes)
  assert.equal(response.status, 200); assert.equal(await response.text(), 'binary')
  assert.deepEqual(bodies, [bytes])
  for (const [path, body, headers, status] of [
    ['/ui', Buffer.alloc(65), {}, 413],
    ['/agent', Buffer.from([0xff]), {}, 400],
    ['/ui', bytes, { Authorization: 'Bearer wrong' }, 401],
    ['/ui', bytes, { Origin: 'app://monkeyai' }, 403],
    ['/ui', '{"n":10}', { 'Content-Type': 'application/json' }, 200],
    ['/ui', '{"n":100}', { 'Content-Type': 'application/json' }, 413],
  ] as const) {
    const result = await send(path, body, headers)
    assert.equal(result.status, status); await result.arrayBuffer()
  }
  assert.deepEqual(json, [{ n: 10 }])
  assert.equal(bodies.length, 1)
})

test('an interrupted binary body never reaches its commit handler', async t => {
  let called = false
  const server = await startLoopbackMcp({ name: 'test', authenticate: () => true,
    routes: { '/ui': async (_req, res) => { res.end('{}') } },
    binaryRoutes: { '/ui': { maxBodyBytes: 64, handle: async (_req, res) => { called = true; res.end('{}') } } },
  })
  t.after(() => server.close())
  await new Promise<void>(resolve => {
    const req = request(server.url('/ui'), { method: 'POST', headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/octet-stream', 'Content-Length': '64' } })
    req.on('error', () => resolve())
    req.on('close', () => resolve())
    req.write(Buffer.alloc(5), () => req.destroy())
  })
  const response = await fetch(server.url('/ui'), { method: 'POST', headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(response.status, 200); await response.text()
  assert.equal(called, false)
})

test('task-owned stateless commands accept one JSON call with trusted operation metadata', async t => {
  const { statelessMcp, structuredResult } = await import('./mcp.ts')
  let calls = 0
  const server = await startLoopbackMcp({ name: 'command-test', authenticate: token => token === 'secret', routes: {
    '/write': statelessMcp({ name: 'write', version: '1', tools: [{ name: 'apply', inputSchema: { type: 'object' } }], call: async (_name, args, context) => {
      calls++
      assert.deepEqual(context.meta?.monkeyaiOperation, { operationId: 'operation', sessionId: 'session' })
      assert.equal(args.sessionId, 'session')
      return structuredResult({ value: { applied: true } })
    } }),
  } })
  t.after(() => server.close())
  const response = await fetch(server.url('/write'), { method: 'POST', headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-03-26' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'operation', method: 'tools/call', params: { name: 'apply', arguments: { sessionId: 'session' }, _meta: { monkeyaiOperation: { operationId: 'operation', sessionId: 'session' } } } }) })
  const result = await response.json()
  assert.equal(response.status, 200)
  assert.equal(result.id, 'operation')
  assert.equal(result.result.structuredContent.result.value.applied, true)
  assert.equal(calls, 1)
})


test('local UI keeps lifecycle broadcasts while remote UI receives only observed sessions', async t => {
  const ui = new UiMcpEndpoint({ name: 'test', version: '1', tools: [{ name: 'read', inputSchema: { type: 'object' } }], call: async () => ({ content: [] }) })
  const server = await startLoopbackMcp({ name: 'test', authenticate: () => true, routes: { '/ui': ui.route } })
  const local = new Client({ name: 'local', version: '1' }), remote = new Client({ name: 'remote', version: '1' })
  t.after(async () => { await Promise.all([local.close(), remote.close()]); await ui.close(); await server.close() })
  const localSessions: unknown[] = [], remoteSessions: unknown[] = []
  local.fallbackNotificationHandler = async message => { localSessions.push(message.params?.sessionId) }
  remote.fallbackNotificationHandler = async message => { remoteSessions.push(message.params?.sessionId) }
  await local.connect(new StreamableHTTPClientTransport(new URL(server.url('/ui')), { requestInit: { headers: { Authorization: 'Bearer secret' } } }))
  await remote.connect(new StreamableHTTPClientTransport(new URL(server.url('/ui')), { requestInit: { headers: { Authorization: 'Bearer secret', 'X-MonkeyAI-Remote': '1' } } }))
  await remote.callTool({ name: 'read', arguments: { sessionId: 'observed' } })
  await local.callTool({ name: 'read', arguments: { sessionId: 'previous' } })
  const until = async (check: () => boolean) => { for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(check()) }
  ui.notify('notifications/ui/changed', { sessionId: 'observed' })
  await until(() => localSessions.length === 1 && remoteSessions.length === 1)
  ui.notify('notifications/ui/changed', { sessionId: 'new-session' })
  await until(() => localSessions.length === 2)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.deepEqual(localSessions, ['observed', 'new-session'])
  assert.deepEqual(remoteSessions, ['observed'])
})

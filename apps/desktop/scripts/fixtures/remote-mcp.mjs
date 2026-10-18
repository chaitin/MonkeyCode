/**
 * [INPUT]: 依赖真实 MCP SDK、能力工具包与 Go 测试提供的远程入口。
 * [OUTPUT]: 验证初始化、工具调用、通知和会话终止的完整交互。
 * [POS]: 远程 MCP 互通夹具；提供方和控制端使用独立凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { UiMcpEndpoint, startLoopbackMcp, structuredResult } from '../../../../packages/capability-kit/src/mcp.ts'

const bearer = 'provider-credential-for-mcp-test'
const endpoint = new UiMcpEndpoint({ name: 'reader', version: '1', tools: [{ name: 'read', inputSchema: { type: 'object', properties: { session_id: { type: 'string' } }, required: ['session_id'] } }], call: async (_name, args) => structuredResult({ source: 'target', session: args.session_id }) })
const received = []
const provider = await startLoopbackMcp({ name: 'reader', authenticate: token => token === bearer, routes: { '/mcp': async (req, res, body) => {
  received.push(req.headers)
  return endpoint.handle(req, res, body)
} } })
const lines = createInterface({ input: process.stdin })
process.stdout.write(JSON.stringify({ url: provider.url('/mcp'), bearer }) + '\n')
const [line] = await Promise.race([
  new Promise(resolve => lines.once('line', line => resolve([line]))),
  new Promise((_, reject) => setTimeout(() => reject(new Error('missing remote configuration')), 15000).unref()),
])
lines.close()
const { url } = JSON.parse(line)
const client = new Client({ name: 'remote-reader', version: '1' })
const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: 'Bearer controller-ticket' } } })
let notified
const notification = new Promise(resolve => { notified = resolve })
client.fallbackNotificationHandler = async message => { if (message.method === 'notifications/test') notified() }
try {
  await client.connect(transport)
  const result = await client.callTool({ name: 'read', arguments: { session_id: 'session' } })
  assert.deepEqual(result.structuredContent, { result: { source: 'target', session: 'session' } })
  const alias = transport.sessionId
  assert.ok(alias)
  assert.ok(received.some(headers => headers['mcp-session-id']))
  assert.ok(received.every(headers => headers.authorization === `Bearer ${bearer}` && headers['mcp-session-id'] !== alias))
  const repeat = setInterval(() => endpoint.notify('notifications/test', {}), 20)
  try {
    await Promise.race([notification, new Promise((_, reject) => setTimeout(() => reject(new Error('SSE notification missing')), 5000).unref())])
  } finally { clearInterval(repeat) }
  await transport.terminateSession()
  // 普通断线没有 DELETE；反复重连仍必须能读取，空闲映射不能挤满代理。
  for (let i = 0; i < 70; i++) {
    const reconnecting = new Client({ name: 'reconnecting-reader', version: '1' })
    const channel = new StreamableHTTPClientTransport(new URL(url))
    try {
      await reconnecting.connect(channel)
      const result = await reconnecting.callTool({ name: 'read', arguments: { session_id: 'session' } })
      assert.equal(result.structuredContent.result.source, 'target')
    } finally { await reconnecting.close() }
  }
  process.stdout.write(JSON.stringify({ ok: true }) + '\n')
} finally {
  await client.close()
  await endpoint.close()
  await provider.close()
}

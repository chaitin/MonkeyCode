import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { LocalMcpTestResult } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import type { Engine } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { probeMcpServer, redactSecrets, secretValues, validateProbeTarget } from './mcp-probe.ts'

const FIXTURE = fileURLToPath(new URL('../test-helpers/fake-mcp-server.ts', import.meta.url))
const TOKEN = 'sk-fixture-secret-9f8e7d'
/** 测试不去起登录 shell：PATH 就用当前的 */
const options = { pathOf: async () => process.env.PATH ?? '' }
const stdio = (env: Record<string, string> = {}) => ({ name: 'fixture', transport: 'stdio' as const, command: process.execPath, args: [FIXTURE], env })

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const pidOf = (result: LocalMcpTestResult): number => Number(/fake-mcp pid (\d+)/.exec(result.stderr ?? '')?.[1])
async function waitFor(check: () => boolean, ms = 8_000): Promise<void> {
  const until = Date.now() + ms
  while (!check() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 25))
  assert.ok(check(), 'condition not met in time')
}

/** 最小的 streamable HTTP MCP 服务端：POST 直接回 JSON，GET/DELETE 405；记录收到的请求头 */
function httpFixture(t: { after(fn: () => Promise<void> | void): void }, expectToken: string | null): Promise<{ url: string; headers: Record<string, string | undefined>[]; server: Server }> {
  const headers: Record<string, string | undefined>[] = []
  const server = createServer((request, response) => {
    if (request.method !== 'POST') return response.writeHead(405).end()
    let body = ''
    request.on('data', (chunk: Buffer) => { body += chunk })
    request.on('end', () => {
      headers.push({ authorization: request.headers.authorization, 'x-team': request.headers['x-team'] as string | undefined })
      if (expectToken && request.headers.authorization !== 'Bearer ' + expectToken) return response.writeHead(401, { 'content-type': 'text/plain' }).end(`rejected credential ${request.headers.authorization ?? 'nothing'}`)
      const message = JSON.parse(body) as { id?: number; method: string; params?: { protocolVersion?: string; cursor?: string } }
      if (message.id === undefined) return response.writeHead(202).end()
      const result = message.method === 'initialize'
        ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'http-fixture', version: '2.0.0' } }
        : message.method === 'tools/list'
          ? { tools: [{ name: 'search', description: 'Search documents', inputSchema: { type: 'object' } }] }
          : null
      if (!result) return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }))
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    })
  })
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const address = server.address() as { port: number }
    resolve({ url: `http://127.0.0.1:${address.port}/mcp`, headers, server })
  }))
}

test('stdio probe lists every page of tools, passes configured env, strips runtime secrets and reports the server', async () => {
  const result = await probeMcpServer(stdio({ FAKE_MCP_TOOL: 'configured' }), { ...options, baseEnv: { ...process.env, MONKEYAI_DATA_KEY: 'must-not-leak', MONKEYAI_ACCESS_TOKEN: 'nor-this' } })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(result.tools.map((tool) => tool.name), ['read_file', 'env_configured', 'secret_stripped'])
  assert.equal(result.tools[0].description, 'Read a file')
  assert.deepEqual(result.server, { name: 'fake-mcp', version: '1.2.3' })
  assert.match(result.stderr ?? '', /fake-mcp pid \d+/)
  assert.ok(result.durationMs >= 0)
  await waitFor(() => !alive(pidOf(result)))
})

test('a missing command is reported as command_not_found', async () => {
  const result = await probeMcpServer({ name: 'missing', transport: 'stdio', command: 'monkeyai-no-such-command-xyz' }, options)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'command_not_found')
  assert.match(result.error ?? '', /ENOENT/)
})

test('a server that exits before the handshake is process_exited and its stderr is kept with secrets redacted', async () => {
  const result = await probeMcpServer(stdio({ FAKE_MCP_MODE: 'crash', FAKE_MCP_TOKEN: TOKEN }), options)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'process_exited')
  assert.match(result.stderr ?? '', /boom token=\[REDACTED\]/)
  assert.doesNotMatch(JSON.stringify(result), new RegExp(TOKEN))
})

test('JSON-RPC errors from the server are surfaced with configured secrets redacted', async () => {
  const result = await probeMcpServer(stdio({ FAKE_MCP_MODE: 'error', FAKE_MCP_TOKEN: TOKEN }), options)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unknown')
  assert.match(result.error ?? '', /rejected token=\[REDACTED\]/)
  assert.doesNotMatch(JSON.stringify(result), new RegExp(TOKEN))
})

test('a silent server times out and its process is killed afterwards', async () => {
  const result = await probeMcpServer(stdio({ FAKE_MCP_MODE: 'hang' }), { ...options, timeoutMs: 400 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'timeout')
  assert.ok(result.durationMs >= 400 && result.durationMs < 5_000, String(result.durationMs))
  await waitFor(() => !alive(pidOf(result)))
})

test('an external abort ends the probe and kills the process', async () => {
  const controller = new AbortController()
  const pending = probeMcpServer(stdio({ FAKE_MCP_MODE: 'hang' }), { ...options, signal: controller.signal })
  await new Promise((resolve) => setTimeout(resolve, 300))
  controller.abort(new Error('runtime is shutting down'))
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.error, 'runtime is shutting down')
  await waitFor(() => !alive(pidOf(result)))
})

test('streamable HTTP probe sends configured headers and lists tools', async (t) => {
  const fixture = await httpFixture(t, TOKEN)
  const result = await probeMcpServer({ name: 'remote', transport: 'streamable-http', url: fixture.url, headers: { Authorization: 'Bearer ' + TOKEN, 'X-Team': 'docs' } }, options)
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(result.tools, [{ name: 'search', description: 'Search documents' }])
  assert.deepEqual(result.server, { name: 'http-fixture', version: '2.0.0' })
  assert.equal(fixture.headers[0]?.authorization, 'Bearer ' + TOKEN)
  assert.equal(fixture.headers[0]?.['x-team'], 'docs')
})

test('a 401 is unauthorized and the credential that was sent never appears in the result', async (t) => {
  const fixture = await httpFixture(t, TOKEN)
  const wrong = 'wrong-' + TOKEN
  const result = await probeMcpServer({ name: 'remote', transport: 'streamable-http', url: fixture.url, headers: { Authorization: 'Bearer ' + wrong } }, options)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unauthorized')
  // 服务端把收到的请求头原样写进了响应正文：状态码要在，凭据不能在
  assert.match(result.error ?? '', /^HTTP 401: .*rejected credential \[REDACTED\]/)
  assert.doesNotMatch(JSON.stringify(result), new RegExp(wrong))
})

test('a closed port is connection_refused', async (t) => {
  const fixture = await httpFixture(t, null)
  await new Promise<void>((resolve) => fixture.server.close(() => resolve()))
  const result = await probeMcpServer({ name: 'remote', transport: 'streamable-http', url: fixture.url }, options)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'connection_refused')
})

test('invalid targets are rejected before anything is spawned or fetched', () => {
  assert.throws(() => validateProbeTarget({ name: 'bad name', transport: 'stdio', command: 'x' }), /MCP names/)
  assert.throws(() => validateProbeTarget({ name: 'a__b', transport: 'stdio', command: 'x' }), /MCP names/)
  assert.throws(() => validateProbeTarget({ name: 'svc', transport: 'stdio', command: '  ' }), /requires a command/)
  assert.throws(() => validateProbeTarget({ name: 'svc', transport: 'streamable-http', url: 'ftp://x' }), /valid HTTP URL/)
  assert.throws(() => validateProbeTarget({ name: 'svc', transport: 'streamable-http', url: 'https://user:pw@host/mcp' }), /embedded credentials/)
  assert.throws(() => validateProbeTarget({ name: 'svc', transport: 'sse' as 'stdio', url: 'https://host' }), /invalid transport/)
  validateProbeTarget({ name: 'svc', transport: 'streamable-http', url: 'https://host/mcp?key=1' })
})

test('secret values cover env, headers, bearer tokens and URL query values, longest first, ignoring tiny values', () => {
  const secrets = secretValues({ name: 'svc', transport: 'streamable-http', url: 'https://host/mcp?api_key=qs-secret-value&empty=', headers: { Authorization: 'Bearer hdr-token', 'X-Key': 'k' }, env: { A: 'env-secret', B: '', C: 'abc' } })
  assert.deepEqual(secrets, ['Bearer hdr-token', 'qs-secret-value', 'env-secret', 'hdr-token'])
  assert.equal(redactSecrets('Bearer hdr-token failed, key=qs-secret-value abc k', secrets), '[REDACTED] failed, key=[REDACTED] abc k')
})

test('the ACP method fills masked header values from disk and never returns them', async (t) => {
  const fixture = await httpFixture(t, TOKEN)
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-mcp-test-'))
  const engine = Object.assign(new EventEmitter(), {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => ({ name: 'test', version: '1', protocolVersion: '1', capabilities: [] }),
    stop: async () => {},
    listExperts: async () => [],
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: profile, local: new LocalConfig(profile, Buffer.alloc(32, 1)) })
  const connection = acp.client({ name: 'test-ui' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(profile, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const saved = { name: 'remote', transport: 'streamable-http', url: fixture.url, headers: { Authorization: 'Bearer ' + TOKEN } }
  await connection.agent.request(M.configMcpSet.name, { servers: [saved] })
  // 界面拿到的视图里值是空串：测试时用磁盘上的真实值
  const result = await connection.agent.request(M.configMcpTest.name, { server: { ...saved, headers: { Authorization: '' }, maskedKeys: { headers: ['Authorization'], env: [] } } }) as LocalMcpTestResult
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(result.tools.map((tool) => tool.name), ['search'])
  assert.equal(fixture.headers[0]?.authorization, 'Bearer ' + TOKEN)
  assert.doesNotMatch(JSON.stringify(result), new RegExp(TOKEN))
  // 配置本身不合法是请求错误，不是测试结果
  await assert.rejects(connection.agent.request(M.configMcpTest.name, { server: { name: 'bad name', transport: 'stdio', command: 'x' } }), (error: { code?: number; message?: string }) => error.code === -32000 && /MCP names/.test(error.message ?? ''))
  await assert.rejects(connection.agent.request(M.configMcpTest.name, { server: { name: 'nocmd', transport: 'stdio', command: '' } }), (error: { message?: string }) => /requires a command/.test(error.message ?? ''))
})

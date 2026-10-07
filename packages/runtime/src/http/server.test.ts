import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import type { Stream } from '@agentclientprotocol/sdk'
import { RUNTIME_ACP_SUBPROTOCOL, RUNTIME_TOKEN_SUBPROTOCOL_PREFIX } from '@monkeyai/protocol'
import { WebSocket, type ClientOptions } from 'ws'
import { startHttpServer } from './server.ts'

const ORIGIN = 'app://monkeyai'

async function fixture(t: TestContext, maxFrameBytes?: number) {
  const streams: Stream[] = []
  const clients: WebSocket[] = []
  const server = await startHttpServer({ origins: [ORIGIN], acp: (stream) => streams.push(stream), maxFrameBytes })
  // 先断客户端再关服务端：关服务端出了问题也不会把收尾卡住
  t.after(async () => {
    for (const client of clients) client.terminate()
    await server.close()
  })
  const protocols = [RUNTIME_ACP_SUBPROTOCOL, RUNTIME_TOKEN_SUBPROTOCOL_PREFIX + server.token]
  const url = `ws://127.0.0.1:${server.port}/acp`
  /** 握手：成功返回打开的 socket 和响应里回选的子协议，被拒返回状态码 */
  const handshake = (offered: string[], options: ClientOptions = {}, target = url) =>
    new Promise<{ socket?: WebSocket; selected?: string; status?: number }>((resolve, reject) => {
      const socket = new WebSocket(target, offered, options)
      clients.push(socket)
      let selected: string | undefined
      socket.once('upgrade', (response) => (selected = response.headers['sec-websocket-protocol']))
      socket.once('open', () => resolve({ socket, selected }))
      socket.once('unexpected-response', (_request, response) => {
        response.resume()
        resolve({ status: response.statusCode })
      })
      socket.on('error', reject)
    })
  return { server, streams, protocols, handshake }
}

function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET') {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

test('each start listens on a fresh loopback port with a fresh 32-byte token', async (t) => {
  const a = await fixture(t)
  const b = await fixture(t)
  assert.notEqual(a.server.port, b.server.port)
  assert.notEqual(a.server.token, b.server.token)
  assert.match(a.server.token, /^[A-Za-z0-9_-]{43}$/)
  // 只监听 IPv4 回环
  await assert.rejects(new Promise((resolve, reject) => connect({ host: '::1', port: a.server.port }).once('connect', resolve).once('error', reject)))
})

test('HTTP requests need the bearer token, the exact loopback host and an allowed origin', async (t) => {
  const { server } = await fixture(t)
  const bearer = { authorization: `Bearer ${server.token}` }

  const ok = await get(server.port, '/health', bearer)
  assert.equal(ok.status, 200)
  assert.deepEqual(JSON.parse(ok.body), { status: 'ok' })
  assert.equal(ok.headers['cache-control'], 'no-store')
  assert.equal((await get(server.port, '/health', { ...bearer, origin: ORIGIN })).status, 200)

  const missing = await get(server.port, '/health')
  assert.equal(missing.status, 401)
  assert.equal(missing.headers['www-authenticate'], 'Bearer')
  assert.equal((await get(server.port, '/health', { authorization: `Bearer ${server.token.slice(1)}x` })).status, 401)
  assert.equal((await get(server.port, '/health', { authorization: server.token })).status, 401)

  // DNS rebinding：主机名解析到 127.0.0.1 也不行
  assert.equal((await get(server.port, '/health', { ...bearer, host: `localhost:${server.port}` })).status, 403)
  assert.equal((await get(server.port, '/health', { ...bearer, host: 'evil.example' })).status, 403)
  assert.equal((await get(server.port, '/health', { ...bearer, origin: 'https://evil.example' })).status, 403)
  assert.equal((await get(server.port, '/health', { ...bearer, origin: 'null' })).status, 403)

  assert.equal((await get(server.port, '/nope', bearer)).status, 404)
  assert.equal((await get(server.port, '/health', bearer, 'POST')).status, 404)
  // 未通过检查的请求不暴露路径是否存在
  assert.equal((await get(server.port, '/nope')).status, 401)
})

test('the /acp handshake takes the token only from the subprotocol list and never echoes it', async (t) => {
  const { server, streams, protocols, handshake } = await fixture(t)

  const accepted = await handshake(protocols, { origin: ORIGIN })
  assert.equal(accepted.socket?.protocol, RUNTIME_ACP_SUBPROTOCOL)
  assert.equal(accepted.selected, RUNTIME_ACP_SUBPROTOCOL)
  // 本机的非浏览器客户端不带 Origin；token 排在前面也只回选协议名
  const reordered = await handshake([...protocols].reverse())
  assert.equal(reordered.selected, RUNTIME_ACP_SUBPROTOCOL)
  assert.equal(streams.length, 2)

  const token = RUNTIME_TOKEN_SUBPROTOCOL_PREFIX + server.token
  assert.equal((await handshake([])).status, 401)
  assert.equal((await handshake([RUNTIME_ACP_SUBPROTOCOL])).status, 401)
  assert.equal((await handshake([token])).status, 401, 'the protocol name must be offered too')
  assert.equal((await handshake([RUNTIME_ACP_SUBPROTOCOL, token + 'x'])).status, 401)
  assert.equal((await handshake([RUNTIME_ACP_SUBPROTOCOL], { headers: { authorization: `Bearer ${server.token}` } })).status, 401)
  assert.equal((await handshake(protocols, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await handshake(protocols, { headers: { host: `localhost:${server.port}` } })).status, 403)
  assert.equal((await handshake(protocols, {}, `ws://127.0.0.1:${server.port}/acp/x`)).status, 404)
  assert.equal((await handshake(protocols, {}, `ws://127.0.0.1:${server.port}/health`)).status, 404)
  assert.equal((await handshake([RUNTIME_ACP_SUBPROTOCOL], {}, `ws://127.0.0.1:${server.port}/health`)).status, 401, 'no path probing without the token')
  assert.equal(streams.length, 2)
})

test('JSON-RPC messages travel as text frames in both directions', async (t) => {
  const { streams, protocols, handshake } = await fixture(t)
  const { socket } = await handshake(protocols)
  const replies: unknown[] = []
  socket!.on('message', (data) => replies.push(JSON.parse(String(data))))
  const reader = streams[0].readable.getReader()
  const writer = streams[0].writable.getWriter()

  socket!.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }))
  assert.deepEqual((await reader.read()).value, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })
  await writer.write({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
  socket!.send('{broken')
  socket!.send('7')
  await waitFor(() => replies.length === 3)
  assert.deepEqual(replies, [
    { jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } },
    { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
    { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
  ])
})

test('a frame over the size limit ends the connection', async (t) => {
  const { streams, protocols, handshake } = await fixture(t, 1024 * 1024)
  const { socket } = await handshake(protocols)
  const reader = streams[0].readable.getReader()
  const image = 'x'.repeat(900 * 1024)
  socket!.send(JSON.stringify({ jsonrpc: '2.0', method: 'image', params: { image } }))
  assert.equal(((await reader.read()).value as { params: { image: string } }).params.image.length, image.length)
  const closed = new Promise<number>((resolve) => socket!.once('close', resolve))
  socket!.send(JSON.stringify({ jsonrpc: '2.0', method: 'image', params: { image: image + image } }))
  assert.equal(await closed, 1009)
  await assert.rejects(reader.read(), /Max payload size exceeded/)
})

test('closing drops live connections at once and refuses new ones', { timeout: 5000 }, async (t) => {
  const { server, streams, protocols, handshake } = await fixture(t)
  const { socket } = await handshake(protocols)
  const reader = streams[0].readable.getReader()
  const closed = new Promise<number>((resolve) => socket!.once('close', resolve))
  const started = Date.now()
  const closing = server.close()
  assert.equal(server.close(), closing)
  await closing
  await closed
  assert.ok(Date.now() - started < 1000, 'shutdown must not wait for a close handshake')
  assert.deepEqual(await reader.read(), { value: undefined, done: true })
  await assert.rejects(get(server.port, '/health', { authorization: `Bearer ${server.token}` }), { code: 'ECONNREFUSED' })
})

test('a client that resets the connection mid-handshake does not take the server down', async (t) => {
  const { server, protocols } = await fixture(t)
  // 接受与拒绝两条路径都要覆盖：拒绝时写响应的是我们自己，不是 ws
  for (const offered of [protocols, [RUNTIME_ACP_SUBPROTOCOL, RUNTIME_TOKEN_SUBPROTOCOL_PREFIX + 'wrong']]) {
    for (let i = 0; i < 5; i++) {
      const socket = connect({ host: '127.0.0.1', port: server.port })
      await new Promise((resolve) => socket.once('connect', resolve))
      socket.write(
        `GET /acp HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${Buffer.alloc(16, i).toString('base64')}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: ${offered.join(', ')}\r\n\r\n`,
      )
      socket.resetAndDestroy()
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal((await get(server.port, '/health', { authorization: `Bearer ${server.token}` })).status, 200)
})

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test('/cap forwards MCP requests to the registered capability with its own credentials and streams the reply', { timeout: 10_000 }, async (t) => {
  const seen: Record<string, unknown>[] = []
  const upstream = createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers })
    if (req.method === 'GET') {
      // MCP 的服务端通知：SSE 流要逐条送达
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'mcp-1' })
      res.write('data: {"n":1}\n\n')
      setTimeout(() => res.end('data: {"n":2}\n\n'), 50)
      return
    }
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'mcp-1', 'set-cookie': 'leak=1' })
      res.end(JSON.stringify({ echo: JSON.parse(body) }))
    })
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => { upstream.closeAllConnections(); upstream.close(() => resolve()) }))
  const target = { url: `http://127.0.0.1:${(upstream.address() as { port: number }).port}/mcp/browser-ui`, headers: { Authorization: 'Bearer capability-secret' } }
  const server = await startHttpServer({ origins: [ORIGIN], acp: () => {}, capability: (name) => (name === 'monkeyai_browser_ui' ? target : undefined) })
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.port}/cap/monkeyai_browser_ui/mcp`
  const auth = { authorization: `Bearer ${server.token}` }

  const preflight = await fetch(base, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST' } })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), ORIGIN)
  assert.match(preflight.headers.get('access-control-allow-headers')!, /mcp-session-id/)

  const posted = await fetch(base, { method: 'POST', headers: { ...auth, origin: ORIGIN, 'content-type': 'application/json', accept: 'application/json, text/event-stream', cookie: 'page=1' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
  assert.equal(posted.status, 200)
  assert.deepEqual(await posted.json(), { echo: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.equal(posted.headers.get('mcp-session-id'), 'mcp-1')
  assert.equal(posted.headers.get('access-control-allow-origin'), ORIGIN)
  assert.equal(posted.headers.get('set-cookie'), null)
  const forwarded = seen[0].headers as Record<string, string>
  assert.equal(forwarded.authorization, 'Bearer capability-secret', 'the runtime token is replaced by the capability credentials')
  assert.equal(forwarded.origin, undefined)
  assert.equal(forwarded.cookie, undefined)
  assert.equal(seen[0].url, '/mcp/browser-ui')

  const stream = await fetch(base, { headers: { ...auth, accept: 'text/event-stream', 'mcp-session-id': 'mcp-1' } })
  const reader = stream.body!.getReader()
  const first = new TextDecoder().decode((await reader.read()).value)
  assert.match(first, /"n":1/, 'the first event arrives before the upstream finishes')
  let rest = ''
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += new TextDecoder().decode(chunk.value)
  assert.match(rest, /"n":2/)

  assert.equal((await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401)
  assert.equal((await fetch(`http://127.0.0.1:${server.port}/cap/unknown/mcp`, { method: 'POST', headers: auth, body: '{}' })).status, 404)
  await new Promise<void>((resolve) => { upstream.closeAllConnections(); upstream.close(() => resolve()) })
  assert.equal((await fetch(base, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' })).status, 502)
})

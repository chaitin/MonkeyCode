import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import { runtimeAcpTarget } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { WebSocket } from 'ws'
import { webSocketStream } from '../acp/websocket.ts'

// 真实入口按 Electron 宿主的方式启动（parentPort 由 test-helpers/parent-port-shim.ts 在 fork 的 IPC 上模拟）：
// init 给出页面来源，ready 交回本机 HTTP 面；页面来源能连，别的来源不能；宿主断开后先断开页面再退出。

const dataKey = Buffer.alloc(32, 7).toString('base64')

function launch(t: TestContext, profile: string, init: Record<string, unknown>) {
  const proc = fork(fileURLToPath(new URL('../index.ts', import.meta.url)), ['--profile-dir', profile], {
    execArgv: ['--import', fileURLToPath(new URL('../test-helpers/parent-port-shim.ts', import.meta.url))],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  const output = { logs: '' }
  proc.stdout!.on('data', (chunk) => (output.logs += chunk))
  proc.stderr!.on('data', (chunk) => (output.logs += chunk))
  const exited = new Promise<number | null>((resolve) => proc.once('exit', resolve))
  t.after(() => proc.kill('SIGKILL'))
  const ready = new Promise<{ http: { port: number; token: string } }>((resolve) =>
    proc.on('message', (message: { type?: string; http: { port: number; token: string } }) => message.type === 'ready' && resolve(message)),
  )
  proc.send({ type: 'init', userId: '', deviceName: 'test', dataKey, clientVersion: 'test', platform: 'desktop', webOrigin: 'app://monkeyai', ...init })
  return { proc, output, exited, ready }
}

async function page(http: { port: number; token: string }) {
  const target = runtimeAcpTarget({ httpBase: `http://127.0.0.1:${http.port}`, token: http.token })
  const socket = new WebSocket(target.url, target.protocols, { origin: 'app://monkeyai' })
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject))
  const connection = acp.client({ name: 'page' }).connect(webSocketStream(socket))
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  return connection
}

test('the runtime entry hands its HTTP surface to the host only and admits only the page origin', { timeout: 30_000 }, async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-entry-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const { proc, output, exited, ready } = launch(t, profile, { serverUrl: null })
  const { http } = await ready
  assert.ok(http && Number.isInteger(http.port) && http.token.length === 43)
  const target = runtimeAcpTarget({ httpBase: `http://127.0.0.1:${http.port}`, token: http.token })

  const foreign = new WebSocket(target.url, target.protocols, { origin: 'https://evil.example' })
  foreign.on('error', () => {})
  const refused = await new Promise((resolve) =>
    foreign.once('unexpected-response', (_request, response) => {
      response.resume()
      foreign.terminate()
      resolve(response.statusCode)
    }),
  )
  assert.equal(refused, 403)

  const connection = await page(http)
  // 宿主没了：runtime 先断开页面，再收尾退出
  proc.disconnect()
  await connection.closed
  assert.equal(await exited, 0)
  assert.match(output.logs, new RegExp(`http listening on 127\\.0\\.0\\.1:${http.port}`))
  assert.match(output.logs, /acp connection opened \(websocket\)/)
  assert.equal(output.logs.includes(http.token), false, 'the token never reaches the logs')
  // 引擎执行的命令以同一用户身份运行，token 不能落在它读得到的任何文件里
  const files = readdirSync(profile, { recursive: true, encoding: 'utf8' }).map((name) => join(profile, name)).filter((file) => statSync(file).isFile())
  assert.ok(files.every((file) => !readFileSync(file, 'utf8').includes(http.token)), 'the token is never written to disk')
})

test('tokens handed over at init are sealed before ready, used for the control plane, and revoked by auth/logout', { timeout: 30_000 }, async (t) => {
  const requests: { line: string; authorization?: string; body: string }[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ line: `${request.method} ${request.url}`, authorization: request.headers.authorization, body })
    response.setHeader('content-type', 'application/json')
    const path = new URL(request.url!, 'http://control.invalid').pathname
    if (path === '/api/v1/api-keys' && request.method === 'POST') { response.end(JSON.stringify({ id: 'device-key', api_key: 'gateway-secret', key_prefix: 'mk', scopes: ['model:invoke'], expires_at: null })); return }
    if (path === '/api/v1/models') { response.end(JSON.stringify({ version: '1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [] })); return }
    const kind = path.split('/').at(-1)
    if (kind && ['rules', 'skills', 'experts', 'connectors'].includes(kind)) { response.end(JSON.stringify({ version: '1', [kind]: [] })); return }
    if (path === '/oauth/revoke' || request.method === 'DELETE') { response.end('{}'); return }
    response.writeHead(404).end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const serverUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-entry-identity-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const tokens = { accessToken: 'handoff-access', refreshToken: 'handoff-refresh', expiresAt: new Date(Date.now() + 3600_000).toISOString() }
  const { proc, output, ready } = launch(t, profile, { serverUrl, userId: 'owner', credentials: { server: serverUrl, tokens } })
  const { http } = await ready
  // ready 之前已经落盘：宿主收到 ready 就删掉自己那份
  const sealed = readFileSync(join(profile, 'credentials.enc.json'), 'utf8')
  assert.equal(sealed.includes('handoff-access') || sealed.includes('handoff-refresh'), false)

  const connection = await page(http)
  await connection.agent.request(M.configSync.name, {})
  assert.ok(requests.some((request) => request.line.startsWith('GET /api/v1/models') && request.authorization === 'Bearer handoff-access'))
  assert.ok(requests.some((request) => request.line === 'POST /api/v1/api-keys'), 'the runtime creates its own gateway key')
  assert.equal(readFileSync(join(profile, 'credentials.enc.json'), 'utf8').includes('gateway-secret'), false)

  await connection.agent.request(M.authLogout.name, {})
  assert.ok(requests.some((request) => request.line === 'DELETE /api/v1/api-keys/device-key' && request.authorization === 'Bearer handoff-access'), 'the gateway key is revoked while the access token still works')
  const revoked = requests.filter((request) => request.line === 'POST /oauth/revoke').map((request) => new URLSearchParams(request.body).get('token')).sort()
  assert.deepEqual(revoked, ['handoff-access', 'handoff-refresh'])
  assert.equal(existsSync(join(profile, 'credentials.enc.json')), false)
  proc.disconnect()
  await connection.closed
  for (const secret of ['handoff-access', 'handoff-refresh', 'gateway-secret']) assert.equal(output.logs.includes(secret), false, `${secret} never reaches the logs`)
})

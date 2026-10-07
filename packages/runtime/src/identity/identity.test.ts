import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CREDENTIALS_FILE, Identity, isCredentialHandoff, revokeStoredCredentials } from './identity.ts'

// runtime 自己保管、续期、撤销凭据：文件用数据密钥封装，快到期才换新，换新失败按情况沿用或丢弃，退出时先删本地再撤销。

const key = Buffer.alloc(32, 3)
const gatewayKey = { id: 'key-1', api_key: 'gateway-secret', key_prefix: 'mk', scopes: ['model:invoke'], expires_at: null }

async function oauthServer(t: TestContext, respond: (form: URLSearchParams) => { status: number; body: unknown } = () => ({ status: 200, body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 } }), options: { port?: number; metadata?: (url: string) => unknown; tokenPath?: string } = {}) {
  const calls: { method: string; path: string; form: URLSearchParams; authorization?: string }[] = []
  let url = ''
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const form = new URLSearchParams(text)
    calls.push({ method: request.method ?? 'GET', path: request.url ?? '', form, ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}) })
    if (request.url === '/.well-known/oauth-authorization-server') {
      if (!options.metadata) { response.writeHead(404).end(); return }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(options.metadata(url)))
      return
    }
    if (request.url === (options.tokenPath ?? '/oauth/token')) {
      const { status, body } = respond(form)
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      return
    }
    response.writeHead(200).end()
  })
  await new Promise<void>(resolve => server.listen(options.port ?? 0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address() as { port: number }
  url = `http://127.0.0.1:${address.port}`
  return { url, calls }
}

/** 一个此刻没人监听的端口 */
async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>(resolve => probe.close(() => resolve()))
  return port
}

function profile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-identity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const soon = () => new Date(Date.now() + 60_000).toISOString()
const later = () => new Date(Date.now() + 3600_000).toISOString()

test('handed-off tokens are sealed on disk, reused until close to expiry, then refreshed once and saved', async (t) => {
  const server = await oauthServer(t)
  const dir = profile(t)
  const logs: string[] = []
  const identity = new Identity({ profileDir: dir, dataKey: key, serverUrl: server.url, log: line => logs.push(line) })
  assert.equal(await identity.accessToken(), null, 'nothing before the host hands tokens over')
  identity.adopt({ server: server.url, tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: soon() }, gatewayKey })
  const raw = readFileSync(join(dir, CREDENTIALS_FILE), 'utf8')
  for (const secret of ['access-1', 'refresh-1', 'gateway-secret']) assert.equal(raw.includes(secret), false, `${secret} is not stored in the clear`)

  // 一分钟后到期：并发的调用只换一次
  const [first, second] = await Promise.all([identity.accessToken(), identity.accessToken()])
  assert.deepEqual([first, second], ['access-2', 'access-2'])
  const refreshes = server.calls.filter(call => call.path === '/oauth/token')
  assert.equal(refreshes.length, 1)
  assert.equal(refreshes[0].form.get('grant_type'), 'refresh_token')
  assert.equal(refreshes[0].form.get('refresh_token'), 'refresh-1')
  assert.equal(refreshes[0].form.get('client_id'), 'monkeyai-desktop')
  assert.equal(await identity.accessToken(), 'access-2', 'fresh token is reused')
  assert.equal(server.calls.filter(call => call.path === '/oauth/token').length, 1)

  // 下次启动读回来：新 token 与网关密钥都在
  const reopened = new Identity({ profileDir: dir, dataKey: key, serverUrl: server.url, log: () => {} })
  assert.equal(await reopened.accessToken(), 'access-2')
  assert.deepEqual(reopened.keys.get(), gatewayKey)
  assert.equal(logs.some(line => /access-|refresh-|gateway-secret/.test(line)), false, 'secrets never reach the log')
})

test('credentials of another server or under another key are not used', async (t) => {
  const server = await oauthServer(t)
  const dir = profile(t)
  new Identity({ profileDir: dir, dataKey: key, serverUrl: server.url, log: () => {} }).adopt({ server: server.url, tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: later() }, gatewayKey })
  const moved = new Identity({ profileDir: dir, dataKey: key, serverUrl: 'https://elsewhere.example', log: () => {} })
  assert.equal(await moved.accessToken(), null)
  assert.equal(moved.keys.get(), null)
  const logs: string[] = []
  const rekeyed = new Identity({ profileDir: dir, dataKey: Buffer.alloc(32, 9), serverUrl: server.url, log: line => logs.push(line) })
  assert.equal(await rekeyed.accessToken(), null)
  assert.match(logs.join('\n'), /credentials unreadable: cannot decrypt/)
  writeFileSync(join(dir, CREDENTIALS_FILE), '{"version":2}')
  assert.equal(await new Identity({ profileDir: dir, dataKey: key, serverUrl: server.url, log: () => {} }).accessToken(), null)
})

test('a new login keeps the gateway key of the same server and drops one from another server', async (t) => {
  const dir = profile(t)
  const identity = new Identity({ profileDir: dir, dataKey: key, serverUrl: 'https://a.example', log: () => {} })
  identity.adopt({ server: 'https://a.example', tokens: { accessToken: 'a1', refreshToken: 'r1', expiresAt: later() }, gatewayKey })
  identity.adopt({ server: 'https://a.example', tokens: { accessToken: 'a2', refreshToken: 'r2', expiresAt: later() } })
  assert.deepEqual(identity.keys.get(), gatewayKey)
  assert.equal(await identity.accessToken(), 'a2')
  const moved = new Identity({ profileDir: dir, dataKey: key, serverUrl: 'https://b.example', log: () => {} })
  moved.adopt({ server: 'https://b.example', tokens: { accessToken: 'b1', refreshToken: 'rb', expiresAt: later() } })
  assert.equal(moved.keys.get(), null)
  assert.equal(await moved.accessToken(), 'b1')
  await moved.keys.set(gatewayKey)
  await moved.keys.set(null)
  assert.equal(new Identity({ profileDir: dir, dataKey: key, serverUrl: 'https://b.example', log: () => {} }).keys.get(), null)
})

test('a failed refresh keeps a still-valid token, drops a revoked refresh token, and gives up on an expired one', async (t) => {
  let reply: { status: number; body: unknown } = { status: 503, body: {} }
  const server = await oauthServer(t, () => reply)
  const dir = profile(t)
  const logs: string[] = []
  const identity = new Identity({ profileDir: dir, dataKey: key, serverUrl: server.url, log: line => logs.push(line) })
  identity.adopt({ server: server.url, tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: soon() } })
  assert.equal(await identity.accessToken(), 'access-1', 'server hiccup: the old token still has a minute')
  const expiring = new Identity({ profileDir: profile(t), dataKey: key, serverUrl: server.url, log: () => {} })
  expiring.adopt({ server: server.url, tokens: { accessToken: 'access-old', refreshToken: 'refresh-1', expiresAt: new Date(Date.now() + 5_000).toISOString() } })
  assert.equal(await expiring.accessToken(), null, 'too close to expiry to keep using it')
  reply = { status: 400, body: { error: 'invalid_grant', error_description: 'refresh-1 is revoked' } }
  assert.equal(await identity.accessToken(), null)
  assert.match(logs.join('\n'), /access token refresh failed: invalid_grant/)
  assert.equal(logs.some(line => line.includes('refresh-1')), false)
  reply = { status: 200, body: { access_token: 'never', refresh_token: 'never', expires_in: 3600 } }
  assert.equal(await identity.accessToken(), null, 'the dead refresh token is gone; the user has to sign in again')
  assert.equal(await new Identity({ profileDir: dir, dataKey: key, serverUrl: server.url, log: () => {} }).accessToken(), null)
})

test('logout deletes the credentials first and revokes both tokens', async (t) => {
  const server = await oauthServer(t)
  const dir = profile(t)
  const identity = new Identity({ profileDir: dir, dataKey: key, serverUrl: server.url, log: () => {} })
  identity.adopt({ server: server.url, tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: later() }, gatewayKey })
  await identity.logout()
  assert.equal(existsSync(join(dir, CREDENTIALS_FILE)), false)
  assert.deepEqual(server.calls.filter(call => call.path === '/oauth/revoke').map(call => call.form.get('token')).sort(), ['access-1', 'refresh-1'])
  assert.equal(await identity.accessToken(), null)
  assert.equal(identity.keys.get(), null)
})

test('a re-handed older copy never replaces renewed tokens; a genuine new login does', async (t) => {
  const dir = profile(t)
  const identity = new Identity({ profileDir: dir, dataKey: key, serverUrl: 'https://a.example', log: () => {} })
  const renewed = { accessToken: 'renewed', refreshToken: 'renewed-r', expiresAt: later() }
  identity.adopt({ server: 'https://a.example', tokens: renewed })
  // 宿主在 ready 之前崩溃，重启后把登录时的旧副本又交了一次
  identity.adopt({ server: 'https://a.example', tokens: { accessToken: 'stale', refreshToken: 'stale-r', expiresAt: soon() } })
  assert.equal(await identity.accessToken(), 'renewed')
  identity.adopt({ server: 'https://a.example', tokens: { accessToken: 'fresh-login', refreshToken: 'fresh-r', expiresAt: new Date(Date.now() + 7200_000).toISOString() } })
  assert.equal(await identity.accessToken(), 'fresh-login')
})

test('endpoint discovery that failed for lack of network is retried; a definitive answer is cached', async (t) => {
  const port = await freePort()
  const dir = profile(t)
  const logs: string[] = []
  const identity = new Identity({ profileDir: dir, dataKey: key, serverUrl: `http://127.0.0.1:${port}`, log: line => logs.push(line) })
  identity.adopt({ server: `http://127.0.0.1:${port}`, tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: soon() } })
  assert.equal(await identity.accessToken(), 'access-1', 'server down: the old token is still used')
  assert.match(logs.join('\n'), /network_error/)
  // 服务器回来了，而且元数据把 token 端点放在别处：上次网络不通时退回的约定路径不能被记住
  const server = await oauthServer(t, undefined, { port, metadata: url => ({ token_endpoint: url + '/custom/token' }), tokenPath: '/custom/token' })
  assert.equal(await identity.accessToken(), 'access-2')
  assert.deepEqual(server.calls.map(call => call.path), ['/.well-known/oauth-authorization-server', '/custom/token'])
  identity.adopt({ server: server.url, tokens: { accessToken: 'access-3', refreshToken: 'refresh-3', expiresAt: soon() } })
  assert.equal(await identity.accessToken(), 'access-2')
  assert.equal(server.calls.filter(call => call.path === '/.well-known/oauth-authorization-server').length, 1, 'a definitive discovery is cached')
})

test('tokens renewed while logging out are revoked too', async (t) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const server = await oauthServer(t, () => ({ status: 200, body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 } }))
  const dir = profile(t)
  const identity = new Identity({ profileDir: dir, dataKey: key, serverUrl: server.url, log: () => {} })
  identity.adopt({ server: server.url, tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: soon() } })
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input).endsWith('/oauth/token')) await gate
    return original(input, init)
  })
  const refreshing = identity.accessToken()
  await identity.logout()
  release()
  assert.equal(await refreshing, null)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(server.calls.filter(call => call.path === '/oauth/revoke').map(call => call.form.get('token')).sort(), ['access-1', 'access-2', 'refresh-1', 'refresh-2'])
  assert.equal(existsSync(join(dir, CREDENTIALS_FILE)), false)
})

test('the host can revoke stored credentials itself when the runtime cannot answer', async (t) => {
  const server = await oauthServer(t)
  const dir = profile(t)
  const identity = new Identity({ profileDir: dir, dataKey: key, serverUrl: server.url, log: () => {} })
  identity.adopt({ server: server.url, tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: later() }, gatewayKey })
  await revokeStoredCredentials({ profileDir: dir, dataKey: key, log: () => {} })
  assert.equal(existsSync(join(dir, CREDENTIALS_FILE)), false)
  const deleted = server.calls.find(call => call.method === 'DELETE')
  assert.equal(deleted?.path, '/api/v1/api-keys/key-1')
  assert.equal(deleted?.authorization, 'Bearer access-1')
  assert.ok(server.calls.indexOf(deleted!) < server.calls.findIndex(call => call.path === '/oauth/revoke'), 'the gateway key goes first, while the access token still works')
  assert.deepEqual(server.calls.filter(call => call.path === '/oauth/revoke').map(call => call.form.get('token')).sort(), ['access-1', 'refresh-1'])
  // 没有文件或解不开：只当没有
  await revokeStoredCredentials({ profileDir: dir, dataKey: key, log: () => {} })
  writeFileSync(join(dir, CREDENTIALS_FILE), '{"version":1,"nonce":"AAAA","ciphertext":"AAAA"}')
  await revokeStoredCredentials({ profileDir: dir, dataKey: Buffer.alloc(32, 9), log: () => {} })
  assert.equal(existsSync(join(dir, CREDENTIALS_FILE)), false)
})

test('an ephemeral identity never touches the disk; a fixed access token is used as is', async (t) => {
  const dir = profile(t)
  const identity = new Identity({ profileDir: dir, dataKey: key, serverUrl: 'https://a.example', log: () => {}, ephemeral: true, accessToken: 'fixed' })
  await identity.keys.set(gatewayKey)
  assert.deepEqual(identity.keys.get(), gatewayKey)
  assert.equal(await identity.accessToken(), 'fixed')
  assert.equal(existsSync(join(dir, CREDENTIALS_FILE)), false)
})

test('only well-formed handoffs are accepted from the host', () => {
  assert.equal(isCredentialHandoff({ server: 'https://a.example', tokens: { accessToken: 'a', refreshToken: 'r', expiresAt: later() } }), true)
  assert.equal(isCredentialHandoff({ server: 'https://a.example', gatewayKey }), true)
  for (const bad of [null, {}, { server: '' }, { server: 'https://a.example', tokens: { accessToken: 'a' } }, { server: 'https://a.example', tokens: { accessToken: 'a', refreshToken: 'r', expiresAt: 'never' } }, { server: 'https://a.example', gatewayKey: { id: 1 } }])
    assert.equal(isCredentialHandoff(bad), false)
})

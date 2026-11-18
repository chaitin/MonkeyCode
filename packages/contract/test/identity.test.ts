/**
 * [INPUT]: 依赖真实 runtime、控制面替身与加密凭据文件。
 * [OUTPUT]: 验证凭据交接、换发、角色隔离、公开品牌无凭据、退出准备后拒绝交接、撤销顺序和日志保密。
 * [POS]: 跨进程的账号身份契约回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ACCESS_TOKEN, GATEWAY_KEY, REFRESH_TOKEN, type RecordedRequest } from '../src/control-plane.ts'
import { expectGolden } from '../src/golden.ts'
import { client, newSession, scenario } from '../src/harness.ts'
import type { Normalizer } from '../src/normalize.ts'

// 身份（docs/RUNTIME-ARCHITECTURE.md 第 7 节）：宿主在 init 里交来刚登录的 token，runtime 封进自己的凭据文件，
// 用它访问控制面、建自己的网关密钥；快到期时先续期；退出登录先撤网关密钥（还要用 access token），再撤两个 token、删凭据文件。
// 秘密不进日志，也不以明文落盘。

const SECRETS = [ACCESS_TOKEN, REFRESH_TOKEN, GATEWAY_KEY]

/**
 * 控制面请求的可比形式；并发发出的一批按内容排序并去重（目录刷新可能合并也可能再来一轮）。
 * OAuth 元数据的发现请求不入契约：缓存多久由实现决定
 */
function requests(list: RecordedRequest[], n: Normalizer, sorted: boolean): unknown[] {
  const rows = list.filter((request) => request.path !== '/.well-known/oauth-authorization-server').map((request) => {
    const form = request.body && !request.body.startsWith('{') ? Object.fromEntries(new URLSearchParams(request.body)) : undefined
    return { request: `${request.method} ${request.path}${request.query}`, authorization: request.authorization, ...(form ? { form } : request.body ? { json: JSON.parse(request.body) } : {}) }
  })
  const out = n.value(rows) as unknown[]
  return sorted ? [...new Set(out.map((row) => JSON.stringify(row)))].sort().map((row) => JSON.parse(row)) : out
}

function plaintextFiles(root: string, secrets: string[]): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .map((name) => join(root, name))
    .filter((file) => statSync(file).isFile() && secrets.some((secret) => readFileSync(file, 'utf8').includes(secret)))
}

test('handed-over tokens are sealed, refreshed before expiry, and revoked in order on logout', { timeout: 60_000 }, async (t) => {
  // 两分钟后到期：不到五分钟的余量，第一次用之前就续期
  const { rt, cp, n } = await scenario(t, { tokenLifetimeMs: 120_000 })
  const wire = await client(rt)
  await wire.request('_monkeyai/config/sync', {})
  await newSession(wire, rt)
  const startup = cp!.requests.length
  assert.ok(existsSync(join(rt.profileDir, 'credentials.enc.json')))
  assert.deepEqual(plaintextFiles(rt.profileDir, SECRETS), [])
  // 引擎拿到网关密钥去调模型；OAuth token 只留在 runtime 里
  assert.deepEqual(plaintextFiles(rt.root, [ACCESS_TOKEN, REFRESH_TOKEN]), [])

  // 同一账号重新登录：宿主把新 token 交给跑着的 runtime，之后的控制面请求就用它；页面连接不能交
  const page = await client(rt)
  const refused = await page.call('_monkeyai/auth/credentials', { server: cp!.url, tokens: { accessToken: 'page-access', refreshToken: 'page-refresh', expiresAt: new Date(Date.now() + 3600_000).toISOString() } })
  assert.deepEqual('error' in refused ? refused.error.data : null, { reason: 'capability_only' })
  const host = await client(rt, { capability: true })
  const mismatch = await host.call('_monkeyai/auth/credentials', { server: 'https://elsewhere.invalid', tokens: { accessToken: 'x', refreshToken: 'y', expiresAt: new Date(Date.now() + 3600_000).toISOString() } })
  assert.deepEqual('error' in mismatch ? mismatch.error.data : null, { reason: 'server_mismatch' })
  const malformed = await host.call('_monkeyai/auth/credentials', { server: cp!.url, tokens: { accessToken: 'x' } })
  assert.deepEqual('error' in malformed ? malformed.error.data : null, { reason: 'invalid_credentials' })
  const beforeHandoff = cp!.requests.length
  await host.request('_monkeyai/auth/credentials', { server: cp!.url, tokens: { accessToken: 'relogin-access', refreshToken: 'relogin-refresh', expiresAt: new Date(Date.now() + 7200_000).toISOString() } })
  // 换身份要通知在线客户端：设计能力进程据此丢弃旧账号的 respub token 与目录缓存
  await wire.until(() => wire.frames.some((frame) => frame.direction === 'in' && frame.message.method === '_monkeyai/auth/changed'), 'auth changed notification', 5_000)
  await wire.request('_monkeyai/config/sync', {})
  const handoffRequests = cp!.requests.slice(beforeHandoff)
  const afterHandoff = handoffRequests.filter((request) => request.path.startsWith('/api/v1/'))
  assert.ok(afterHandoff.length > 0 && afterHandoff.every((request) => request.authorization === 'Bearer relogin-access'), JSON.stringify(afterHandoff))
  const branding = handoffRequests.filter((request) => request.path === '/api/auth/v1/branding')
  assert.ok(branding.length > 0)
  assert.ok(branding.every((request) => request.authorization === null), JSON.stringify(branding))
  assert.deepEqual(plaintextFiles(rt.profileDir, ['relogin-access', 'relogin-refresh']), [])
  await host.request('_monkeyai/auth/logout/prepare', {})
  const lateHandoff = await host.call('_monkeyai/auth/credentials', { server: cp!.url })
  assert.deepEqual('error' in lateHandoff ? lateHandoff.error.data : null, { reason: 'logout_in_progress' })
  await host.close()
  await page.close()

  const beforeLogout = cp!.requests.length
  const authChangedBeforeLogout = wire.frames.filter((frame) => frame.direction === 'in' && frame.message.method === '_monkeyai/auth/changed').length
  await wire.call('_monkeyai/auth/logout', {})
  // 退出同样是一次身份变化：能力进程要在下一次取源前丢掉旧 token
  await wire.until(() => wire.frames.filter((frame) => frame.direction === 'in' && frame.message.method === '_monkeyai/auth/changed').length > authChangedBeforeLogout, 'auth changed notification on logout', 5_000)
  const logout = cp!.requests.slice(beforeLogout).filter((request) => request.path !== '/.well-known/oauth-authorization-server')
  assert.equal(existsSync(join(rt.profileDir, 'credentials.enc.json')), false)
  await wire.call('_monkeyai/config/sync', {})

  expectGolden('identity', {
    startup: requests(cp!.requests.slice(0, startup), n, true),
    // 撤网关密钥在前（要用 access token），两个 token 的撤销可以并发
    logout: [requests(logout.slice(0, 1), n, false), requests(logout.slice(1), n, true)],
    afterLogout: requests(cp!.requests.slice(beforeLogout).filter((request) => !logout.includes(request)), n, true),
  })
  await rt.stop()
  for (const secret of SECRETS) assert.equal(rt.logs().includes(secret), false, 'secrets never reach the logs')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as acp from '@agentclientprotocol/sdk'
import { MONKEYAI_METHODS as M, creditUnits, type CreditAccount } from '@monkeyai/protocol'
import { AgentApi } from './api.ts'
import { BillingClient } from './billing-client.ts'
import { Runtime } from '../runtime.ts'
import type { Engine } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'

const account = (): CreditAccount => ({ id: 'account', user_id: 'user', version: '1', balance: '18.600000', frozen: '42', available: '-23.4', quota: '15000', period_start_at: '2026-09-01T00:00:00+08:00', period_end_at: '2026-10-01T00:00:00+08:00' })
const policy = () => ({ version: '1', settings: { billing: { enabled: true, charging_mode: 'local', remote_billing_api_key: 'never-forward' } } })
const client = () => new BillingClient(new AgentApi('https://server.invalid/prefix', async () => 'access-secret'), 'user')

test('billing uses OAuth and preserves exact negative available credits, projecting only public fields', async t => {
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer access-secret')
    assert.equal(options.body, undefined)
    paths.push(url)
    return Response.json(url.endsWith('/settings') ? policy() : { ...account(), internal: 'never-forward' })
  })
  const result = await client().overview()
  assert.equal(result.error, null)
  assert.deepEqual(result.data?.account, account())
  assert.deepEqual(result.data?.policy, { enabled: true, charging_mode: 'local' })
  assert.doesNotMatch(JSON.stringify(result), /secret|never-forward|internal/)
  assert.deepEqual(paths.sort(), ['https://server.invalid/prefix/api/v1/billing/account', 'https://server.invalid/prefix/api/v1/settings'])
})

test('account reads are coalesced, briefly cached, and refreshable; policy keeps an independent ETag', async t => {
  let now = Date.now(), reads = 0, policies = 0
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/settings')) {
      policies++
      if (policies > 1) {
        assert.equal(new Headers(options.headers).get('if-none-match'), '"policy"')
        return new Response(null, { status: 304 })
      }
      return Response.json(policy(), { headers: { etag: '"policy"' } })
    }
    reads++
    return Response.json(account())
  })
  const billing = client()
  const first = billing.overview(), second = billing.overview(true)
  assert.equal(first, second)
  await first
  await billing.overview()
  assert.equal(reads, 1)
  await billing.overview(true)
  assert.equal(reads, 2)
  assert.equal(policies, 1)
  now += 300_001
  assert.deepEqual((await billing.overview()).data?.policy, { enabled: true, charging_mode: 'local' })
  assert.equal(policies, 2)
})

test('missing or failed settings never hide a valid account or assume billing is enabled', async t => {
  let settings: Response = new Response(null, { status: 503 })
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/settings') ? settings : Response.json(account()))
  const billing = client()
  assert.equal((await billing.overview()).data?.policy, null)
  settings = Response.json({ settings: {} })
  assert.equal((await billing.overview(true)).data?.policy, null)
  settings = Response.json(policy())
  assert.equal((await client().overview()).data?.policy?.enabled, true)
})

test('HTTP failures distinguish unsupported servers, authentication, permissions, and temporary errors', async t => {
  for (const [status, expected] of [[404, 'unsupported'], [501, 'unsupported'], [401, 'unauthorized'], [403, 'forbidden'], [500, 'unavailable']] as const) {
    const mock = t.mock.method(globalThis, 'fetch', async () => new Response('private response body', { status }))
    assert.deepEqual(await client().overview(), { data: null, error: expected })
    mock.mock.restore()
  }
})

test('numeric amounts, malformed balances, foreign accounts, and invalid periods are rejected', async t => {
  for (const patch of [{ balance: 18.6 }, { available: 'NaN' }, { available: '0' }, { frozen: '-1' }, { quota: '-1' }, { user_id: 'another-user' }, { period_end_at: '2020-01-01T00:00:00Z' }]) {
    const mock = t.mock.method(globalThis, 'fetch', async (url: string) => Response.json(url.endsWith('/settings') ? policy() : { ...account(), ...patch }))
    assert.deepEqual(await client().overview(), { data: null, error: 'invalid_response' })
    mock.mock.restore()
  }
  assert.equal(creditUnits('999999999999999999.999999'), 999999999999999999999999n)
  assert.equal(creditUnits('-0.000001'), -1n)
})

test('consumption filters are allowlisted and encoded; amounts, refunds, and historical balances stay exact', async t => {
  const entry = { id: 'entry', transaction_id: null, entry_type: 'refund', category: 'tool', item_name: 'Search', credit_delta: '0.000125', balance_after: '-8.4', mode: 'remote', occurred_at: '2026-09-20T09:00:00Z' }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const parsed = new URL(url)
    assert.equal(parsed.pathname, '/prefix/api/v1/billing/entries')
    assert.equal(parsed.searchParams.get('content'), '中文 & ?')
    assert.equal(parsed.searchParams.get('page'), '2')
    assert.equal(parsed.searchParams.has('user_id'), false)
    assert.equal(parsed.searchParams.has('serverUrl'), false)
    return Response.json({ page: 2, page_size: 20, total: 21, items: [{ ...entry, metadata: { secret: 'private' } }] })
  })
  const result = await client().entries({ page: 2, content: '中文 & ?', entry_type: 'refund', user_id: 'other', serverUrl: 'https://evil.invalid' } as never)
  assert.equal(result.error, null)
  assert.deepEqual(result.data?.items, [entry])
})

test('new enum values from the server are passed through, and one malformed entry does not hide the rest', async t => {
  const base = { transaction_id: null, entry_type: 'charge', category: 'model', item_name: 'Model', credit_delta: '-1', balance_after: '10', mode: 'local', occurred_at: '2026-09-20T09:00:00Z' }
  const warnings: string[] = []
  t.mock.method(console, 'warn', (line: string) => { warnings.push(line) })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ page: 1, page_size: 20, total: 5, items: [
    { ...base, id: 'image', category: 'image', item_name: 'Grok Image 2.0', credit_delta: '-10.000000' },
    { ...base, id: 'future', category: 'video', mode: 'prepaid', entry_type: 'grant', credit_delta: '5' },
    { ...base, id: 'bare', category: null, mode: undefined, item_name: 42, transaction_id: 7 },
    { ...base, id: 'broken', credit_delta: -1 },
    { ...base, id: 'wrong-sign', credit_delta: '1' },
  ] }))
  const result = await client().entries({})
  assert.equal(result.error, null)
  assert.deepEqual(result.data?.items.map(e => [e.id, e.category, e.mode, e.entry_type, e.item_name, e.transaction_id]), [
    ['image', 'image', 'local', 'charge', 'Grok Image 2.0', null],
    ['future', 'video', 'prepaid', 'grant', 'Model', null],
    ['bare', 'other', '', 'charge', '', null],
  ])
  assert.equal(result.data?.total, 5)
  assert.equal(warnings.length, 2)
  assert.match(warnings.join('\n'), /broken: amount[\s\S]*wrong-sign: credit_delta sign/)
})

test('page-level problems still reject the page and the reason is logged', async t => {
  const item = { id: 'same', transaction_id: null, entry_type: 'charge', category: 'model', item_name: 'Model', credit_delta: '-1', balance_after: '10', mode: 'local', occurred_at: '2026-09-20T09:00:00Z' }
  const warnings: string[] = []
  t.mock.method(console, 'warn', (line: string) => { warnings.push(line) })
  for (const body of [{ page: 2, page_size: 20, total: 1, items: [item] }, { page: 1, page_size: 20, total: 2, items: [item, item] }, '<html>']) {
    const mock = t.mock.method(globalThis, 'fetch', async () => typeof body === 'string' ? new Response(body) : Response.json(body))
    assert.deepEqual(await client().entries({}), { data: null, error: 'invalid_response' })
    mock.mock.restore()
  }
  assert.equal(warnings.length, 3)
  assert.match(warnings[1]!, /\/api\/v1\/billing\/entries: .*duplicate entry same/)
})

test('an unknown charging mode is ignored without discarding whether billing is enabled', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => Response.json(url.endsWith('/settings') ? { settings: { billing: { enabled: true, charging_mode: 'prepaid' } } } : account()))
  assert.deepEqual((await client().overview()).data?.policy, { enabled: true })
})

test('bad query ranges and unsupported filters fail before any HTTP request', () => {
  for (const input of [123, { page: 0 }, { page_size: 101 }, { page: 1.5 }, { category: 'anything' }, { mode: 'cloud' }, { entry_type: 'grant' }, { from: '2026-09-20' }, { from: '2026-09-21T00:00:00Z', until: '2026-09-20T00:00:00Z' }, { content: '中'.repeat(67) }]) assert.throws(() => M.billingEntries.params(input))
  assert.deepEqual(M.billingEntries.params({ page: 1, page_size: 20, from: '2026-09-20T00:00:00+08:00', unrelated: true }), { page: 1, page_size: 20, from: '2026-09-20T00:00:00+08:00' })
})

test('stopping the runtime discards a late result and prevents new requests', async t => {
  let release!: (r: Response) => void
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/settings') ? Response.json(policy()) : new Promise<Response>(resolve => { release = resolve }))
  const billing = client(), pending = billing.overview()
  await new Promise(resolve => setImmediate(resolve))
  billing.stop()
  release(Response.json(account()))
  assert.deepEqual(await pending, { data: null, error: 'unavailable' })
  assert.deepEqual(await billing.overview(), { data: null, error: 'unavailable' })
  assert.deepEqual(await billing.entries({}), { data: null, error: 'unavailable' })
})

test('ACP exposes current-user billing without starting an agent or accepting another user identity', async t => {
  let starts = 0
  const engine = Object.assign(new EventEmitter(), { info: null, start: async () => { starts++; return {} }, stop: async () => {} }) as unknown as Engine
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-billing-'))
  t.mock.method(globalThis, 'fetch', async (url: string) => Response.json(url.endsWith('/settings') ? policy() : account()))
  const runtime = new Runtime({ engine, profileDir: profile, local: new LocalConfig(profile, Buffer.alloc(32, 1)), billing: client() })
  const connection = acp.client({ name: 'billing-ui-test' }).connect(runtime.app)
  t.after(async () => { connection.close(); await runtime.shutdown(); rmSync(profile, { recursive: true, force: true }) })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const result = await connection.agent.request<{ data: { account: CreditAccount } }>(M.billingAccount.name, { user_id: 'someone-else' })
  assert.equal(result.data.account.user_id, 'user')
  assert.equal(result.data.account.available, '-23.4')
  assert.equal(starts, 0)
})

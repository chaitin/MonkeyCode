/**
 * [INPUT]: 依赖真实文件协调器、可控时间、ACP 和宿主读取。
 * [OUTPUT]: 验证文件链接归一到设备代理、身份隔离、签发合并、单次续签与保存位置复用。
 * [POS]: 控制端文件链接生命周期回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { HostFiles } from '@monkeyai/host-bridge'
import type { DeviceFileLink, DeviceFileRef, DeviceTarget } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const target: DeviceTarget = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID(), transport: 'relay', name: 'Win' }
const identity = { serverId: target.serverId, userId: target.userId, machineId: target.machineId }
const ref: DeviceFileRef = { ...identity, sessionId: 'session', path: 'photo.png' }
const support = { version: 1, scope: 'file', maxTtlSeconds: 300, purposes: ['resource', 'download'] }
function signed(purpose = 'resource'): DeviceFileLink {
  const claims = { type: 'monkeyai.file-grant.v1', version: 1, authorization: { server_id: ref.serverId, owner_user_id: ref.userId, machine_id: ref.machineId }, session_id: ref.sessionId, path: ref.path, purpose }
  const grant = `fg1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(86)}`
  return { fileRef: ref, url: `https://files.test/endpoints/${ref.machineId}/files/${grant}/photo.png`, expires_at: '2026-10-13T00:05:00Z', expires_in: 299 }
}
function fixture(t: TestContext) {
  let now = 0, reads = 0, choices = 0
  const calls: string[] = [], saves: string[] = []
  const native: HostFiles = { preview: async link => { reads++; return { path: link.fileRef.path, kind: 'image', imageUrl: 'data:image/png;base64,eA==' } }, chooseSave: async () => { choices++; return 'download-id' }, save: async id => { saves.push(id) }, cancel: async () => {}, media: async () => 'blob:media-preview', releaseMedia: async () => {} }
  const agent = { request: async (method: string, params: Record<string, unknown>) => { calls.push(method); return signed(String(params.purpose ?? 'resource')) } } as unknown as ClientContext
  const loader = createSourceLoader({ '@/services/host': { host: { files: native } } })
  const { ClientFiles } = loader.load(loader.source('services/acp/files.ts')) as typeof import('../src/services/acp/files')
  const files = new ClientFiles(native, () => now)
  const endpoint = { target, token: 'secret', httpBase: `https://control.test/api/v1/endpoints/${target.machineId}/proxy/`, filesOrigin: 'https://files.test' }
  files.attach(agent, endpoint, support)
  t.after(() => files.detach())
  return { files, agent, native, calls, saves, endpoint, advance: (value: number) => { now += value }, reads: () => reads, choices: () => choices }
}

test('concurrent consumers share a grant and expiry uses elapsed time instead of the wall clock', async t => {
  const f = fixture(t), request = { sessionId: 'session', path: 'photo.png' }
  await Promise.all([f.files.link(f.agent, request), f.files.link(f.agent, request)])
  assert.equal(f.calls.length, 1)
  f.advance(297_000); await f.files.link(f.agent, request); assert.equal(f.calls.length, 1)
  f.advance(2000); await f.files.link(f.agent, request); assert.equal(f.calls.length, 2)
})

test('native previews receive a proxy URL for a file link issued by the execution device', async t => {
  const f = fixture(t)
  f.native.preview = async link => {
    assert.ok(link.url.startsWith(f.endpoint.httpBase + 'files/'))
    assert.ok(!link.url.includes(f.endpoint.token))
    return { path: ref.path, kind: 'text', content: 'ok' }
  }
  await f.files.preview(f.agent, { sessionId: ref.sessionId, path: ref.path, fileRef: ref })
})

test('resource URLs use the authenticated host proxy and release only their own leases', async t => {
  const f = fixture(t), released: string[] = []
  f.native.media = async value => {
    assert.ok(value.url.startsWith(f.endpoint.httpBase + 'files/'))
    return 'http://127.0.0.1:4000/files/private/image'
  }
  f.native.releaseMedia = async url => { released.push(url) }
  const url = await f.files.resourceUrl(f.agent, { sessionId: ref.sessionId, path: ref.path })
  assert.match(url, /^http:\/\/127\.0\.0\.1:/)
  assert.ok(!url.includes(f.endpoint.token))
  f.files.releaseResource('https://elsewhere.test/image.png')
  f.files.releaseResource(url)
  f.files.releaseResource(url)
  assert.deepEqual(released, [url])
  assert.deepEqual(f.calls, ['_monkeyai/workspace/link'])
})

for (const reason of ['disconnect', 'abort'] as const) test(`late resource creation releases its host lease after ${reason}`, async t => {
  const f = fixture(t), released: string[] = [], controller = new AbortController()
  let finish!: (url: string) => void
  f.native.media = () => new Promise(resolve => { finish = resolve })
  f.native.releaseMedia = async url => { released.push(url) }
  const pending = f.files.resourceUrl(f.agent, { sessionId: ref.sessionId, path: ref.path }, controller.signal)
  await new Promise(resolve => setImmediate(resolve))
  if (reason === 'disconnect') f.files.detach()
  else controller.abort()
  const rejection = assert.rejects(pending, reason === 'disconnect' ? /device_target_changed/ : /abort/i)
  finish('http://127.0.0.1/files/late/image')
  await rejection
  assert.deepEqual(released, ['http://127.0.0.1/files/late/image'])
})

test('binary reads release the authenticated proxy after successful reads and HTTP failures', async t => {
  const f = fixture(t), released: string[] = []
  f.native.media = async () => 'http://127.0.0.1/files/private/image'
  f.native.releaseMedia = async url => { released.push(url) }
  let status = 200
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'http://127.0.0.1/files/private/image')
    return new Response('image bytes', { status })
  })
  assert.equal(await (await f.files.readBlob(f.agent, { sessionId: ref.sessionId, path: ref.path })).text(), 'image bytes')
  status = 403
  await assert.rejects(f.files.readBlob(f.agent, { sessionId: ref.sessionId, path: ref.path }), /HTTP 403/)
  assert.equal(released.length, 2)
  assert.ok(f.calls.every(method => method === '_monkeyai/workspace/link'))
})

test('canonical proxy links work when the endpoint has no legacy file origin', async t => {
  const f = fixture(t)
  f.files.attach(f.agent, { ...f.endpoint, filesOrigin: undefined }, support)
  f.agent.request = (async () => {
    const value = signed()
    return { ...value, url: value.url.replace(`https://files.test/endpoints/${target.machineId}/`, f.endpoint.httpBase) }
  }) as ClientContext['request']
  await f.files.preview(f.agent, { sessionId: ref.sessionId, path: ref.path, fileRef: ref })
  assert.equal(f.reads(), 1)
})

test('an expired file is signed again once while permission errors are never retried', async t => {
  const f = fixture(t)
  let attempts = 0
  f.native.preview = async link => {
    if (++attempts === 1) throw new Error("Error invoking remote method 'files:preview': Error: file_grant_expired")
    return { path: link.fileRef.path, kind: 'text', content: 'retried' }
  }
  assert.equal((await f.files.preview(f.agent, { sessionId: 'session', path: 'photo.png' })).content, 'retried')
  assert.deepEqual(f.calls, ['_monkeyai/workspace/link', '_monkeyai/files/link'])
  f.native.preview = async () => { throw new Error('file_access_denied') }
  await assert.rejects(f.files.preview(f.agent, { sessionId: 'session', path: 'photo.png' }), /file_access_denied/)
  assert.equal(f.calls.length, 2)
})

test('download renewal reuses the native save choice', async t => {
  const f = fixture(t)
  let attempts = 0
  f.native.save = async id => { f.saves.push(id); if (++attempts === 1) throw new Error('file_grant_expired') }
  assert.equal(await f.files.save(f.agent, { sessionId: 'session', path: 'photo.png' }), true)
  assert.equal(f.choices(), 1)
  assert.deepEqual(f.saves, ['download-id', 'download-id'])
})

test('a target change rejects a late grant without reading it through the host', async t => {
  const f = fixture(t)
  let reply!: (value: DeviceFileLink) => void
  f.agent.request = (() => new Promise(resolve => { reply = resolve })) as ClientContext['request']
  const pending = f.files.preview(f.agent, { sessionId: 'session', path: 'photo.png' })
  const rejected = assert.rejects(pending, /device_target_changed/)
  await new Promise(resolve => setImmediate(resolve))
  f.files.attach(f.agent, { ...f.endpoint, target: { ...target, machineId: randomUUID() } }, support)
  reply(signed()); await rejected
  assert.equal(f.reads(), 0)
})

test('old file URIs are normalized only by the execution device', async t => {
  const f = fixture(t)
  const result = await f.files.preview(f.agent, { sessionId: 'session', path: 'file:///C:/work/photo.png' })
  assert.equal(result.path, 'photo.png')
  assert.deepEqual(f.calls, ['_monkeyai/workspace/link'])
})

test('history file references use the exact signing API despite a legacy display URI', async t => {
  const f = fixture(t)
  await f.files.preview(f.agent, { sessionId: 'session', path: 'file:///C:/work/photo.png', fileRef: ref })
  assert.deepEqual(f.calls, ['_monkeyai/files/link'])
  assert.equal(f.reads(), 1)
})

test('foreign device and session references fail before metadata, signing, or cached reads', async t => {
  const f = fixture(t)
  await f.files.link(f.agent, { sessionId: 'session', path: ref.path, fileRef: ref })
  for (const wrong of [{ ...ref, machineId: randomUUID() }, { ...ref, userId: randomUUID() }, { ...ref, serverId: randomUUID() }, { ...ref, sessionId: 'another' }]) {
    await assert.rejects(f.files.preview(f.agent, { sessionId: 'session', path: ref.path, fileRef: wrong }, { toolCallId: 'tool' }), /device_target_changed/)
  }
  await assert.rejects(f.files.link(f.agent, { sessionId: 'another', path: ref.path, fileRef: ref }), /device_target_changed/)
  assert.equal(f.calls.length, 1)
  assert.equal(f.reads(), 0)
})

test('a remote history reference never falls back to a local connection', async t => {
  const f = fixture(t)
  f.files.attach(f.agent, { ...f.endpoint, target: { ...target, transport: 'local' } }, support)
  await assert.rejects(f.files.preview(f.agent, { sessionId: 'session', path: ref.path, fileRef: ref }), /device_target_changed/)
  assert.deepEqual(f.calls, [])
  assert.equal(f.reads(), 0)
})

test('a renewed canonical reference also refreshes the original file URI alias', async t => {
  const f = fixture(t)
  let expired = true
  f.native.preview = async link => { if (expired) { expired = false; throw new Error('file_grant_expired') }; return { path: link.fileRef.path, kind: 'text', content: 'ok' } }
  const request = { sessionId: 'session', path: 'file:///C:/work/photo.png' }
  await f.files.preview(f.agent, request)
  assert.equal(f.calls.length, 2)
  await f.files.preview(f.agent, request)
  assert.equal(f.calls.length, 2)
})

test('Office preview receives only canonical remote paths and renews an expired download link once', async t => {
  const f = fixture(t), calls: unknown[][] = []
  const preview = { create: async (...args: unknown[]) => { calls.push(args); if (calls.length === 1) throw new Error('file_grant_expired'); return { id: 'office', url: 'http://127.0.0.1/office' } }, revoke: async () => {} } as unknown as import('@monkeyai/host-bridge').OfficePreviewHost
  const result = await f.files.office(f.agent, { accountId: 'account', sessionId: 'session' }, 'file:///C:/work/photo.png', preview)
  assert.equal(result.id, 'office')
  assert.equal(calls.length, 2)
  assert.equal(calls[0][1], 'photo.png')
  assert.deepEqual((calls[0][2] as DeviceFileLink).fileRef, ref)
  assert.deepEqual(f.calls, ['_monkeyai/workspace/link', '_monkeyai/files/link'])
})

test('native resource requests use the current device connection and lose their subscription on disconnect', async t => {
  const f = fixture(t)
  let listener: Parameters<NonNullable<HostFiles['onLinkRequest']>>[0] | undefined, removed = 0
  f.native.onLinkRequest = callback => { listener = callback; return () => { removed++ } }
  f.files.attach(f.agent, f.endpoint, support)
  assert.ok(listener)
  const result = await listener({ id: randomUUID(), fileRef: ref, refresh: false })
  assert.deepEqual(result.fileRef, ref)
  await assert.rejects(listener({ id: randomUUID(), fileRef: { ...ref, machineId: randomUUID() }, refresh: false }), /device_target_changed/)
  f.files.detach()
  assert.equal(removed, 1)
  await assert.rejects(listener({ id: randomUUID(), fileRef: ref, refresh: false }), /device_target_changed/)
})

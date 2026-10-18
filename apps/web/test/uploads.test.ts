/**
 * [INPUT]: 依赖实际上传协调器、可控原生发送器、持久记录与 ACP 替身。
 * [OUTPUT]: 验证先记录后请求、续传、确认丢失、目标变更和消息附件转换。
 * [POS]: 控制端上传业务回归；不把自动重发消息作为恢复手段。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { HostUploads, UploadSendRequest } from '@monkeyai/host-bridge'
import { deviceKey, type DeviceTarget, type SessionQueueRequest, type UploadSnapshot } from '@monkeyai/protocol'
import type { ClientUpload, UploadStorage } from '../src/services/acp/upload-storage'
import { createSourceLoader } from './helpers/load-source.ts'

const target: DeviceTarget = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID(), transport: 'relay', name: 'Win' }
const identity = { serverId: target.serverId, userId: target.userId, machineId: target.machineId }
const support = { version: 1, maxFileBytes: 64 * 1024 * 1024, maxChunkBytes: 1024 * 1024, slotTtlSeconds: 86400, fileReferences: true }
const uri = 'monkeyai-upload-source:' + randomUUID()
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
async function settle() { for (let i = 0; i < 15; i++) await tick() }
class MemoryStorage implements UploadStorage {
  records = new Map<string, ClientUpload>()
  beforeWrite: () => Promise<void> = async () => {}
  async list() { return [...this.records.values()].map(value => structuredClone(value)) }
  async put(value: ClientUpload) { await this.beforeWrite(); this.records.set(value.key, structuredClone(value)) }
  async remove(key: string) { this.records.delete(key) }
}
const message = (): SessionQueueRequest => ({ sessionId: 'session', action: 'add', id: randomUUID(), text: 'inspect', attachments: [{ uri, name: 'photo.png' }] })

function fixture(t: TestContext, storage = new MemoryStorage()) {
  const slots = new Map<string, UploadSnapshot>(), calls: string[] = [], sends: UploadSendRequest[] = [], released: string[] = [], forgotten: string[] = []
  let loseCreate = false, failSend = false
  const native: HostUploads = {
    prepare: async () => ({ sourceId: randomUUID(), name: 'photo.png', size: 10, sha256: 'a'.repeat(64) }),
    send: async request => {
      sends.push(request)
      slots.get(request.uploadId)!.offset = failSend ? 4 : 10
      if (failSend) { failSend = false; throw new Error('network unavailable') }
    },
    release: async id => { released.push(id) }, forget: async value => { forgotten.push(value) },
  }
  const agent = { request: async (method: string, params: Record<string, unknown>) => {
    calls.push(method)
    const id = params.uploadId as string
    if (method === '_monkeyai/uploads/create') {
      const value: UploadSnapshot = { uploadId: id, sessionId: 'session', name: 'photo.png', size: 10, sha256: 'a'.repeat(64), target: identity, offset: 0, state: 'uploading', expiresAt: new Date(Date.now() + 86400000).toISOString() }
      slots.set(id, value)
      if (loseCreate) { loseCreate = false; throw new Error('reply lost') }
      return structuredClone(value)
    }
    const value = slots.get(id)
    if (!value) throw { code: -32602, data: { reason: 'upload_not_found' } }
    if (method === '_monkeyai/uploads/complete') {
      assert.equal(value.offset, value.size)
      assert.ok((params._meta as { operationId: string }).operationId)
      value.state = 'completed'; value.fileRef = { ...identity, sessionId: 'session', path: `.monkeyai/uploads/upload-${id}/content.png` }
    }
    if (method === '_monkeyai/uploads/cancel') { slots.delete(id); return {} }
    return structuredClone(value)
  } } as unknown as ClientContext
  const loader = createSourceLoader({ '@/services/host': { host: { uploads: native } }, './operations': {
    requestWithRecovery: (a: ClientContext, method: string, params: Record<string, unknown>) => a.request(method, { ...params, _meta: { operationId: randomUUID() } }),
    acknowledgeOperation: async () => {}, clientOperations: { getSnapshot: () => ({ entries: [] }) },
  } })
  const { ClientUploads, queueAttachments } = loader.load(loader.source('services/acp/uploads.ts')) as typeof import('../src/services/acp/uploads')
  const client = new ClientUploads(native, storage)
  client.attach(agent, target, support)
  t.after(() => client.detach())
  return { client, queueAttachments, native, storage, agent, slots, calls, sends, released, forgotten, loseCreate: () => { loseCreate = true }, failSend: () => { failSend = true } }
}

test('reused attachments submit only their device reference and never touch native upload sources', async t => {
  const f = fixture(t)
  f.native.prepare = async () => { throw new Error('must not read controller file') }
  const fileRef = { ...identity, sessionId: 'session', path: 'old.png' }
  const input: SessionQueueRequest = { sessionId: 'session', action: 'add', id: randomUUID(), text: 'again', attachments: f.queueAttachments([{ name: 'old.png', uri: 'file:///C:/work/old.png', fileRef }]) }
  const prepared = await f.client.prepare(f.agent, input)
  assert.deepEqual(prepared, { ...input, attachments: [{ name: 'old.png', fileRef }] })
  await f.client.acknowledge(prepared)
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.sends, [])
  assert.deepEqual(f.forgotten, [])
})

test('all reused references are checked before uploading any newly selected file', async t => {
  const f = fixture(t)
  f.native.prepare = async () => { throw new Error('must validate first') }
  for (const change of [{ machineId: randomUUID() }, { serverId: randomUUID() }, { userId: randomUUID() }, { sessionId: 'other' }]) {
    const input: SessionQueueRequest = { sessionId: 'session', action: 'add', id: randomUUID(), text: 'again', attachments: [{ uri, name: 'photo.png' }, { name: 'old.png', fileRef: { ...identity, sessionId: 'session', path: 'old.png', ...change } }] }
    await assert.rejects(f.client.prepare(f.agent, input), /device_target_changed/)
  }
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.sends, [])
})

test('reusing a file requires an explicit negotiated capability', async t => {
  const f = fixture(t)
  f.client.attach(f.agent, target, { ...support, fileReferences: false })
  const input: SessionQueueRequest = { sessionId: 'session', action: 'add', id: randomUUID(), text: 'again', attachments: [{ name: 'old.png', fileRef: { ...identity, sessionId: 'session', path: 'old.png' } }] }
  await assert.rejects(f.client.prepare(f.agent, input), /uploads_unavailable/)
  assert.deepEqual(f.calls, [])
})

test('slot identity is committed before RPC and the message contains only completed upload references', async t => {
  const f = fixture(t)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  f.storage.beforeWrite = () => gate
  const pending = f.client.prepare(f.agent, message())
  await settle()
  assert.deepEqual(f.calls, [])
  release()
  const prepared = await pending
  assert.ok('attachments' in prepared)
  const file = prepared.attachments![0]
  assert.ok('uploadId' in file)
  assert.equal('uri' in file, false)
  assert.equal([...f.storage.records.values()][0].completed?.state, 'completed')
  assert.deepEqual(f.calls, ['_monkeyai/uploads/create', '_monkeyai/uploads/complete'])
  assert.equal(f.sends.length, 1)
  assert.equal(f.sends[0].offset, 0)
  await f.client.acknowledge(prepared)
  assert.equal(f.storage.records.size, 0)
  assert.deepEqual(f.forgotten, [uri])
  assert.equal(f.slots.size, 0)
})

test('an interrupted upload resumes the original slot at its acknowledged offset', async t => {
  const f = fixture(t)
  f.failSend()
  await assert.rejects(f.client.prepare(f.agent, message()), /network unavailable/)
  const id = [...f.storage.records.values()][0].uploadId
  f.client.detach(); f.client.attach(f.agent, target, support)
  const prepared = await f.client.prepare(f.agent, message())
  assert.ok('attachments' in prepared)
  assert.equal((prepared.attachments![0] as { uploadId: string }).uploadId, id)
  assert.deepEqual(f.sends.map(value => value.offset), [0, 4])
  assert.equal(f.calls.filter(value => value === '_monkeyai/uploads/create').length, 1)
  assert.equal(f.calls.includes('_monkeyai/session/queue'), false)
})

test('a lost creation reply queries the stored slot instead of allocating another upload', async t => {
  const f = fixture(t)
  f.loseCreate()
  await assert.rejects(f.client.prepare(f.agent, message()), /reply lost/)
  const id = [...f.storage.records.values()][0].uploadId
  assert.equal([...f.storage.records.values()][0].created, false)
  const result = await f.client.prepare(f.agent, message())
  assert.ok('attachments' in result)
  assert.equal((result.attachments![0] as { uploadId: string }).uploadId, id)
  assert.equal(f.calls.filter(value => value === '_monkeyai/uploads/create').length, 1)
})

test('storage failure prevents allocation and a remote file URI never reaches the native reader', async t => {
  const f = fixture(t)
  f.storage.beforeWrite = async () => { throw new Error('storage unavailable') }
  await assert.rejects(f.client.prepare(f.agent, message()), /storage unavailable/)
  assert.deepEqual(f.calls, [])
  let reads = 0
  f.native.prepare = async () => { reads++; throw new Error('must not read') }
  const request = message()
  if ('attachments' in request) request.attachments = [{ uri: 'file:///another-computer/private.txt', name: 'private.txt' }]
  await assert.rejects(f.client.prepare(f.agent, request), /upload_source_unavailable/)
  assert.equal(reads, 0)
})

test('a target change while opening the source cannot create a slot in the next target', async t => {
  const f = fixture(t)
  let release!: (value: Awaited<ReturnType<HostUploads['prepare']>>) => void
  f.native.prepare = () => new Promise(resolve => { release = resolve })
  const pending = f.client.prepare(f.agent, message())
  await settle()
  const rejected = assert.rejects(pending, /device_target_changed/)
  f.client.attach(f.agent, { ...target, machineId: randomUUID() }, support)
  release({ sourceId: randomUUID(), name: 'photo.png', size: 10, sha256: 'a'.repeat(64) })
  await rejected
  assert.deepEqual(f.calls, [])
  assert.equal(f.storage.records.size, 0)
  assert.equal(f.released.length, 1)
})

test('completed slots are verified against the target and are not uploaded again', async t => {
  const f = fixture(t)
  await f.client.prepare(f.agent, message())
  await f.client.prepare(f.agent, message())
  assert.equal(f.sends.length, 1)
  const slot = [...f.slots.values()][0]
  slot.target = { ...identity, machineId: randomUUID() }
  assert.notEqual(deviceKey(slot.target), deviceKey(identity))
  await assert.rejects(f.client.prepare(f.agent, message()), /invalid_upload_response/)
  assert.equal(f.sends.length, 1)
})

test('unsupported remote capabilities disable uploads and local messages keep their original path', async t => {
  const f = fixture(t)
  f.client.attach(f.agent, target, undefined)
  assert.equal(f.client.getSnapshot().available, false)
  await assert.rejects(f.client.prepare(f.agent, message()), /uploads_unavailable/)
  f.client.attach(f.agent, { ...target, transport: 'local' }, undefined)
  const local = message()
  assert.equal(await f.client.prepare(f.agent, local), local)
})

test('removing an unsent attachment releases its local snapshot and remote slot', async t => {
  const f = fixture(t)
  await f.client.prepare(f.agent, message())
  await f.client.discard(uri)
  assert.equal(f.storage.records.size, 0)
  assert.equal(f.slots.size, 0)
  assert.deepEqual(f.forgotten, [uri])
  await f.client.discard('file:///unselected.txt')
  assert.deepEqual(f.forgotten, [uri])
})

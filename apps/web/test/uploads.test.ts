/**
 * [INPUT]: 依赖实际上传协调器、可控原生发送器、持久记录与 ACP 替身。
 * [OUTPUT]: 验证先记录后请求、续传、确认丢失、目标变更、逐块进度、消息附件转换与设计文件跨重连回收。
 * [POS]: 控制端上传业务回归；不把自动重发消息作为恢复手段。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { HostUploads, UploadProgress, UploadSendRequest } from '@monkeyai/host-bridge'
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
  let chunkListener: ((progress: UploadProgress) => void) | undefined
  const native: HostUploads = {
    prepare: async () => ({ sourceId: randomUUID(), name: 'photo.png', size: 10, sha256: 'a'.repeat(64) }),
    send: async request => {
      sends.push(request)
      // 宿主逐块通知：先确认到 4 字节，失败就停在那里，否则继续到文件末尾
      chunkListener?.({ sourceId: request.sourceId, sessionId: request.sessionId, uploadId: request.uploadId, offset: 4, size: 10 })
      slots.get(request.uploadId)!.offset = failSend ? 4 : 10
      if (failSend) { failSend = false; throw new Error('network unavailable') }
      chunkListener?.({ sourceId: request.sourceId, sessionId: request.sessionId, uploadId: request.uploadId, offset: 10, size: 10 })
    },
    release: async id => { released.push(id) }, forget: async value => { forgotten.push(value) },
    onProgress: listener => { chunkListener = listener; return () => { chunkListener = undefined } },
  }
  const agent = { request: async (method: string, params: Record<string, unknown>) => {
    calls.push(method)
    const id = params.uploadId as string
    if (method === '_monkeyai/uploads/create') {
      const value: UploadSnapshot = { ...(params.purpose ? { purpose: params.purpose as 'design-import' | 'design-export' } : {}), uploadId: id, sessionId: 'session', name: String(params.name), size: Number(params.size), sha256: String(params.sha256), target: identity, offset: 0, state: 'uploading', expiresAt: new Date(Date.now() + 86400000).toISOString() }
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

test('upload progress follows host chunk receipts per file and ends at the full size', async t => {
  const f = fixture(t)
  const seen: { index: number; count: number; sent: number; total: number }[] = []
  const second = 'monkeyai-upload-source:' + randomUUID()
  const request: SessionQueueRequest = { sessionId: 'session', action: 'add', id: randomUUID(), text: 'two files', attachments: [{ uri, name: 'photo.png' }, { name: 'old.png', fileRef: { ...identity, sessionId: 'session', path: 'old.png' } }, { uri: second, name: 'photo.png' }] }
  await f.client.prepare(f.agent, request, progress => seen.push(progress))
  // 已存设备的引用不算待上传文件；两个本机文件按序号上报，每个都从 0 起、经宿主确认的 4 字节到 10 字节收尾
  assert.deepEqual(seen.filter(item => item.index === 1).map(item => item.sent), [0, 0, 4, 10, 10])
  assert.deepEqual(seen.filter(item => item.index === 2).map(item => item.sent), [0, 0, 4, 10, 10])
  assert.ok(seen.every(item => item.count === 2 && item.total === 10))
  assert.equal(seen.findIndex(item => item.index === 2) > seen.map(item => item.index).lastIndexOf(1), true, 'files upload one after another')

  // 续传：新文件第一次在 4 字节处中断，重试从已确认的 4 字节继续，而不是从 0 重传
  const third = 'monkeyai-upload-source:' + randomUUID()
  const retry = (): SessionQueueRequest => ({ sessionId: 'session', action: 'add', id: randomUUID(), text: 'retry', attachments: [{ uri: third, name: 'photo.png' }] })
  f.failSend()
  const resumed: number[] = []
  await assert.rejects(f.client.prepare(f.agent, retry(), progress => resumed.push(progress.sent)), /network unavailable/)
  f.client.detach(); f.client.attach(f.agent, target, support)
  await f.client.prepare(f.agent, retry(), progress => resumed.push(progress.sent))
  assert.deepEqual(resumed, [0, 0, 4, 0, 4, 4, 10, 10])
})


test('design Blob staging reuses create, native send and completion, then releases the completed slot', async t => {
  const f = fixture(t), data = Buffer.alloc(2 * 1024 * 1024 + 7, 31), parts: Uint8Array[] = []
  let finished = false
  f.client.attach(f.agent, target, { ...support, design: { importMaxBytes: 30 * 1024 * 1024, exportMaxBytes: 16 * 1024 ** 3 } })
  f.native.stageBegin = async request => { assert.equal(request.size, data.length); assert.equal(request.purpose, 'design-export'); return uri }
  f.native.stageAppend = async (source, offset, bytes) => { assert.equal(source, uri); assert.equal(offset, parts.reduce((n, part) => n + part.length, 0)); assert.ok(bytes.length <= 1024 * 1024); parts.push(bytes) }
  f.native.stageFinish = async () => { finished = true }
  f.native.prepare = async () => { assert.equal(finished, true); return { sourceId: randomUUID(), name: 'export.mp4', size: data.length, sha256: 'a'.repeat(64) } }
  f.native.send = async request => { f.sends.push(request); const slot = f.slots.get(request.uploadId)!; slot.offset = slot.size }
  const upload = await f.client.uploadBlob(f.agent, 'session', new Blob([data]), 'export.mp4', 'design-export', new AbortController().signal)
  assert.deepEqual(Buffer.concat(parts), data)
  assert.equal(f.sends.length, 1)
  assert.equal(f.slots.get(upload.uploadId)?.purpose, 'design-export')
  assert.equal(f.slots.get(upload.uploadId)?.state, 'completed')
  assert.equal(f.calls.filter(call => call === '_monkeyai/uploads/complete').length, 1)
  await upload.dispose()
  assert.equal(f.slots.size, 0)
  assert.equal(f.storage.records.size, 0)
  assert.deepEqual(f.forgotten, [uri])
})


test('cancelling generated media stops the native sender and does not complete or import the slot', async t => {
  const f = fixture(t), abort = new AbortController(), data = new Blob(['0123456789'])
  let cancel!: () => void, sent!: () => void
  const started = new Promise<void>(resolve => { sent = resolve })
  f.client.attach(f.agent, target, { ...support, design: { importMaxBytes: 30 * 1024 * 1024, exportMaxBytes: 16 * 1024 ** 3 } })
  f.native.stageBegin = async () => uri; f.native.stageAppend = async () => {}; f.native.stageFinish = async () => {}
  f.native.send = async () => { sent(); await new Promise<void>(resolve => { cancel = resolve }); throw new Error('upload_transfer_failed') }
  f.native.cancel = async () => { cancel() }
  const failed = assert.rejects(f.client.uploadBlob(f.agent, 'session', data, 'photo.png', 'design-import', abort.signal), { name: 'AbortError' })
  await started; abort.abort(); await failed
  assert.ok(!f.calls.includes('_monkeyai/uploads/complete'))
  assert.equal(f.slots.size, 0)
  assert.deepEqual(f.forgotten, [uri])
})

for (const next of ['same-device', 'other-device', 'disconnected'] as const) test(`finished design sources are released after connection changes: ${next}`, async t => {
  const f = fixture(t)
  const designSupport = { ...support, design: { importMaxBytes: 30 * 1024 * 1024, exportMaxBytes: 16 * 1024 ** 3 } }
  f.client.attach(f.agent, target, designSupport)
  f.native.stageBegin = async () => uri; f.native.stageAppend = async () => {}; f.native.stageFinish = async () => {}
  const upload = await f.client.uploadBlob(f.agent, 'session', new Blob(['0123456789']), 'photo.png', 'design-import', new AbortController().signal)
  let foreignCalls = 0
  if (next === 'same-device') f.client.attach(f.agent, target, designSupport)
  else if (next === 'other-device') f.client.attach({ request: async () => { foreignCalls++ } } as unknown as ClientContext, { ...target, machineId: randomUUID() }, designSupport)
  else f.client.detach()
  await upload.dispose()
  assert.deepEqual(f.forgotten, [uri], 'a completed Blob no longer needs its native source')
  assert.equal(f.storage.records.size, 0)
  assert.equal(f.slots.size, next === 'same-device' ? 0 : 1, 'remote cleanup may use only the original device')
  assert.equal(foreignCalls, 0)
})

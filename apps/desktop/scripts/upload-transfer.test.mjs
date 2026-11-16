/**
 * [INPUT]: 依赖真实临时文件、原生附件快照、分块发送器和可控网络。
 * [OUTPUT]: 验证快照恢复、目标隔离、流式字节、逐块进度、票据轮换与关闭取消。
 * [POS]: Desktop 上传的文件与网络边界回归，不读取用户目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { UploadSelections } from '../src/main/upload-selections.ts'
import { UploadTransfer } from '../src/main/upload-transfer.ts'
import { UPLOAD_FILE_BYTES_MAX } from '@monkeyai/protocol'

const target = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }
async function fixture(t, data = Buffer.from('selected file')) {
  const dir = await mkdtemp(join(tmpdir(), 'monkeyai-upload-client-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const original = join(dir, '本机图片.png')
  await writeFile(original, data)
  const selections = new UploadSelections(dir)
  const [file] = await selections.remember(target, [{ uri: pathToFileURL(original).href, name: '截图.png' }], () => {})
  return { dir, original, selections, file, data }
}
const endpoint = (token = 'first-ticket', identity = target) => ({ httpBase: `https://control.test/api/v1/endpoints/${identity.machineId}/proxy/`, token, target: { ...identity, transport: 'relay', name: 'Win' } })

test('selected bytes survive source removal and process restart without exposing a local path', async t => {
  const f = await fixture(t)
  assert.match(f.file.uri, /^monkeyai-upload-source:/)
  assert.equal(f.file.uri.includes(f.dir), false)
  await rm(f.original)
  const reopened = new UploadSelections(f.dir)
  const record = await reopened.resolve(target, f.file.uri)
  assert.deepEqual(await readFile(reopened.path(record)), f.data)
  assert.equal(record.sha256, createHash('sha256').update(f.data).digest('hex'))
  await assert.rejects(reopened.resolve({ ...target, machineId: randomUUID() }, f.file.uri), /upload_source_unavailable/)
  await assert.rejects(reopened.resolve(target, pathToFileURL(f.original).href), /upload_source_unavailable/)
})

test('account changes during snapshot copying remove the incomplete snapshot', async t => {
  const f = await fixture(t, Buffer.alloc(200_000, 7))
  let checks = 0
  await assert.rejects(f.selections.remember(target, [{ uri: pathToFileURL(f.original).href, name: 'copy.png' }], () => { if (++checks === 4) throw new Error('device_target_changed') }), /device_target_changed/)
  assert.equal((await readdir(join(f.dir, 'controller', 'upload-sources'))).length, 1)
})

test('oversized input is rejected before copying and unfinished snapshots are reclaimed', async t => {
  const f = await fixture(t)
  await truncate(f.original, UPLOAD_FILE_BYTES_MAX + 1)
  await assert.rejects(f.selections.remember(target, [{ uri: pathToFileURL(f.original).href, name: 'large.bin' }], () => {}), /upload_too_large/)
  const orphan = join(f.dir, 'controller', 'upload-sources', randomUUID())
  await mkdir(orphan)
  await writeFile(join(orphan, 'content.bin'), 'interrupted snapshot')
  await writeFile(f.original, 'new')
  await f.selections.remember(target, [{ uri: pathToFileURL(f.original).href, name: 'new.txt' }], () => {})
  await assert.rejects(readFile(join(orphan, 'content.bin')), { code: 'ENOENT' })
})

for (const scheme of ['http', 'https']) test(`${scheme} sender uses negotiated chunks and obtains the current ticket for each request`, async t => {
  const f = await fixture(t, Buffer.alloc(2 * 1024 * 1024 + 17, 19)), chunks = [], urls = [], tokens = [], progress = []
  const httpBase = endpoint().httpBase.replace('https:', scheme + ':')
  let offset = 0, ticket = 0
  const service = new UploadTransfer({ target, selections: f.selections, assertCurrent: () => {}, endpoint: async () => ({ ...endpoint(`ticket-${++ticket}`), httpBase }), progress: event => { progress.push(event); if (progress.length === 1) throw new Error('listener failure must not stop the transfer') }, fetch: async (url, options) => {
    urls.push(url); tokens.push(options.headers.Authorization)
    assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'omit')
    assert.equal(options.headers['Upload-Offset'], String(offset))
    const chunk = Buffer.from(options.body)
    assert.ok(chunk.length <= 256 * 1024)
    chunks.push(chunk); offset += chunk.length
    return new Response(null, { status: 204, headers: { 'Upload-Offset': String(offset), 'Upload-Length': String(f.data.length), 'Upload-State': 'uploading' } })
  } })
  t.after(() => service.close())
  const source = await service.prepare(f.file.uri), uploadId = randomUUID()
  await service.send({ sourceId: source.sourceId, sessionId: 'session', uploadId, offset: 0, chunkBytes: 256 * 1024 })
  assert.deepEqual(Buffer.concat(chunks), f.data)
  assert.equal(chunks.length, 9)
  assert.equal(new Set(tokens).size, chunks.length)
  assert.ok(urls.every(url => url === httpBase + 'uploads/' + uploadId))
  // 每块被确认后上报一次累计字节数，最后一次等于文件大小；进度监听器抛错不影响传输
  assert.deepEqual(progress.map(event => event.offset), chunks.map((_, index) => chunks.slice(0, index + 1).reduce((sum, chunk) => sum + chunk.length, 0)))
  assert.ok(progress.every(event => event.sourceId === source.sourceId && event.sessionId === 'session' && event.uploadId === uploadId && event.size === f.data.length))
  await assert.rejects(service.send({ sourceId: source.sourceId, sessionId: 'session', uploadId, offset: 0 }), /upload_source_unavailable/)
})

test('a resumed transfer starts at the acknowledged offset and never reads another target', async t => {
  const f = await fixture(t, Buffer.from('first chunk followed by remaining bytes')), chunks = []
  let wrongTarget = false
  const service = new UploadTransfer({ target, selections: f.selections, assertCurrent: () => {}, endpoint: async () => endpoint('ticket', wrongTarget ? { ...target, machineId: randomUUID() } : target), fetch: async (_url, options) => {
    chunks.push(Buffer.from(options.body))
    assert.equal(options.headers['Upload-Offset'], '12')
    return new Response(null, { status: 204, headers: { 'Upload-Offset': String(f.data.length), 'Upload-Length': String(f.data.length), 'Upload-State': 'uploading' } })
  } })
  t.after(() => service.close())
  const source = await service.prepare(f.file.uri)
  await service.send({ sourceId: source.sourceId, sessionId: 'session', uploadId: randomUUID(), offset: 12 })
  assert.deepEqual(Buffer.concat(chunks), f.data.subarray(12))
  wrongTarget = true
  const next = await service.prepare(f.file.uri)
  await assert.rejects(service.send({ sourceId: next.sourceId, sessionId: 'session', uploadId: randomUUID(), offset: 0 }), /device_target_changed/)
  assert.equal(chunks.length, 1)
})

test('closing the window aborts an outstanding request and closes the file handle', async t => {
  const f = await fixture(t)
  // 等 fetch 真的被调用即可；数事件循环轮次不可靠：100 次 setImmediate 只有约 1ms，
  // 机器忙时文件读取还没回来，轮次就用完了，断言会假失败。
  let markEntered
  const entered = new Promise(resolve => { markEntered = resolve })
  const service = new UploadTransfer({ target, selections: f.selections, assertCurrent: () => {}, endpoint: async () => endpoint(), fetch: (_url, options) => new Promise((_resolve, reject) => {
    markEntered()
    options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  }) })
  const source = await service.prepare(f.file.uri)
  const send = service.send({ sourceId: source.sourceId, sessionId: 'session', uploadId: randomUUID(), offset: 0 })
  const rejected = assert.rejects(send, /upload_source_unavailable/)
  let timer
  // 真出问题时仍然要失败，而不是挂到 CI 超时
  const deadline = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('request never reached fetch')), 10_000) })
  try { await Promise.race([entered, deadline]) } finally { clearTimeout(timer) }
  await service.close(); await rejected
  await f.selections.forget(target, f.file.uri)
  await assert.rejects(service.prepare(f.file.uri), /upload_source_unavailable/)
})

test('offset conflicts and malformed receipts stop without replaying a chunk', async t => {
  for (const status of [409, 204]) {
    const f = await fixture(t), requests = []
    const service = new UploadTransfer({ target, selections: f.selections, assertCurrent: () => {}, endpoint: async () => endpoint(), fetch: async (_url, options) => {
      requests.push(options)
      return new Response(null, { status, headers: { 'Upload-Offset': '999999' } })
    } })
    const source = await service.prepare(f.file.uri)
    await assert.rejects(service.send({ sourceId: source.sourceId, sessionId: 'session', uploadId: randomUUID(), offset: 0 }), status === 409 ? /upload_offset_mismatch/ : /invalid_upload_response/)
    assert.equal(requests.length, 1)
    await service.close()
  }
})


test('browser media is staged in bounded chunks and sent by the existing native uploader', async t => {
  const f = await fixture(t), data = Buffer.alloc(2 * 1024 * 1024 + 19, 37), chunks = []
  const service = new UploadTransfer({ target, selections: f.selections, endpoint: async () => endpoint(), assertCurrent() {}, fetch: async (url, init) => {
    assert.ok(url.includes('/uploads/'))
    assert.equal(init.headers['X-MonkeyAI-Upload-ID'], undefined)
    const bytes = Buffer.from(init.body); chunks.push(bytes)
    return new Response(null, { status: 204, headers: { 'Upload-Offset': String(Number(init.headers['Upload-Offset']) + bytes.length), 'Upload-Length': String(data.length), 'Upload-State': 'uploading' } })
  } })
  t.after(() => service.close())
  const uri = await service.stageBegin({ name: 'export.mp4', size: data.length, purpose: 'design-export' })
  await assert.rejects(service.stageAppend(uri, 0, Buffer.alloc(1024 * 1024 + 1)), /invalid_upload_request/)
  await assert.rejects(service.stageFinish(uri), /invalid_upload_request/)
  for (let offset = 0; offset < data.length; offset += 1024 * 1024) await service.stageAppend(uri, offset, data.subarray(offset, offset + 1024 * 1024))
  await service.stageFinish(uri)
  const record = await f.selections.resolve(target, uri)
  assert.equal(record.purpose, 'design-export')
  assert.equal(record.sha256, createHash('sha256').update(data).digest('hex'))
  const source = await service.prepare(uri)
  await service.send({ sourceId: source.sourceId, sessionId: 'session', uploadId: randomUUID(), offset: 0 })
  assert.deepEqual(Buffer.concat(chunks), data)
  await f.selections.forget(target, uri)
  await assert.rejects(f.selections.resolve(target, uri), /upload_source_unavailable/)
})

test('design staging enforces purpose limits, preserves chat quota, and cleans up on close', async t => {
  const f = await fixture(t)
  const service = new UploadTransfer({ target, selections: f.selections, endpoint: async () => endpoint(), assertCurrent() {}, fetch: async () => assert.fail('no network') })
  t.after(() => service.close())
  await assert.rejects(service.stageBegin({ name: 'video.mp4', size: 30 * 1024 * 1024 + 1, purpose: 'design-import' }), /invalid_upload_request/)
  const uri = await service.stageBegin({ name: 'export.mp4', size: 16 * 1024 ** 3, purpose: 'design-export' })
  await assert.rejects(service.stageBegin({ name: 'export.mp4', size: 16 * 1024 ** 3 + 1, purpose: 'design-export' }), /invalid_upload_request/)
  await f.selections.remember(target, [{ name: 'chat.png', uri: pathToFileURL(f.original).href }], () => {})
  await service.close()
  await assert.rejects(f.selections.resolve(target, uri), /upload_source_unavailable/)
  assert.equal((await readdir(join(f.dir, 'controller', 'upload-sources'))).length, 2)
})


test('cancelling one upload aborts its native request without closing other sources', async t => {
  const f = await fixture(t), entered = Promise.withResolvers()
  let block = true
  const service = new UploadTransfer({ target, selections: f.selections, endpoint: async () => endpoint(), assertCurrent() {}, fetch: async (_url, init) => {
    if (block) { entered.resolve(); await new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })) }
    return new Response(null, { status: 204, headers: { 'Upload-Offset': String(f.data.length), 'Upload-Length': String(f.data.length), 'Upload-State': 'uploading' } })
  } })
  t.after(() => service.close())
  const first = await service.prepare(f.file.uri), second = await service.prepare(f.file.uri)
  const failed = assert.rejects(service.send({ sourceId: first.sourceId, sessionId: 'session', uploadId: randomUUID(), offset: 0 }), /upload_transfer_failed/)
  await entered.promise
  await service.cancel(first.sourceId)
  await failed
  block = false
  await service.send({ sourceId: second.sourceId, sessionId: 'session', uploadId: randomUUID(), offset: 0 })
})

/**
 * [INPUT]: 依赖真实工作区文件、画布上传与可信操作上下文。
 * [OUTPUT]: 验证分块、格式、用途预算及远程完成槽位的消费与归属。
 * [POS]: 媒体导入边界回归；远程文件生命周期仍归 runtime。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { canvasCommandContext } from './command-context.ts'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, writeFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CANVAS_EXPORT_CHUNK_BYTES, MAX_CANVAS_EXPORT_BYTES } from '@monkeyai/protocol'
import { CanvasExportUploads } from './export-uploads.ts'

function setup(t: test.TestContext) {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-export-upload-'))
  const location = { workspace, canvasId: 'canvas' }, uploads = new CanvasExportUploads()
  const ids: string[] = []
  t.after(() => { for (const id of ids) uploads.cancel('s', location, id); rmSync(workspace, { recursive: true, force: true }) })
  const begin = (format: 'mp4' | 'webm' | 'wav', bytes: number) => { const id = uploads.begin('s', location, format, bytes); ids.push(id); return id }
  return { uploads, location, begin, files: () => readdirSync(join(workspace, '.monkeyai/media/exports')) }
}
const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.from('content')])

test('export uploads require ordered bounded chunks and a complete file before commit', async t => {
  const h = setup(t), id = h.begin('mp4', mp4.length)
  assert.throws(() => h.uploads.append('s', h.location, id, 1, mp4.toString('base64')))
  assert.throws(() => h.uploads.append('s', h.location, id, 0, '%%%'))
  assert.throws(() => h.uploads.append('s', h.location, id, 0, Buffer.alloc(CANVAS_EXPORT_CHUNK_BYTES + 1).toString('base64')))
  assert.equal(h.uploads.append('s', h.location, id, 0, mp4.subarray(0, 3).toString('base64')), 3)
  await assert.rejects(h.uploads.consume('s', h.location, id, 'video', async () => assert.fail('不能创建半成品节点')))
  assert.throws(() => h.uploads.append('s', h.location, id, 0, mp4.toString('base64')))
  h.uploads.append('s', h.location, id, 3, mp4.subarray(3).toString('base64'))
  let consumed = ''
  assert.equal(await h.uploads.consume('s', h.location, id, 'video', async path => { consumed = path; assert.deepEqual(readFileSync(path), mp4); return 'created' }), 'created')
  assert.equal(existsSync(consumed), false)
  await assert.rejects(h.uploads.consume('s', h.location, id, 'video', async () => 'duplicate'))
})

test('binary appends share the existing ordering and identity guards without changing legacy JSON appends', async t => {
  const h = setup(t), id = h.begin('mp4', mp4.length)
  assert.throws(() => h.uploads.appendBytes('other', h.location, id, 0, mp4))
  assert.throws(() => h.uploads.appendBytes('s', { ...h.location, canvasId: 'other' }, id, 0, mp4))
  assert.throws(() => h.uploads.appendBytes('s', h.location, id, 0, Buffer.alloc(0)))
  assert.throws(() => h.uploads.appendBytes('s', h.location, id, 0, Buffer.alloc(CANVAS_EXPORT_CHUNK_BYTES + 1)))
  assert.throws(() => h.uploads.appendBytes('s', h.location, id, 0, Buffer.alloc(mp4.length + 1)))
  assert.throws(() => h.uploads.appendBytes('s', h.location, id, Number.MAX_SAFE_INTEGER + 1, mp4))
  assert.equal(h.uploads.appendBytes('s', h.location, id, 0, mp4.subarray(0, 4)), 4)
  assert.throws(() => h.uploads.appendBytes('s', h.location, id, 0, mp4))
  assert.equal(h.uploads.append('s', h.location, id, 4, mp4.subarray(4, 8).toString('base64')), 8)
  h.uploads.appendBytes('s', h.location, id, 8, mp4.subarray(8))
  await h.uploads.consume('s', h.location, id, 'video', async path => assert.deepEqual(readFileSync(path), mp4))
  assert.deepEqual(h.files(), [])
})

test('upload credentials cannot cross sessions, canvases or media kinds', async t => {
  const h = setup(t), id = h.begin('mp4', mp4.length)
  assert.throws(() => h.uploads.append('other', h.location, id, 0, mp4.toString('base64')))
  assert.throws(() => h.uploads.cancel('other', h.location, id))
  assert.throws(() => h.uploads.append('s', { ...h.location, canvasId: 'other' }, id, 0, mp4.toString('base64')))
  h.uploads.append('s', h.location, id, 0, mp4.toString('base64'))
  await assert.rejects(h.uploads.consume('s', h.location, id, 'audio', async () => assert.fail()))
  h.uploads.cancel('s', h.location, id)
  assert.deepEqual(h.files(), [])
})

test('invalid signatures and failed commits clean up staged files without reusing credentials', async t => {
  const h = setup(t), invalid = h.begin('wav', mp4.length)
  h.uploads.append('s', h.location, invalid, 0, mp4.toString('base64'))
  await assert.rejects(h.uploads.consume('s', h.location, invalid, 'audio', async () => assert.fail()))
  assert.deepEqual(h.files(), [])
  const valid = h.begin('mp4', mp4.length)
  h.uploads.append('s', h.location, valid, 0, mp4.toString('base64'))
  await assert.rejects(h.uploads.consume('s', h.location, valid, 'video', async () => { throw new Error('canvas locked') }), /canvas locked/)
  assert.deepEqual(h.files(), [])
})

test('local import budget is enforced at begin and cannot be bypassed at project consumption', async t => {
  const h = setup(t), size = 30 * 1024 * 1024 + 1
  assert.throws(() => h.uploads.begin('s', h.location, 'wav', size, 'import'), (error: any) => error.data?.reason === 'canvas_media_too_large')
  const id = h.begin('mp4', size)
  const bytes = Buffer.alloc(size); mp4.copy(bytes)
  for (let offset = 0; offset < size; offset += CANVAS_EXPORT_CHUNK_BYTES) h.uploads.append('s', h.location, id, offset, bytes.subarray(offset, offset + CANVAS_EXPORT_CHUNK_BYTES).toString('base64'))
  await assert.rejects(h.uploads.consume('s', h.location, id, 'video', async () => assert.fail('不能绕过本地文件限制'), 30 * 1024 * 1024), (error: any) => error.data?.reason === 'canvas_media_too_large')
  h.uploads.cancel('s', h.location, id)
})

test('idle uploads expire and empty or unsafe total sizes never create files', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = setup(t)
  for (const size of [0, -1, NaN, Infinity, MAX_CANVAS_EXPORT_BYTES + 1]) assert.throws(() => h.begin('mp4', size))
  const id = h.begin('mp4', mp4.length)
  assert.equal(h.files().length, 1)
  t.mock.timers.tick(15 * 60_000)
  assert.deepEqual(h.files(), [])
  assert.throws(() => h.uploads.append('s', h.location, id, 0, mp4.toString('base64')))
})


test('remote commands consume only runtime verified completed slots and leave cleanup to runtime', async t => {
  const h = setup(t), id = randomUUID(), relative = `.monkeyai/uploads/upload-${id}/content.mp4`
  mkdirSync(join(h.location.workspace, `.monkeyai/uploads/upload-${id}`), { recursive: true })
  const path = join(h.location.workspace, relative)
  writeFileSync(path, mp4)
  const context = { operationId: randomUUID(), sessionId: 's', remote: true, uploads: { [id]: { path: relative, size: mp4.length, purpose: 'design-export' as const } } }
  await canvasCommandContext.run(context, async () => {
    assert.equal(await h.uploads.consume('s', h.location, id, 'video', async file => { assert.deepEqual(readFileSync(file), mp4); return 'copied' }), 'copied')
    assert.equal(existsSync(path), true)
    await assert.rejects(h.uploads.consume('other', h.location, id, 'video', async () => assert.fail()))
    await assert.rejects(h.uploads.consume('s', h.location, id, 'audio', async () => assert.fail()))
  })
  await canvasCommandContext.run({ ...context, uploads: {} }, async () => {
    await assert.rejects(h.uploads.consume('s', h.location, id, 'video', async () => assert.fail()))
  })
  await canvasCommandContext.run({ ...context, uploads: { [id]: { ...context.uploads[id]!, path: '../outside.mp4' } } }, async () => {
    await assert.rejects(h.uploads.consume('s', h.location, id, 'video', async () => assert.fail()))
  })
})

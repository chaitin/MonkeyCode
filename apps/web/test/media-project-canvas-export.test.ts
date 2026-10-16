import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { CANVAS_EXPORT_CHUNK_BYTES } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

function setup(request: (args: any) => Promise<any>) {
  const loader = createSourceLoader({ '@/services/design': { designCall: async (tool: string, args: any) => { assert.equal(tool, 'canvas_export_upload'); return request(args) } } })
  return loader.load(loader.source('features/design-canvas/media-project-canvas-export.ts')).withMediaProjectExportUpload as (sessionId: string, blob: Blob, format: 'mp4' | 'webm' | 'wav', signal: AbortSignal, commit: (id: string) => Promise<void>) => Promise<void>
}

test('exports larger than 30 MiB upload bounded chunks without recompression or a whole-file data URL', async () => {
  const bytes = Buffer.alloc(31 * 1024 * 1024 + 17, 42)
  const expected = createHash('sha256').update(bytes).digest('hex'), actual = createHash('sha256')
  let received = 0, chunks = 0, committed = false
  const upload = setup(async args => {
    assert.equal(args.sessionId, 's')
    if (args.action === 'begin') { assert.equal(args.bytes, bytes.length); assert.equal(args.format, 'mp4'); return { uploadId: 'upload' } }
    assert.equal(args.action, 'append')
    assert.equal(args.uploadId, 'upload')
    assert.equal(args.offset, received)
    const chunk = Buffer.from(args.data, 'base64')
    assert.ok(chunk.length <= CANVAS_EXPORT_CHUNK_BYTES)
    actual.update(chunk); received += chunk.length; chunks++
    return { receivedBytes: received }
  })
  await upload('s', new Blob([bytes], { type: 'video/mp4' }), 'mp4', new AbortController().signal, async id => {
    assert.equal(id, 'upload'); assert.equal(received, bytes.length); assert.equal(actual.digest('hex'), expected); committed = true
  })
  assert.ok(committed)
  assert.equal(chunks, Math.ceil(bytes.length / CANVAS_EXPORT_CHUNK_BYTES))
})

for (const kind of ['transfer', 'commit', 'cancel'] as const) test(`${kind} failure cleans the pending upload and never creates a partial canvas file`, async () => {
  const actions: string[] = [], controller = new AbortController()
  let committed = false
  const upload = setup(async args => {
    actions.push(args.action)
    if (args.action === 'begin') return { uploadId: 'upload' }
    if (args.action === 'append') {
      if (kind === 'transfer') throw new Error('write failed')
      if (kind === 'cancel') controller.abort()
    }
    return {}
  })
  await assert.rejects(upload('s', new Blob(['media']), 'wav', controller.signal, async () => {
    committed = true
    throw new Error('canvas locked')
  }), kind === 'cancel' ? { name: 'AbortError' } : new RegExp(kind === 'transfer' ? 'write failed' : 'canvas locked'))
  assert.equal(committed, kind === 'commit')
  assert.deepEqual(actions, ['begin', 'append', 'cancel'])
})

test('already cancelled or empty exports do not start a transfer', async () => {
  const upload = setup(async () => assert.fail('不能开始传输'))
  const controller = new AbortController(); controller.abort()
  await assert.rejects(upload('s', new Blob(['media']), 'mp4', controller.signal, async () => {}), { name: 'AbortError' })
  await assert.rejects(upload('s', new Blob([]), 'mp4', new AbortController().signal, async () => {}), /为空/)
})

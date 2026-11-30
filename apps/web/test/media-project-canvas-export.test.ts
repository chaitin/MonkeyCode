/**
 * [INPUT]: 依赖媒体导出适配器、Blob 与设计传输替身。
 * [OUTPUT]: 验证本机原字节上传、远程槽位复用及提交结果未知时保留来源。
 * [POS]: 媒体工程写回的行为回归；原生实际传输另由宿主测试验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { CANVAS_EXPORT_CHUNK_BYTES } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

function setup(request: (args: any) => Promise<any>) {
  const loader = createSourceLoader({ '@/services/design': { uploadRemoteDesignMedia: async () => null,
    designCall: async (tool: string, args: any) => { assert.equal(tool, 'canvas_export_upload'); assert.notEqual(args.action, 'append'); return request(args) },
    designUploadChunk: async (sessionId: string, uploadId: string, offset: number, body: Blob, signal: AbortSignal) => {
      assert.ok(body instanceof Blob); signal.throwIfAborted()
      return request({ sessionId, uploadId, offset, action: 'binary', data: new Uint8Array(await body.arrayBuffer()) })
    },
  } })
  return loader.load(loader.source('features/design-canvas/media-project-canvas-export.ts')).withMediaProjectExportUpload as (sessionId: string, blob: Blob, format: 'mp4' | 'webm' | 'wav', signal: AbortSignal, commit: (id: string) => Promise<void>) => Promise<void>
}

test('exports larger than 30 MiB upload bounded chunks without recompression or a whole-file data URL', async () => {
  const bytes = Buffer.alloc(31 * 1024 * 1024 + 17, 42)
  const expected = createHash('sha256').update(bytes).digest('hex'), actual = createHash('sha256')
  let received = 0, chunks = 0, committed = false
  const upload = setup(async args => {
    assert.equal(args.sessionId, 's')
    if (args.action === 'begin') { assert.equal(args.bytes, bytes.length); assert.equal(args.format, 'mp4'); return { uploadId: 'upload' } }
    assert.equal(args.action, 'binary')
    assert.equal(args.uploadId, 'upload')
    assert.equal(args.offset, received)
    assert.ok(args.data instanceof Uint8Array)
    const chunk = Buffer.from(args.data)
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
    if (args.action === 'binary') {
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
  assert.deepEqual(actions, ['begin', 'binary', 'cancel'])
})

test('88-second extracted WAV uploads unchanged with import limits and a small request per chunk', async () => {
  const bytes = Buffer.alloc(88 * 48_000 * 2 * 2 + 44, 42)
  const received: Buffer[] = [], requests: any[] = []
  const loader = createSourceLoader({ '@/services/design': { uploadRemoteDesignMedia: async () => null, designCall: async (tool: string, args: any) => {
    assert.equal(tool, 'canvas_export_upload'); requests.push(args)
    assert.ok(Buffer.byteLength(JSON.stringify(args)) < 1024 * 1024)
    assert.equal(args.action, 'begin'); return { uploadId: 'audio' }
  }, designUploadChunk: async (sessionId: string, uploadId: string, offset: number, chunk: Blob) => {
    assert.equal(sessionId, 's'); assert.equal(uploadId, 'audio')
    assert.equal(offset, received.reduce((total, part) => total + part.length, 0))
    assert.ok(chunk.size <= CANVAS_EXPORT_CHUNK_BYTES)
    received.push(Buffer.from(await chunk.arrayBuffer()))
  } } })
  const { withCanvasMediaFile } = loader.load(loader.source('features/design-canvas/media-project-canvas-export.ts'))
  const result = await withCanvasMediaFile('canvas_import_audio', 's', new Blob([bytes]), 'audio/wav', new AbortController().signal, async (id: string) => { assert.equal(id, 'audio'); return 'done' })
  assert.equal(result, 'done')
  assert.equal(requests[0].purpose, 'import')
  assert.equal(requests[0].format, 'wav')
  assert.deepEqual(Buffer.concat(received), bytes)
  requests.length = 0
  await assert.rejects(withCanvasMediaFile('canvas_import_audio', 's', new Blob([Buffer.alloc(30 * 1024 * 1024 + 1)]), 'audio/wav', new AbortController().signal, async () => {}), { key: 'mediaExport.errors.importSize', values: { mib: 30 } })
  assert.equal(requests.length, 0, '超出本地导入限制时不开始上传')
})

test('both separation uploads are cancelled if the second upload or the atomic commit fails', async () => {
  for (const failure of ['transfer', 'commit']) {
    const actions: any[] = []
    const loader = createSourceLoader({ '@/services/design': { uploadRemoteDesignMedia: async () => null, designCall: async (_tool: string, args: any) => {
      actions.push(args)
      if (args.action === 'begin') return { uploadId: args.format }
      assert.equal(args.action, 'cancel'); return {}
    }, designUploadChunk: async (_sessionId: string, uploadId: string) => {
      actions.push({ action: 'binary', uploadId })
      if (uploadId === 'wav' && failure === 'transfer') throw new Error('transfer failed')
    } } })
    const { withCanvasMediaFile } = loader.load(loader.source('features/design-canvas/media-project-canvas-export.ts'))
    const signal = new AbortController().signal
    let commits = 0
    await assert.rejects(withCanvasMediaFile('canvas_import_extracted_media', 's', new Blob(['video']), 'video/mp4', signal, () =>
      withCanvasMediaFile('canvas_import_extracted_media', 's', new Blob(['audio']), 'audio/wav', signal, async () => { commits++; throw new Error('commit failed') })), /failed/)
    assert.equal(commits, failure === 'commit' ? 1 : 0)
    assert.deepEqual(actions.filter(args => args.action === 'cancel').map(args => args.uploadId), ['wav', 'mp4'])
  }
})

test('separated media enters the canvas as one undo and redo history step', async () => {
  const original = { id: 'original', type: 'video', source: 'assets/videos/original.mp4', x: 0, y: 0, width: 800, height: 450, zIndex: 0 }
  const added = [{ ...original, id: 'silent', source: 'assets/videos/silent.mp4', x: 1000 }, { id: 'audio', type: 'audio', source: 'assets/audio/audio.wav', x: 1000, y: 600, width: 480, height: 112, zIndex: 2, durationMs: 88_000 }]
  const document = { schemaVersion: 1, id: 'canvas', title: 'canvas', nodes: [original], createdAt: 1, updatedAt: 1 }
  const loader = createSourceLoader({ '@/services/design': { uploadRemoteDesignMedia: async () => null, designCall: async (tool: string) => {
    if (tool === 'canvas_select') return {}
    assert.equal(tool, 'canvas_import_extracted_media')
    return { document: { ...document, nodes: [original, ...added], updatedAt: 2 }, nodeIds: ['silent', 'audio'] }
  } } })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.setState({ documents: { s: document } })
  await useDesignCanvas.getState().importExtractedMedia('s', { video: { uploadId: 'video', name: '无声.mp4' }, audio: { uploadId: 'audio', name: '音频.wav' }, x: 1000, y: 0, width: 800, height: 450, durationMs: 88_000 })
  const state = useDesignCanvas.getState()
  assert.equal(state.past.s.length, 1)
  assert.deepEqual(state.past.s[0].undo, { type: 'node.batch', operations: [{ type: 'node.delete', nodeId: 'silent' }, { type: 'node.delete', nodeId: 'audio' }] })
  assert.deepEqual(state.past.s[0].redo, { type: 'node.batch', operations: added.map(node => ({ type: 'node.create', node })) })
  assert.deepEqual(state.documents.s.nodes[0], original)
  assert.deepEqual(state.selected.s.nodeIds, ['silent', 'audio'])
})

test('already cancelled or empty exports do not start a transfer', async () => {
  const upload = setup(async () => assert.fail('不能开始传输'))
  const controller = new AbortController(); controller.abort()
  await assert.rejects(upload('s', new Blob(['media']), 'mp4', controller.signal, async () => {}), { name: 'AbortError' })
  await assert.rejects(upload('s', new Blob([]), 'mp4', new AbortController().signal, async () => {}), { key: 'mediaExport.errors.emptyFile' })
})


for (const unknown of [false, true]) test(`remote export consumes generic slots and retains unknown results: ${unknown}`, async () => {
  let disposed = 0
  const loader = createSourceLoader({ '@/services/design': {
    uploadRemoteDesignMedia: async (session: string, blob: Blob, format: string, purpose: string) => {
      assert.equal(session, 's'); assert.equal(blob.size, 3); assert.equal(format, 'mp4'); assert.equal(purpose, 'design-export')
      return { uploadId: 'generic-slot', dispose: async () => { disposed++ } }
    }, designCall: async () => assert.fail('must not create provider upload slots'), designUploadChunk: async () => assert.fail('must not use custom headers'),
  } })
  const { withMediaProjectExportUpload } = loader.load(loader.source('features/design-canvas/media-project-canvas-export.ts'))
  const task = withMediaProjectExportUpload('s', new Blob(['abc']), 'mp4', new AbortController().signal, async (id: string) => { assert.equal(id, 'generic-slot'); if (unknown) throw new Error('outcome_unknown'); return 'done' })
  if (unknown) await assert.rejects(task, /outcome_unknown/)
  else assert.equal(await task, 'done')
  assert.equal(disposed, unknown ? 0 : 1)
})

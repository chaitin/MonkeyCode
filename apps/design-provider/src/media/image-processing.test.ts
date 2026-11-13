/**
 * [INPUT]: 依赖图片加载入口、媒体服务、任务回调和纯错误信封。
 * [OUTPUT]: 验证零提交降级、并发加载、原图检查点与受理上下文保留。
 * [POS]: 设计图片能力故障回归；使用受控网关，不产生模型费用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { imageUnavailable, ImageCapabilityError, imageCapabilityFailure, imageCapabilityResultFailure } from '@monkeyai/protocol'
import { createImageProcessing } from './image-processing.ts'
import { MediaService } from './media-service.ts'
import { imageArtifactCheckpoint } from './image-artifact.ts'
import { mediaTools } from './tools.ts'
import type { ImageArtifactCheckpoint, MediaTaskReference, MediaServiceDeps } from './types.ts'

test('startup failure blocks import itself, concurrent callers share a probe and receive independent errors', async () => {
  let loads = 0
  const loader = createImageProcessing({ preflight: Promise.resolve({ state: 'failed', reason: 'unsupported_cpu' }), load: async () => { loads++; return sharp } })
  const results = await Promise.allSettled([loader.require(), loader.require()])
  assert.equal(loads, 0)
  const [first, second] = results.map(result => result.status === 'rejected' ? result.reason : undefined)
  assert.equal(first.failure.reason, 'unsupported_cpu'); assert.notEqual(first, second)
  assert.deepEqual(await loader.check(), loader.snapshot())
  assert.equal(loader.snapshot().state, 'unavailable')
  const good = createImageProcessing({ load: async () => { loads++; return sharp } })
  const revisions: number[] = []
  good.subscribe(state => revisions.push(state.revision))
  await Promise.all([good.require(), good.require(), good.check()])
  assert.equal(loads, 1); assert.deepEqual(revisions, [1, 2])
  assert.equal(good.snapshot().state, 'available')
})

test('a local load failure is cached without poisoning a separate design instance', async () => {
  let loads = 0
  const broken = createImageProcessing({ load: async () => { loads++; throw new Error('missing shared object') } })
  await assert.rejects(broken.require(), error => imageCapabilityFailure(error)?.reason === 'load_failed')
  await broken.check(); await broken.check(); assert.equal(loads, 1)
  assert.equal((await createImageProcessing().check()).state, 'available')
})

const model = { id: 'image', protocol: 'monkeyai_image' as const, baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-provider' }
const reference: MediaTaskReference = { id: 'task', baseUrl: model.baseUrl, modelId: model.id, providerModel: model.model }
const args = { prompt: 'test', parameters: { count: 1 } }
async function fixture(overrides: Partial<MediaServiceDeps> = {}) {
  const png = await sharp({ create: { width: 4, height: 3, channels: 4, background: '#123456' } }).png().toBuffer()
  const calls: string[] = [], events: string[] = []
  let blocked = false
  let source: Buffer = png
  const deps: MediaServiceDeps = {
    resolveModel: () => { events.push('model'); return model },
    ensureImageProcessing: async () => { events.push('check'); if (blocked) throw imageUnavailable('design_image', 'unsupported_cpu') },
    readSource: () => ({ data: source, mimeType: 'image/png' }),
    saveArtifact: (_session, input) => { events.push('save'); source = input.data; return { sourcePath: '.monkeyai/media/generated/raw.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname
      calls.push(`${init?.method ?? 'GET'} ${path}`)
      if (path.endsWith('.png')) return new Response(png, { headers: { 'content-type': 'image/png' } })
      return Response.json({ id: 'task', status: 'succeeded', outputs: [{ url: '/v1/result.png', mime_type: 'image/png' }] }, { status: 202 })
    }, ...overrides,
  }
  const media = new MediaService(deps)
  return { media, deps, png, calls, events, block: (value = true) => { blocked = value }, mutate: () => { source = Buffer.from('changed') } }
}

test('unavailable new generation performs no POST or save and reports submitted=false', async () => {
  const f = await fixture(); f.block()
  await assert.rejects(f.media.generate('s', args), error => imageCapabilityFailure(error)?.submitted === false)
  assert.deepEqual(f.calls, []); assert.equal(f.events.includes('save'), false)
})

test('accepted callback failure keeps the known task ID and never claims no submission', async () => {
  const f = await fixture()
  await assert.rejects(f.media.generate('s', args, { accepted: async () => { throw imageUnavailable('design_image', 'runtime_failed') } }), error => {
    const failure = imageCapabilityFailure(error)
    return failure?.submitted === true && failure.task_id === 'task'
  })
  assert.equal(f.calls.filter(call => call.startsWith('POST')).length, 1)
})

test('raw bytes and checkpoint are available before postprocessing; resume needs no credentials or POST', async () => {
  const f = await fixture()
  let artifact: ImageArtifactCheckpoint | undefined
  await assert.rejects(f.media.generate('s', args, {
    artifactSaved: async value => { artifact = value; f.events.push('checkpoint'); f.block() },
  }), error => {
    const failure = imageCapabilityFailure(error)
    return failure?.submitted === true && failure.task_id === 'task' && failure.source_path === artifact?.sourcePath
  })
  assert.deepEqual(f.events.slice(-3), ['save', 'checkpoint', 'check'])
  const before = [...f.calls]
  const resumed = new MediaService({ ...f.deps, resolveModel: () => { throw new Error('must not require credentials') } })
  await assert.rejects(resumed.generate('s', args, { resume: reference, artifact }), /image_processing_unavailable/)
  f.block(false)
  const result = await resumed.generate('s', args, { resume: reference, artifact })
  assert.equal(result.width, 4); assert.equal(result.task_id, 'task'); assert.deepEqual(f.calls, before)
  f.mutate()
  await assert.rejects(resumed.generate('s', args, { resume: reference, artifact }), /media_artifact_changed/)
  assert.deepEqual(f.calls, before)
})

test('missing checkpoint file downloads only the original task even when local images are unavailable', async () => {
  const f = await fixture({ readSource: () => { throw new Error('media_artifact_missing') } })
  f.block()
  const artifact = imageArtifactCheckpoint('.monkeyai/media/generated/raw.png', { data: f.png, mimeType: 'image/png' })
  await assert.rejects(f.media.generate('s', args, { resume: reference, artifact }), error => imageCapabilityFailure(error)?.submitted === true)
  assert.equal(f.calls.some(call => call.startsWith('POST')), false)
  assert.ok(f.calls.includes('GET /v1/images/tasks/task'))
  assert.ok(f.events.includes('save'))
})

test('Agent errors preserve accepted task context for both image and ordinary postprocess failures', async () => {
  for (const known of [true, false]) {
    const f = await fixture({ saveArtifact: () => { throw known ? imageUnavailable('design_image', 'load_failed') : new Error('disk_full') } })
    const handle = mediaTools({ media: f.media, session: () => 's' })
    const result = await handle('media_generate_image', args, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
    assert.equal(result.isError, true)
    const failure = result.structuredContent as { submitted: boolean; task_id: string; error: string }
    assert.equal(failure.submitted, true); assert.equal(failure.task_id, 'task')
    assert.equal(failure.error, known ? 'image_processing_unavailable' : 'disk_full')
    assert.deepEqual(JSON.parse((result.content[0] as { text: string }).text), failure)
  }
})

test('UI and Agent envelopes share strict validation, including untrusted text fallback', () => {
  const failure = imageUnavailable('design_image', 'unsupported_cpu').failure
  for (const structuredContent of [failure, { result: failure }]) {
    assert.deepEqual(imageCapabilityResultFailure({ isError: true, structuredContent }), failure)
    assert.deepEqual(imageCapabilityResultFailure({ isError: true, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] }), failure)
  }
  for (const extra of [{ submitted: false, task_id: 'task' }, { source_path: '../secret' }, { reason: 'guess' }, { stack: 'secret' }, { retryable: true }]) {
    assert.equal(imageCapabilityResultFailure({ isError: true, structuredContent: { ...failure, ...extra } }), null)
  }
  assert.equal(imageCapabilityResultFailure({ structuredContent: failure }), null)
  assert.ok(new ImageCapabilityError(failure) instanceof Error)
})

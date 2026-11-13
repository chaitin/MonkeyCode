/**
 * [INPUT]: 依赖真实画布、产物存储和受控图片/视频网关。
 * [OUTPUT]: 验证已受理任务、原图检查点和画布操作在进程重建后的恢复。
 * [POS]: 媒体恢复集成回归；覆盖不可用、缺失/变更原图及零重复 POST。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { imageUnavailable, imageCapabilityResultFailure } from '@monkeyai/protocol'
import type { CanvasGetResponse, CanvasMediaResponse } from '@monkeyai/protocol'
import { CanvasStore } from '../src/canvas/store.ts'
import { DesignCanvasService } from '../src/canvas/service.ts'
import { MediaArtifactStore } from '../src/media/artifacts.ts'
import { MediaService } from '../src/media/media-service.ts'
import { DesignSessions } from '../src/sessions.ts'
import { uiTools } from '../src/ui.ts'
import { designCatalogSource } from '../src/catalog/catalog.ts'
import { createFixtureResources } from './resource-fixtures.ts'

async function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'canvas-generation-recovery-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const png = await sharp({ create: { width: 16, height: 9, channels: 3, background: '#123456' } }).png().toBuffer()
  const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.from('video')])
  writeFileSync(join(cwd, 'reference.png'), png)
  writeFileSync(join(cwd, 'reference.mp4'), mp4)
  new CanvasStore().create(cwd, { id: 'canvas', title: 'Recovery' })
  const requests: Array<{ path: string; method: string }> = []
  let imageUnavailableNow = false, failAfterDownload = false, credentialsUnavailable = false
  let titleRequests = 0
  let interrupt = true
  let terminal = false
  let unknown = false
  let downloadBarrier: (() => Promise<void>) | undefined
  let submissionBarrier: (() => Promise<void>) | undefined
  let gateway = 'https://gateway.test/v1'
  const makeProvider = () => {
    const sessions = new DesignSessions(async () => ({ cwd, capabilities: { design: { canvasId: 'canvas' } } }))
    const store = new CanvasStore()
    const canvas = new DesignCanvasService(sessions, store)
    const artifacts = new MediaArtifactStore(sessions)
    const media = new MediaService({
      ensureImageProcessing: async () => { if (imageUnavailableNow) throw imageUnavailable('design_image', 'unsupported_cpu') },
      resolveModel: () => credentialsUnavailable ? null : ({ id: 'image', protocol: 'monkeyai_image', baseUrl: gateway, apiKey: 'fresh-secret-key', model: 'image-provider' }),
      resolveVideoModel: () => ({ id: 'video', protocol: 'monkeyai_video', baseUrl: gateway, apiKey: 'fresh-secret-key', model: 'video-provider' }),
      readSource: (sessionId, sourcePath, options) => artifacts.read(sessionId, sourcePath, options),
      saveArtifact: (sessionId, input) => artifacts.save(sessionId, input),
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname
        requests.push({ path, method: init?.method ?? 'GET' })
        if (path.endsWith('/inputs')) return Response.json({ file_id: 'reference' })
        if (path.includes('/images/') && !path.endsWith('.png')) return Response.json({ id: 'image-task', status: unknown ? 'unknown' : 'succeeded', outputs: [{ url: '/v1/image.png', mime_type: 'image/png' }] })
        if (path.includes('/videos/')) {
          if (path.endsWith('/generations')) await submissionBarrier?.()
          return Response.json({ id: 'video-task', status: unknown ? 'unknown' : terminal ? 'failed' : 'succeeded', output: { url: '/v1/video.mp4', mime_type: 'video/mp4', width: 1280, height: 720, duration_ms: 6000, byte_size: mp4.length } })
        }
        if (path === '/v1/image.png' || path === '/v1/video.mp4') {
          if (interrupt) throw new Error('simulated_process_interruption')
          await downloadBarrier?.()
          if (path.endsWith('.png') && failAfterDownload) imageUnavailableNow = true
          return new Response(path.endsWith('.png') ? png : mp4, { headers: { 'content-type': path.endsWith('.png') ? 'image/png' : 'video/mp4' } })
        }
        throw new Error(`unexpected_request:${path}`)
      },
    })
    const handler = uiTools({ canvas, media, sessions, request: async <T>() => { titleRequests++; return {} as T }, notify: () => {}, mcpServers: async () => [], resolveStyleChoice: () => {}, catalog: designCatalogSource(createFixtureResources()), resources: createFixtureResources(), source: async () => 'respub' })
    const call = (tool: string, args: Record<string, unknown> = {}, sessionId = 'session') => handler(tool, { sessionId, ...args }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
    return { canvas, media, store, call }
  }
  const recordPath = (nodeId: string) => join(cwd, '.monkeyai', 'design', 'canvas', 'generation-tasks', 'session', `${nodeId}.json`)
  const interruptWriteback = (provider: ReturnType<typeof makeProvider>, nodeId: string) => {
    const apply = provider.store.apply.bind(provider.store)
    return t.mock.method(provider.store, 'apply', (...args: Parameters<typeof apply>) => {
      // 接单后的标题更新不是媒体写回，只在结果操作已落盘后模拟退出。
      if (JSON.parse(readFileSync(recordPath(nodeId), 'utf8')).operation) throw new Error('exit_after_writeback_checkpoint')
      return apply(...args)
    })
  }
  return { cwd, imageUnavailable: (value: boolean) => { imageUnavailableNow = value }, failAfterDownload: (value: boolean) => { failAfterDownload = value }, dropCredentials: () => { credentialsUnavailable = true }, titleRequests: () => titleRequests, makeProvider, requests, recordPath, interruptWriteback, continue: () => { interrupt = false }, failTask: () => { terminal = true }, setUnknown: (value: boolean) => { unknown = value }, pauseDownloads: (barrier: () => Promise<void>) => { downloadBarrier = barrier }, pauseSubmissions: (barrier: () => Promise<void>) => { submissionBarrier = barrier }, changeGateway: () => { gateway = 'https://different-gateway.test/v1' } }
}

for (const kind of ['image', 'video'] as const) {
  test(`${kind} task survives provider restart and resumes by ID without another generation POST`, async t => {
    const f = await fixture(t)
    const first = f.makeProvider()
    const original = kind === 'image'
      ? await first.canvas.createImage('session', { sourcePath: 'reference.png' })
      : await first.canvas.createBlankVideo('session', { x: 0, y: 0 })
    const input = { nodeId: original.node.id, kind, prompt: '用户原文', parameters: kind === 'image' ? { quality: '1K', aspect_ratio: '1:1', count: 1 } : {}, ...(kind === 'video' ? { model: 'video', mode: 'image_to_video', references: [{ role: 'first_frame', source_path: 'reference.png' }] } : {}) }
    const failed = await first.call('canvas_generate_media', input)
    assert.equal(failed.isError, true)
    const serialized = readFileSync(f.recordPath(original.node.id), 'utf8')
    assert.equal(serialized.includes('fresh-secret-key'), false)
    assert.equal(JSON.parse(serialized).task.id, `${kind}-task`)
    f.continue()
    const restarted = f.makeProvider()
    const loaded = await restarted.call('canvas_get')
    const tasks = (loaded.structuredContent as { result: CanvasGetResponse }).result.generationTasks!
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0]!.resumable, true)
    const result = await restarted.call('canvas_resume_media', { nodeId: original.node.id })
    assert.equal(result.isError, undefined, JSON.stringify(result))
    const output = (result.structuredContent as { result: CanvasMediaResponse }).result
    assert.equal(output.document.nodes.length, kind === 'image' ? 2 : 1)
    assert.equal(f.requests.filter(item => item.path.endsWith('/generations') || item.path.endsWith('/edits')).length, 1)
    assert.equal(f.requests.filter(item => item.path.endsWith('/inputs')).length, 1, '恢复时不重新读取/上传参考图')
    assert.ok(f.requests.some(item => item.path === `/v1/${kind === 'image' ? 'images' : 'videos'}/tasks/${kind}-task`))
    const repeated = await restarted.call('canvas_resume_media', { nodeId: original.node.id })
    assert.equal(repeated.isError, undefined, JSON.stringify(repeated))
    assert.deepEqual((repeated.structuredContent as { result: CanvasMediaResponse }).result.nodeIds, output.nodeIds)
    assert.equal(f.requests.filter(item => item.path.endsWith('/generations') || item.path.endsWith('/edits')).length, 1)
    const empty = await restarted.call('canvas_get')
    assert.deepEqual((empty.structuredContent as { result: CanvasGetResponse }).result.generationTasks, [])
    const otherSession = await restarted.call('canvas_resume_media', { nodeId: original.node.id }, 'other-session')
    assert.equal(otherSession.isError, true, '会话不能恢复另一个会话的任务')
  })
}

for (const kind of ['image', 'video'] as const) {
  test(`${kind} unknown result queries the original task after restart, never POSTs again`, async t => {
    const f = await fixture(t)
    f.continue(); f.setUnknown(true)
    const first = f.makeProvider()
    const blank = kind === 'image' ? await first.canvas.createBlankImage('session', { x: 0, y: 0 }) : await first.canvas.createBlankVideo('session', { x: 0, y: 0 })
    const input = { nodeId: blank.node.id, kind, prompt: '保留未知原任务', parameters: kind === 'image' ? { quality: '1K', aspect_ratio: '1:1', count: 1 } : {}, ...(kind === 'video' ? { model: 'video', mode: 'text_to_video', references: [] } : {}) }
    assert.equal((await first.call('canvas_generate_media', input)).isError, true)
    const restarted = f.makeProvider()
    const response = await restarted.call('canvas_get')
    const task = (response.structuredContent as { result: CanvasGetResponse }).result.generationTasks![0]!
    assert.equal(task.resumable, true)
    assert.deepEqual(task.providerTask, { id: `${kind}-task`, modelId: kind })
    assert.equal((await restarted.call('canvas_resume_media', { nodeId: blank.node.id })).isError, true, '仍未知则返回原任务诊断，不试探新生成')
    f.setUnknown(false)
    const recovered = await f.makeProvider().call('canvas_resume_media', { nodeId: blank.node.id })
    assert.equal(recovered.isError, undefined, JSON.stringify(recovered))
    assert.equal(f.requests.filter(request => request.method === 'POST').length, 1)
    assert.equal(f.requests.filter(request => request.path.endsWith(`/tasks/${kind}-task`)).length, 2)
  })
}

test('a saved canvas operation is replayed without another download and acknowledged without duplicate nodes', async t => {
  const f = await fixture(t)
  f.continue()
  const first = f.makeProvider()
  const blank = await first.canvas.createBlankImage('session', { x: 0, y: 0 })
  const apply = t.mock.method(first.store, 'apply', () => { throw new Error('simulated_exit_before_canvas_write') })
  const result = await first.call('canvas_generate_media', { nodeId: blank.node.id, kind: 'image', prompt: '图像', parameters: { quality: '1K', aspect_ratio: '1:1', count: 1 } })
  assert.equal(result.isError, true)
  apply.mock.restore()
  const saved = JSON.parse(readFileSync(f.recordPath(blank.node.id), 'utf8'))
  assert.ok(saved.operation)
  const requestCount = f.requests.length
  const restarted = f.makeProvider()
  const recovered = await restarted.call('canvas_resume_media', { nodeId: blank.node.id })
  assert.equal(recovered.isError, undefined, JSON.stringify(recovered))
  assert.equal(f.requests.length, requestCount)
  assert.equal((await restarted.canvas.get('session')).document.nodes.length, 1)
  // Model an exit after canvas persistence but before the completion checkpoint.
  saved.status = 'running'
  delete saved.error
  writeFileSync(f.recordPath(blank.node.id), JSON.stringify(saved))
  const again = await f.makeProvider().call('canvas_resume_media', { nodeId: blank.node.id })
  assert.equal(again.isError, undefined, JSON.stringify(again))
  assert.equal(f.requests.length, requestCount)
  assert.equal((await restarted.canvas.get('session')).document.nodes.length, 1)
})

test('recovery refuses a changed gateway and cannot silently generate a different prompt', async t => {
  const f = await fixture(t)
  const first = f.makeProvider()
  const blank = await first.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { nodeId: blank.node.id, kind: 'video', prompt: '原任务', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
  await first.call('canvas_generate_media', input)
  const restarted = f.makeProvider()
  const changed = await restarted.call('canvas_generate_media', { ...input, prompt: '不能重复计费的新任务' })
  assert.equal(changed.isError, true)
  assert.match(JSON.stringify(changed), /canvas_generation_resume_required/)
  f.changeGateway()
  const before = f.requests.length
  const result = await restarted.call('canvas_resume_media', { nodeId: blank.node.id })
  assert.equal(result.isError, true)
  assert.match(JSON.stringify(result), /media_task_gateway_changed/)
  assert.equal(f.requests.length, before)
})

test('manual retry of an interrupted task resumes the existing ID instead of creating a billable task', async t => {
  const f = await fixture(t)
  const first = f.makeProvider()
  const blank = await first.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { nodeId: blank.node.id, kind: 'video', prompt: '视频', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
  await first.call('canvas_generate_media', input)
  f.continue()
  const retried = await f.makeProvider().call('canvas_generate_media', input)
  assert.equal(retried.isError, undefined, JSON.stringify(retried))
  assert.equal(f.requests.filter(item => item.method === 'POST').length, 1)
})

test('a reconnect joins active generation while a duplicate submission is rejected', async t => {
  const f = await fixture(t)
  f.continue()
  let entered!: () => void, release!: () => void
  const downloading = new Promise<void>(resolve => { entered = resolve })
  const barrier = new Promise<void>(resolve => { release = resolve })
  f.pauseDownloads(async () => { entered(); await barrier })
  const provider = f.makeProvider()
  const blank = await provider.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { nodeId: blank.node.id, kind: 'video', prompt: '视频', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
  const pending = provider.call('canvas_generate_media', input)
  await downloading
  const duplicate = await provider.call('canvas_generate_media', input)
  assert.equal(duplicate.isError, true)
  assert.match(JSON.stringify(duplicate), /canvas_generation_in_progress/)
  const resumed = provider.call('canvas_resume_media', { nodeId: blank.node.id })
  release()
  const results = await Promise.all([pending, resumed])
  assert.deepEqual(results[0], results[1])
  assert.equal(results[0]!.isError, undefined)
  assert.equal(f.requests.filter(item => item.method === 'POST').length, 1)
})

test('restoring a terminal video failure never recreates the task automatically', async t => {
  const f = await fixture(t)
  const provider = f.makeProvider()
  const blank = await provider.canvas.createBlankVideo('session', { x: 0, y: 0 })
  await provider.call('canvas_generate_media', { nodeId: blank.node.id, kind: 'video', prompt: '视频', model: 'video', mode: 'text_to_video', references: [], parameters: {} })
  f.failTask()
  const result = await f.makeProvider().call('canvas_resume_media', { nodeId: blank.node.id })
  assert.equal(result.isError, true)
  assert.match(JSON.stringify(result), /media_video_generation_failed/)
  assert.equal(f.requests.filter(item => item.method === 'POST').length, 1)
  const loaded = await f.makeProvider().call('canvas_get')
  const task = (loaded.structuredContent as { result: CanvasGetResponse }).result.generationTasks![0]!
  assert.equal(task.status, 'failed')
  assert.equal(task.resumable, false)
})

test('a submission interrupted before receiving an ID is not automatically submitted again', async t => {
  const f = await fixture(t)
  const provider = f.makeProvider()
  const blank = await provider.canvas.createBlankVideo('session', { x: 0, y: 0 })
  await provider.call('canvas_generate_media', { nodeId: blank.node.id, kind: 'video', prompt: '视频', model: 'video', mode: 'text_to_video', references: [], parameters: {} })
  const saved = JSON.parse(readFileSync(f.recordPath(blank.node.id), 'utf8'))
  delete saved.task
  delete saved.error
  saved.status = 'submitting'
  writeFileSync(f.recordPath(blank.node.id), JSON.stringify(saved))
  const restarted = f.makeProvider()
  const loaded = await restarted.call('canvas_get')
  const task = (loaded.structuredContent as { result: CanvasGetResponse }).result.generationTasks![0]!
  assert.equal(task.status, 'failed')
  assert.equal(task.resumable, false)
  assert.equal(task.error, 'media_task_submission_interrupted')
  const before = f.requests.length
  const result = await restarted.call('canvas_resume_media', { nodeId: blank.node.id })
  assert.equal(result.isError, true)
  assert.equal(f.requests.length, before)
})

for (const kind of ['image', 'video'] as const) {
  test(`${kind} retry returns a completed result without billing again, while an intentional generation submits anew`, async t => {
    const f = await fixture(t)
    f.continue()
    const provider = f.makeProvider()
    const blank = kind === 'image'
      ? await provider.canvas.createBlankImage('session', { x: 0, y: 0 })
      : await provider.canvas.createBlankVideo('session', { x: 0, y: 0 })
    const input = { nodeId: blank.node.id, kind, prompt: '原任务', parameters: kind === 'image' ? { quality: '1K', aspect_ratio: '1:1', count: 1 } : {}, ...(kind === 'video' ? { model: 'video', mode: 'text_to_video', references: [] } : {}) }
    const original = await provider.call('canvas_generate_media', input)
    assert.equal(original.isError, undefined, JSON.stringify(original))
    const requests = f.requests.length
    const retried = await f.makeProvider().call('canvas_generate_media', { ...input, retry: true })
    assert.deepEqual(retried, original)
    assert.equal(f.requests.length, requests, '已完成任务无需重新提交、查询或下载')
    const mismatch = await provider.call('canvas_generate_media', { ...input, prompt: '不同请求', retry: true })
    assert.equal(mismatch.isError, true)
    assert.match(JSON.stringify(mismatch), /canvas_generation_retry_mismatch/)
    assert.equal(f.requests.length, requests)
    const fresh = await provider.call('canvas_generate_media', input)
    assert.equal(fresh.isError, undefined, JSON.stringify(fresh))
    assert.equal(f.requests.filter(item => item.path.endsWith('/generations') || item.path.endsWith('/edits')).length, 2)
  })
}

for (const occupied of [false, true]) {
  test(`replacing a video while awaiting acceptance prevents stale title updates (${occupied ? 'occupied' : 'blank'})`, async t => {
    const f = await fixture(t)
    f.continue()
    const provider = f.makeProvider()
    const original = occupied
      ? await provider.canvas.createVideo('session', { sourcePath: 'reference.mp4', durationMs: 6000, prompt: '原视频标题' })
      : await provider.canvas.createBlankVideo('session', { x: 0, y: 0 })
    let submitted!: () => void, release!: () => void
    const submissionStarted = new Promise<void>(resolve => { submitted = resolve })
    const acceptance = new Promise<void>(resolve => { release = resolve })
    f.pauseSubmissions(() => { submitted(); return acceptance })
    const input = { nodeId: original.node.id, kind: 'video', prompt: '旧任务描述', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
    const pending = provider.call('canvas_generate_media', input)
    try {
      await submissionStarted
      const replacement = await provider.canvas.createVideo('session', { sourcePath: 'reference.mp4', replaceNodeId: original.node.id, durationMs: 6000, prompt: '新视频标题' })
      assert.notEqual(replacement.node.source, original.node.source)
      assert.equal(replacement.node.titleSource, 'prompt', '新视频仍允许自动命名，不能依靠手动名称保护绕过源校验')
      release()
      const result = await pending
      assert.equal(result.isError, true)
      assert.match(JSON.stringify(result), /canvas_generation_target_changed/)
      assert.deepEqual((await provider.canvas.get('session')).document.nodes[0], replacement.node, '旧任务不得修改新视频的标题或内容')
      assert.equal(f.requests.some(item => item.path === '/v1/video.mp4'), false, '发现源变化后不再下载旧任务结果')
      const saved = JSON.parse(readFileSync(f.recordPath(original.node.id), 'utf8'))
      assert.equal(saved.task.id, 'video-task', '保留已接单的供应商任务 ID')
      assert.equal(saved.error, 'canvas_generation_target_changed')
      const loaded = await provider.call('canvas_get')
      assert.equal((loaded.structuredContent as { result: CanvasGetResponse }).result.generationTasks![0]!.resumable, false)
      const count = f.requests.length
      const retry = await provider.call('canvas_generate_media', { ...input, retry: true })
      assert.equal(retry.isError, true)
      assert.match(JSON.stringify(retry), /canvas_generation_target_changed/)
      assert.equal(f.requests.length, count, '重试失效任务不能再次提交或查询')
    } finally {
      release()
      await pending
    }
  })
}

test('changing the video source releases the old task without silently retrying it on the new content', async t => {
  const f = await fixture(t)
  const provider = f.makeProvider()
  const original = await provider.canvas.createVideo('session', { sourcePath: 'reference.mp4', durationMs: 6000 })
  const input = { nodeId: original.node.id, kind: 'video', prompt: '原任务', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
  await provider.call('canvas_generate_media', input)
  const replacement = await provider.canvas.createVideo('session', { sourcePath: 'reference.mp4', replaceNodeId: original.node.id, durationMs: 6000 })
  const restarted = f.makeProvider()
  const loaded = await restarted.call('canvas_get')
  const task = (loaded.structuredContent as { result: CanvasGetResponse }).result.generationTasks![0]!
  assert.equal(task.resumable, false)
  assert.equal(task.error, 'canvas_generation_target_changed')
  const count = f.requests.length
  const retry = await restarted.call('canvas_generate_media', { ...input, retry: true })
  assert.equal(retry.isError, true)
  assert.match(JSON.stringify(retry), /canvas_generation_target_changed/)
  assert.equal(f.requests.length, count)
  assert.equal((await restarted.canvas.get('session')).document.nodes[0]!.id, replacement.node.id)
  f.continue()
  const fresh = await restarted.call('canvas_generate_media', { ...input, prompt: '新任务' })
  assert.equal(fresh.isError, undefined, JSON.stringify(fresh))
  assert.equal(f.requests.filter(item => item.path.endsWith('/generations')).length, 2)
})

test('a new request can replace a stale task even before canvas_get has invalidated it', async t => {
  const f = await fixture(t)
  const provider = f.makeProvider()
  const original = await provider.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { nodeId: original.node.id, kind: 'video', prompt: '原任务', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
  await provider.call('canvas_generate_media', input)
  await provider.canvas.createVideo('session', { sourcePath: 'reference.mp4', replaceNodeId: original.node.id, durationMs: 6000 })
  f.continue()
  const fresh = await f.makeProvider().call('canvas_generate_media', { ...input, prompt: '新任务' })
  assert.equal(fresh.isError, undefined, JSON.stringify(fresh))
  assert.equal(f.requests.filter(item => item.path.endsWith('/generations')).length, 2)
})

for (const kind of ['image', 'video'] as const) {
  for (const occupied of [false, true]) {
    test(`${kind} saved writeback preserves later title and geometry changes (${occupied ? 'occupied' : 'blank'})`, async t => {
      const f = await fixture(t)
      f.continue()
      const provider = f.makeProvider()
      const target = kind === 'image'
        ? occupied ? await provider.canvas.createImage('session', { sourcePath: 'reference.png' }) : await provider.canvas.createBlankImage('session', { x: 0, y: 0 })
        : occupied ? await provider.canvas.createVideo('session', { sourcePath: 'reference.mp4', durationMs: 6000 }) : await provider.canvas.createBlankVideo('session', { x: 0, y: 0 })
      const input = { nodeId: target.node.id, kind, prompt: '自动生成名称', parameters: kind === 'image' ? { quality: '1K', aspect_ratio: '1:1', count: 1 } : {}, ...(kind === 'video' ? { model: 'video', mode: 'text_to_video', references: [] } : {}) }
      const apply = f.interruptWriteback(provider, target.node.id)
      const failed = await provider.call('canvas_generate_media', input)
      assert.equal(failed.isError, true)
      apply.mock.restore()
      await provider.canvas.apply('session', { type: 'node.update', nodeId: target.node.id, patch: { type: kind, title: '用户手动名称', x: 999, y: 321, width: 444, height: 555 } })
      const requests = f.requests.length
      const restarted = f.makeProvider()
      const result = await restarted.call('canvas_resume_media', { nodeId: target.node.id })
      assert.equal(result.isError, undefined, JSON.stringify(result))
      const output = (result.structuredContent as { result: CanvasMediaResponse }).result
      const node = output.document.nodes.find(item => item.id === output.nodeIds[0])!
      assert.equal(node.title, '用户手动名称')
      assert.deepEqual([node.x, node.y, node.width, node.height], [kind === 'image' && occupied ? 999 + 444 + 32 : 999, 321, 444, 555])
      if (node.type === 'video') {
        assert.equal(node.titleSource, 'user')
        assert.equal(node.versions?.length, occupied ? 1 : 0)
      }
      assert.equal(f.requests.length, requests)
      // A second exit after rebasing/applying still must not recreate nodes or versions.
      const saved = JSON.parse(readFileSync(f.recordPath(target.node.id), 'utf8'))
      saved.status = 'running'
      writeFileSync(f.recordPath(target.node.id), JSON.stringify(saved))
      const again = await f.makeProvider().call('canvas_resume_media', { nodeId: target.node.id })
      assert.deepEqual(again, result)
      assert.equal(f.requests.length, requests)
    })
  }
}

test('incompatible timeline changes are preserved as a conflict and do not block intentional new generation', async t => {
  const f = await fixture(t)
  f.continue()
  const provider = f.makeProvider()
  const original = await provider.canvas.createVideo('session', { sourcePath: 'reference.mp4', durationMs: 6000 })
  const input = { nodeId: original.node.id, kind: 'video', prompt: '原任务', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
  const apply = f.interruptWriteback(provider, original.node.id)
  await provider.call('canvas_generate_media', input)
  apply.mock.restore()
  await provider.canvas.apply('session', { type: 'node.update', nodeId: original.node.id, patch: { type: 'video', trimStartMs: 1000 } })
  const requests = f.requests.length
  const restarted = f.makeProvider()
  const resumed = await restarted.call('canvas_resume_media', { nodeId: original.node.id })
  assert.equal(resumed.isError, true)
  assert.match(JSON.stringify(resumed), /canvas_generation_writeback_conflict/)
  assert.equal(f.requests.length, requests)
  const current = (await restarted.canvas.get('session')).document.nodes[0]!
  assert.equal(current.type === 'video' && current.trimStartMs, 1000)
  const loaded = await restarted.call('canvas_get')
  assert.equal((loaded.structuredContent as { result: CanvasGetResponse }).result.generationTasks![0]!.resumable, false)
  const again = await restarted.call('canvas_resume_media', { nodeId: original.node.id })
  assert.equal(again.isError, true)
  assert.equal(f.requests.length, requests)
  const fresh = await restarted.call('canvas_generate_media', { ...input, prompt: '明确的新任务' })
  assert.equal(fresh.isError, undefined, JSON.stringify(fresh))
  assert.equal(f.requests.filter(item => item.path.endsWith('/generations')).length, 2)
})

test('temporarily locking a target does not abandon its original recoverable task', async t => {
  const f = await fixture(t)
  const provider = f.makeProvider()
  const blank = await provider.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const input = { nodeId: blank.node.id, kind: 'video', prompt: '原任务', model: 'video', mode: 'text_to_video', references: [], parameters: {} }
  await provider.call('canvas_generate_media', input)
  await provider.canvas.apply('session', { type: 'node.update', nodeId: blank.node.id, patch: { type: 'video', locked: true } })
  const restarted = f.makeProvider()
  const count = f.requests.length
  const locked = await restarted.call('canvas_resume_media', { nodeId: blank.node.id })
  assert.equal(locked.isError, true)
  assert.match(JSON.stringify(locked), /canvas_generation_target_locked/)
  assert.equal(f.requests.length, count)
  const loaded = await restarted.call('canvas_get')
  assert.equal((loaded.structuredContent as { result: CanvasGetResponse }).result.generationTasks![0]!.resumable, true)
  await restarted.canvas.apply('session', { type: 'node.update', nodeId: blank.node.id, patch: { type: 'video', locked: false } })
  f.continue()
  const resumed = await restarted.call('canvas_resume_media', { nodeId: blank.node.id })
  assert.equal(resumed.isError, undefined, JSON.stringify(resumed))
  assert.equal(f.requests.filter(item => item.path.endsWith('/generations')).length, 1)
})

test('writeback rebases edits arriving between the recovery read and the actual canvas apply', async t => {
  const f = await fixture(t)
  f.continue()
  const provider = f.makeProvider()
  const blank = await provider.canvas.createBlankVideo('session', { x: 0, y: 0 })
  const failedApply = f.interruptWriteback(provider, blank.node.id)
  await provider.call('canvas_generate_media', { nodeId: blank.node.id, kind: 'video', prompt: '自动名称', model: 'video', mode: 'text_to_video', references: [], parameters: {} })
  failedApply.mock.restore()
  const restarted = f.makeProvider()
  const apply = restarted.canvas.apply.bind(restarted.canvas)
  t.mock.method(restarted.canvas, 'apply', async (...args: Parameters<typeof restarted.canvas.apply>) => {
    await apply('session', { type: 'node.update', nodeId: blank.node.id, patch: { type: 'video', title: '最后时刻的修改', x: 888 } })
    return apply(...args)
  })
  const requests = f.requests.length
  const result = await restarted.call('canvas_resume_media', { nodeId: blank.node.id })
  assert.equal(result.isError, undefined, JSON.stringify(result))
  const node = (result.structuredContent as { result: CanvasMediaResponse }).result.document.nodes[0]!
  assert.equal(node.title, '最后时刻的修改')
  assert.equal(node.x, 888)
  assert.equal(f.requests.length, requests)
})

test('unavailable fresh image generation creates no submitting record, title request or provider POST', async t => {
  const f = await fixture(t), provider = f.makeProvider()
  const original = await provider.canvas.createBlankImage('session', { x: 0, y: 0, width: 100, height: 100 })
  f.imageUnavailable(true)
  const result = await provider.call('canvas_generate_media', { kind: 'image', nodeId: original.node.id, prompt: 'draw', parameters: {} })
  assert.equal(imageCapabilityResultFailure(result)?.submitted, false)
  assert.deepEqual(f.requests, [])
  assert.equal(f.titleRequests(), 0)
  assert.equal(existsSync(f.recordPath(original.node.id)), false)
})

test('saved raw image survives restart; postprocess recovery uses no provider credentials or repeated generation', async t => {
  const f = await fixture(t), first = f.makeProvider()
  f.continue(); f.failAfterDownload(true)
  const original = await first.canvas.createBlankImage('session', { x: 0, y: 0, width: 100, height: 100 })
  const result = await first.call('canvas_generate_media', { kind: 'image', nodeId: original.node.id, prompt: 'draw', parameters: {} })
  const failure = imageCapabilityResultFailure(result)
  assert.equal(failure?.submitted, true); assert.equal(failure?.task_id, 'image-task')
  const saved = JSON.parse(readFileSync(f.recordPath(original.node.id), 'utf8'))
  assert.equal(saved.blocked.stage, 'postprocess')
  assert.equal(saved.generatedArtifact.sourcePath, failure?.source_path)
  assert.ok(existsSync(join(f.cwd, saved.generatedArtifact.sourcePath)))
  const second = f.makeProvider(), before = [...f.requests]
  const tasks = (await second.call('canvas_get')).structuredContent as { result: CanvasGetResponse }
  assert.equal(tasks.result.generationTasks?.[0]?.blocked?.reason, 'unsupported_cpu')
  assert.equal(tasks.result.generationTasks?.[0]?.sourcePath, saved.generatedArtifact.sourcePath)
  assert.equal((await second.call('canvas_resume_media', { nodeId: original.node.id })).isError, true)
  assert.deepEqual(f.requests, before)
  f.imageUnavailable(false); f.dropCredentials()
  assert.notEqual((await second.call('canvas_resume_media', { nodeId: original.node.id })).isError, true)
  assert.deepEqual(f.requests, before)
  assert.equal(f.requests.filter(request => request.method === 'POST' && request.path.endsWith('/generations')).length, 1)
  assert.equal(JSON.parse(readFileSync(f.recordPath(original.node.id), 'utf8')).blocked, undefined)
  f.imageUnavailable(true)
  assert.notEqual((await f.makeProvider().call('canvas_resume_media', { nodeId: original.node.id })).isError, true, '完成操作重放不需要图片能力')
})

test('missing raw artifact fetches the original task; modified artifact is never overwritten', async t => {
  const f = await fixture(t), first = f.makeProvider()
  f.continue(); f.failAfterDownload(true)
  const original = await first.canvas.createBlankImage('session', { x: 0, y: 0, width: 100, height: 100 })
  await first.call('canvas_generate_media', { kind: 'image', nodeId: original.node.id, prompt: 'draw', parameters: {} })
  const read = () => JSON.parse(readFileSync(f.recordPath(original.node.id), 'utf8'))
  const path = join(f.cwd, read().generatedArtifact.sourcePath)
  writeFileSync(path, 'changed by user')
  const second = f.makeProvider(), before = [...f.requests]
  const changed = await second.call('canvas_resume_media', { nodeId: original.node.id })
  assert.match(JSON.stringify(changed), /media_artifact_changed/)
  assert.equal(readFileSync(path, 'utf8'), 'changed by user')
  assert.deepEqual(f.requests, before)
  assert.equal(read().blocked, undefined, '普通输入错误清除旧能力阻塞原因')
  rmSync(path)
  assert.equal((await second.call('canvas_resume_media', { nodeId: original.node.id })).isError, true)
  assert.equal(f.requests.slice(before.length).some(request => request.method === 'POST'), false)
  assert.ok(f.requests.slice(before.length).some(request => request.path === '/v1/images/tasks/image-task'))
  assert.ok(existsSync(join(f.cwd, read().generatedArtifact.sourcePath)))
})

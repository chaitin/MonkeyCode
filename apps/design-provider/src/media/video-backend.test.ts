/**
 * [INPUT]: 依赖 MediaService、视频网关 fetch 替身与本地产物替身。
 * [OUTPUT]: 验证参考图上传、异步轮询、视频下载和输入边界。
 * [POS]: Media MCP 视频生成端到端单元测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { MediaService } from './media-service.ts'
import type { SaveMediaArtifactInput } from './types.ts'

const sessionId = '12345678-1234-1234-1234-123456789abc'
const video = Buffer.from('mock-mp4-video')

test('video generation uploads references, polls the task, downloads and saves the result', async () => {
  const calls: string[] = []
  let generation: Record<string, any> = {}
  let saved: SaveMediaArtifactInput | undefined
  const progress: string[] = []
  let selectedModel: string | undefined
  const service = new MediaService({
    resolveModel: () => null,
    resolveVideoModel: (_sessionId, modelId) => { selectedModel = modelId; return ({
      id: 'video-1', protocol: 'monkeyai_video', baseUrl: 'https://gateway.test/v1', apiKey: 'invoke-key', model: 'grok-imagine-video-1.5@video-1',
      headers: { 'X-MAI-Session-ID': sessionId },
    }) },
    readSource: (_sessionId, sourcePath) => ({ data: Buffer.from('png'), mimeType: 'image/png', sourcePath }),
    saveArtifact: (_sessionId, input) => {
      saved = input
      return { sourcePath: '.monkeyai/media/generated/result.mp4', mimeType: input.mimeType, size: input.data.length }
    },
    fetch: async (input, init) => {
      const url = String(input)
      calls.push(url)
      if (url.endsWith('/videos/inputs')) {
        assert.equal(init?.method, 'POST')
        assert.equal(init?.headers && new Headers(init.headers).get('X-Api-Key'), 'invoke-key')
        return Response.json({ file_id: 'input-1' }, { status: 201 })
      }
      if (url.endsWith('/videos/generations')) {
        generation = JSON.parse(String(init?.body))
        const headers = new Headers(init?.headers)
        assert.equal(headers.get('X-MAI-Session-ID'), sessionId)
        return Response.json({ id: 'task-1', status: 'pending' }, { status: 202 })
      }
      if (url.endsWith('/videos/tasks/task-1')) {
        return Response.json({ id: 'task-1', status: 'succeeded', output: { url: '/v1/videos/outputs/output-1', mime_type: 'video/mp4', width: 1280, height: 720, duration_ms: 6000, byte_size: video.length } })
      }
      if (url.endsWith('/v1/videos/outputs/output-1')) {
        assert.equal(init?.headers && new Headers(init.headers).get('X-MAI-Session-ID'), null, 'session ownership headers stay on task creation')
        return new Response(video, { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(video.length) } })
      }
      return Response.json({ error: 'unexpected route' }, { status: 404 })
    },
  })

  const result = await service.generateVideo(sessionId, {
    model: 'video-1', prompt: '海边日落时缓慢推进镜头', mode: 'image_to_video', references: [{ role: 'first_frame', source_path: 'hero.png' }],
    parameters: { resolution: '720p', aspect_ratio: 'adaptive', duration_seconds: 6 },
  }, status => progress.push(status))

  assert.equal(selectedModel, 'video-1')
  assert.deepEqual(generation, {
    model: 'grok-imagine-video-1.5@video-1', mode: 'image_to_video', prompt: '海边日落时缓慢推进镜头',
    params: { resolution: '720p', aspect_ratio: 'adaptive', duration_seconds: 6 }, references: [{ role: 'first_frame', file_id: 'input-1' }],
  })
  assert.deepEqual(calls.map(url => new URL(url).pathname), ['/v1/videos/inputs', '/v1/videos/generations', '/v1/videos/tasks/task-1', '/v1/videos/outputs/output-1'])
  assert.deepEqual(progress, ['pending', 'succeeded'])
  assert.equal(result.source_path, '.monkeyai/media/generated/result.mp4')
  assert.equal(result.duration_ms, 6000)
  assert.equal(result.width, 1280)
  assert.equal(result.height, 720)
  assert.equal(result.task_id, 'task-1')
  assert.deepEqual(result.generation_parameters, { model: 'video-1', resolution: '720p', aspect_ratio: 'adaptive', duration_seconds: 6 })
  assert.equal(saved?.mimeType, 'video/mp4')
  assert.deepEqual(saved?.metadata, { width: 1280, height: 720, durationMs: 6000, taskId: 'task-1', mode: 'image_to_video' })
})

test('video generation rejects references that do not match the selected mode before resolving a model', async () => {
  let resolved = false
  const service = new MediaService({
    resolveModel: () => null,
    resolveVideoModel: () => { resolved = true; return null },
    readSource: () => ({ data: Buffer.from('png'), mimeType: 'image/png' }),
    saveArtifact: () => ({ sourcePath: 'unused.mp4', mimeType: 'video/mp4', size: 1 }),
  })
  await assert.rejects(service.generateVideo(sessionId, {
    prompt: '生成视频', mode: 'first_last_to_video', references: [{ role: 'first_frame', source_path: 'first.png' }],
  }), /invalid_media_video_references/)
  assert.equal(resolved, false)
})

test('video generation rejects unsupported parameters and cross-origin output URLs', async () => {
  const service = new MediaService({
    resolveModel: () => null,
    resolveVideoModel: () => ({ id: 'video-1', protocol: 'monkeyai_video', baseUrl: 'https://gateway.test/v1', apiKey: 'key', model: 'MiniMax-H3@video-1' }),
    readSource: () => ({ data: Buffer.from('png'), mimeType: 'image/png' }),
    saveArtifact: () => ({ sourcePath: 'unused.mp4', mimeType: 'video/mp4', size: 1 }),
    fetch: async (_input, init) => Response.json({ id: 'task-1', status: 'succeeded', output: { url: 'https://attacker.test/video.mp4', mime_type: 'video/mp4', width: 1280, height: 720, duration_ms: 6000, byte_size: 10 } }, { status: init?.method === 'POST' ? 202 : 200 }),
  })
  await assert.rejects(service.generateVideo(sessionId, { prompt: '生成视频', mode: 'text_to_video', parameters: { fps: 30 } }), /unsupported_media_video_parameter:fps/)
  await assert.rejects(service.generateVideo(sessionId, { prompt: '生成视频', mode: 'text_to_video' }), /media_video_output_invalid_origin/)
})

test('video generation rejects values unsupported by the current model before submission', async () => {
  let calls = 0
  const service = new MediaService({
    resolveModel: () => null,
    resolveVideoModel: () => ({
      id: 'video-1', protocol: 'monkeyai_video', baseUrl: 'https://gateway.test/v1', apiKey: 'key', model: 'video@video-1',
      config: {
        modes: ['text_to_video'],
        params: [
          { name: 'aspect_ratio', type: 'string', choices: ['16:9', '9:16'] },
          { name: 'duration_seconds', type: 'integer', min: 5, max: 10 },
        ],
      },
    }),
    readSource: () => ({ data: Buffer.from('png'), mimeType: 'image/png' }),
    saveArtifact: () => ({ sourcePath: 'unused.mp4', mimeType: 'video/mp4', size: 1 }),
    fetch: async () => { calls++; return Response.json({}) },
  })

  await assert.rejects(service.generateVideo(sessionId, { prompt: '生成视频', mode: 'text_to_video', parameters: { aspect_ratio: '1:1' } }), /unsupported_media_video_parameter_value:aspect_ratio:1:1/)
  await assert.rejects(service.generateVideo(sessionId, { prompt: '生成视频', mode: 'image_to_video', references: [{ role: 'first_frame', source_path: 'reference.png' }] }), /unsupported_media_video_mode:image_to_video/)
  assert.equal(calls, 0)
})

/**
 * [INPUT]: 依赖 MediaService、sharp、视频网关 fetch 替身与本地产物替身。
 * [OUTPUT]: 验证参考图上传（含把 webp/gif/svg 参考图转成 PNG）、异步轮询、有限重试、失败原因、视频下载和输入边界。
 * [POS]: Media MCP 视频生成端到端单元测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { MediaService } from './media-service.ts'
import { generateBackendVideo } from './video-backend.ts'
import type { SaveMediaArtifactInput } from './types.ts'

const sessionId = '12345678-1234-1234-1234-123456789abc'
const video = Buffer.from('mock-mp4-video')
const retryConfig = { id: 'video-1', protocol: 'monkeyai_video' as const, baseUrl: 'https://gateway.test/v1', apiKey: 'key', model: 'video@video-1' }
const retryInput = { prompt: '生成视频', mode: 'text_to_video' as const, references: [], parameters: {} }
const successfulTask = { id: 'task-1', status: 'succeeded', output: { url: '/v1/videos/outputs/output-1', mime_type: 'video/mp4', width: 1280, height: 720, duration_ms: 6000, byte_size: video.length } }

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

test('video generation converts canvas webp/gif/svg references to PNG before upload', async () => {
  const source = async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } } }).png().toBuffer()
    return { webp: await sharp(png).webp().toBuffer(), gif: await sharp(png).gif().toBuffer(), svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#abcdef"/></svg>') }
  }
  const { webp, gif, svg } = await source()
  const uploads: Array<{ name: string; type: string }> = []
  const readOptions: unknown[] = []
  const service = new MediaService({
    resolveModel: () => null,
    resolveVideoModel: () => ({ id: 'video-1', protocol: 'monkeyai_video', baseUrl: 'https://gateway.test/v1', apiKey: 'key', model: 'MiniMax-H3@video-1' }),
    readSource: (_sessionId, sourcePath, options) => {
      readOptions.push(options)
      return sourcePath.endsWith('.svg') ? { data: svg, mimeType: 'image/svg+xml', sourcePath } : { data: sourcePath.endsWith('.gif') ? gif : webp, mimeType: sourcePath.endsWith('.gif') ? 'image/gif' : 'image/webp', sourcePath }
    },
    saveArtifact: () => ({ sourcePath: 'unused.mp4', mimeType: 'video/mp4', size: 1 }),
    fetch: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/videos/inputs')) {
        const file = (init?.body as FormData).get('file') as Blob
        uploads.push({ name: (file as File).name, type: file.type })
        return Response.json({ file_id: `input-${uploads.length}` }, { status: 201 })
      }
      if (url.endsWith('/videos/generations')) return Response.json(successfulTask, { status: 202 })
      return new Response(video, { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(video.length) } })
    },
  })

  await service.generateVideo(sessionId, {
    prompt: '按参考图生成视频', mode: 'reference_image_to_video',
    references: [{ role: 'reference_image', source_path: '.monkeyai/design/canvas/assets/images/frame.webp' }, { role: 'reference_image', source_path: '.monkeyai/design/canvas/assets/images/mark.gif' }, { role: 'reference_image', source_path: '.monkeyai/design/canvas/assets/images/logo.svg' }],
  })

  assert.deepEqual(uploads, [{ name: 'reference.png', type: 'image/png' }, { name: 'reference.png', type: 'image/png' }, { name: 'reference.png', type: 'image/png' }], '非 PNG/JPEG 的画布参考图先转成 PNG 再上传')
  assert.deepEqual(readOptions, [{ allowCanvasSvg: true }, { allowCanvasSvg: true }, { allowCanvasSvg: true }], '画布 SVG 参考图必须显式允许读取')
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

test('video polling and download retry transient failures without creating another task', async () => {
  let submissions = 0, polls = 0, downloads = 0
  const progress: string[] = []
  const result = await generateBackendVideo(retryConfig, retryInput, async input => {
    const url = String(input)
    if (url.endsWith('/generations')) { submissions++; return Response.json({ id: 'task-1', status: 'running' }) }
    if (url.endsWith('/tasks/task-1')) {
      polls++
      if (polls === 1) throw new TypeError('fetch failed')
      if (polls === 2) return Response.json({ error: 'gateway temporarily unavailable' }, { status: 503 })
      return Response.json(successfulTask)
    }
    downloads++
    if (downloads === 1) return new Response('', { status: 502 })
    return new Response(video, { headers: { 'content-type': 'video/mp4' } })
  }, undefined, status => progress.push(status))
  assert.equal(submissions, 1)
  assert.equal(polls, 3)
  assert.equal(downloads, 2)
  assert.deepEqual(result.data, video)
  assert.equal(progress.filter(status => status.startsWith('正在重试')).length, 3)
  assert.ok(progress.some(status => status.includes('gateway temporarily unavailable')))
})

test('video retries an explicitly failed task and keeps the same prompt and references', async () => {
  let uploads = 0
  const submissions: any[] = []
  const progress: string[] = []
  await generateBackendVideo(retryConfig, { ...retryInput, mode: 'image_to_video', references: [{ role: 'first_frame', source: { data: Buffer.from('png'), mimeType: 'image/png' } }] }, async (input, init) => {
    if (String(input).endsWith('/inputs')) {
      uploads++
      if (uploads === 1) return Response.json({ error: 'upload unavailable' }, { status: 503 })
      return Response.json({ file_id: 'input-1' })
    }
    if (String(input).endsWith('/generations')) {
      submissions.push(JSON.parse(String(init?.body)))
      if (submissions.length === 1) return Response.json({ id: 'failed-task', status: 'failed', error_code: 'upstream_error', error_message: '供应商暂时不可用' })
      return Response.json(successfulTask)
    }
    return new Response(video, { headers: { 'content-type': 'video/mp4' } })
  }, undefined, status => progress.push(status))
  assert.equal(uploads, 2, '上传成功后重试生成复用已有参考图')
  assert.equal(submissions.length, 2)
  assert.deepEqual(submissions[0], submissions[1])
  assert.ok(progress.some(status => status.includes('供应商暂时不可用')))
})

test('video task retries stop after two retries and retain the final failure reason', async () => {
  let submissions = 0
  await assert.rejects(generateBackendVideo(retryConfig, retryInput, async () => {
    submissions++
    return Response.json({ id: `task-${submissions}`, status: 'failed', error_code: 'upstream_error', error_message: `供应商失败 ${submissions}` })
  }), /media_video_generation_failed:upstream_error:供应商失败 3/)
  assert.equal(submissions, 3)
})

test('video does not retry permanent failures or ambiguous submissions', async () => {
  for (const response of [
    () => Response.json({ id: 'task-1', status: 'failed', error_code: 'content_policy_violation', error_message: '内容审核不通过' }),
    () => Response.json({ error: { message: 'key expired' } }, { status: 401 }),
    () => Response.json({ error: 'submission result unknown' }, { status: 503 }),
    () => { throw new TypeError('submission connection lost') },
  ]) {
    let submissions = 0
    await assert.rejects(generateBackendVideo(retryConfig, retryInput, async () => { submissions++; return response() }))
    assert.equal(submissions, 1)
  }
})

test('video retries explicitly rate-limited submissions', async () => {
  let submissions = 0
  await generateBackendVideo(retryConfig, retryInput, async input => {
    if (String(input).endsWith('/generations')) {
      submissions++
      return submissions === 1 ? Response.json({ error: 'rate limited' }, { status: 429 }) : Response.json(successfulTask)
    }
    return new Response(video, { headers: { 'content-type': 'video/mp4' } })
  })
  assert.equal(submissions, 2)
})

test('video retry deadline preserves the original error instead of submitting again', async () => {
  let submissions = 0
  await assert.rejects(generateBackendVideo({ ...retryConfig, timeoutMs: 100 }, retryInput, async () => {
    submissions++
    return Response.json({ id: 'task-1', status: 'failed', error_code: 'upstream_error', error_message: 'deadline exhausted' })
  }), /deadline exhausted/)
  assert.equal(submissions, 1)
})

test('video polling and download retry exhaustion preserves the reason without resubmitting', async () => {
  for (const phase of ['poll', 'download']) {
    let submissions = 0, failures = 0
    await assert.rejects(generateBackendVideo(retryConfig, retryInput, async input => {
      if (String(input).endsWith('/generations')) {
        submissions++
        return Response.json(phase === 'poll' ? { id: 'task-1', status: 'running' } : successfulTask)
      }
      failures++
      return Response.json({ error: `${phase} temporarily unavailable` }, { status: 503 })
    }), new RegExp(`${phase} temporarily unavailable`))
    assert.equal(submissions, 1)
    assert.equal(failures, 3)
  }
})

test('video retries a truncated poll response but does not retry quota errors', async () => {
  let polls = 0
  await generateBackendVideo(retryConfig, retryInput, async input => {
    if (String(input).endsWith('/generations')) return Response.json({ id: 'task-1', status: 'running' })
    if (String(input).endsWith('/tasks/task-1')) return ++polls === 1 ? new Response('{') : Response.json(successfulTask)
    return new Response(video, { headers: { 'content-type': 'video/mp4' } })
  })
  assert.equal(polls, 2)
  let calls = 0
  await assert.rejects(generateBackendVideo(retryConfig, retryInput, async () => {
    calls++
    return Response.json({ error: { code: 'insufficient_quota', message: '余额不足' } }, { status: 429 })
  }), /insufficient_quota:余额不足/)
  assert.equal(calls, 1)
})

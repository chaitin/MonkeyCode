/**
 * [INPUT]: 依赖媒体网关适配器和请求替身。
 * [OUTPUT]: 提供生图归属、下载边界、任务异常诊断及原任务恢复不重提测试。
 * [POS]: 媒体 HTTP 契约验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { generateBackendImage } from './backend.ts'
import type { ResolvedMediaModel } from './types.ts'

const config: ResolvedMediaModel = {
  id: 'image-1',
  protocol: 'monkeyai_image',
  baseUrl: 'https://gateway.test/v1',
  apiKey: 'invoke-key',
  model: 'image-router@image-1',
}

test('backend image generation submits the first catalog model and downloads its output', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const logs: string[] = []
  const image = Buffer.from('image-result')
  const result = await generateBackendImage(config, { prompt: 'Draw a product hero', parameters: { quality: '2K', aspect_ratio: '16:9', count: 1 } }, async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    if (url === 'https://gateway.test/v1/images/generations') return Response.json({ id: 'task-1', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/output-1', mime_type: 'image/png' }] }, { status: 202 })
    if (url === 'https://gateway.test/v1/images/outputs/output-1') return new Response(image, { headers: { 'content-type': 'image/png' } })
    return new Response(null, { status: 404 })
  }, line => logs.push(line))
  assert.deepEqual(result, { data: image, mimeType: 'image/png' })
  assert.match(logs[0] ?? '', /media backend start operation=generate.*references=0.*"quality":"2K"/)
  assert.match(logs[1] ?? '', /task accepted.*task_id=task-1.*status=succeeded/)
  assert.match(logs[2] ?? '', /media backend complete.*task_id=task-1.*outputs=1.*bytes=12.*mime_type=image\/png/)
  assert.doesNotMatch(logs.join('\n'), /Draw a product hero|invoke-key/)
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { model: 'image-router@image-1', prompt: 'Draw a product hero', quality: '2K', aspect_ratio: '16:9', count: 1 })
  assert.equal(new Headers(calls[0]?.init?.headers).get('x-api-key'), 'invoke-key')
  assert.equal(new Headers(calls[1]?.init?.headers).get('x-api-key'), 'invoke-key')
})

test('backend lets the image model apply its configured defaults', async () => {
  let body: Record<string, unknown> = {}
  await generateBackendImage(config, { prompt: 'Draw without optional parameters', parameters: {} }, async (input, init) => {
    if (String(input).endsWith('/images/generations')) {
      body = JSON.parse(String(init?.body))
      return Response.json({ id: 'task-defaults', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/defaults', mime_type: 'image/png' }] })
    }
    return new Response(Buffer.from('image'), { headers: { 'content-type': 'image/png' } })
  })
  assert.deepEqual(body, {
    model: 'image-router@image-1',
    prompt: 'Draw without optional parameters',
  })
})

test('backend rejects fields outside the image gateway contract', async () => {
  await assert.rejects(
    () => generateBackendImage(config, { prompt: 'Draw safely', parameters: { output_format: 'png' } }, async () => new Response()),
    /unsupported_media_parameter:output_format/,
  )
  await assert.rejects(() => generateBackendImage(config, { prompt: 'Draw safely', parameters: { size: '2K' } }, async () => new Response()), /unsupported_media_parameter:size/)
})

test('backend validates image gateway parameter values before sending a request', async () => {
  let calls = 0
  const fetch = async () => { calls++; return new Response() }
  await assert.rejects(() => generateBackendImage(config, { prompt: 'Draw safely', parameters: { quality: 'HD' } }, fetch), /invalid_media_quality/)
  await assert.rejects(() => generateBackendImage(config, { prompt: 'Draw safely', parameters: { aspect_ratio: 'square' } }, fetch), /invalid_media_aspect_ratio/)
  await assert.rejects(() => generateBackendImage(config, { prompt: 'Draw safely', parameters: { count: 2 } }, fetch), /invalid_media_count/)
  assert.equal(calls, 0)
})

test('backend preserves the requested ratio and selects a compatible model quality', async () => {
  let body: Record<string, unknown> = {}
  const configured: ResolvedMediaModel = {
    ...config,
    config: {
      qualities: ['1K', '2K', '4K'],
      aspect_ratios: ['1:1', '4:5', '16:9'],
      default_quality: '2K',
      default_aspect_ratio: '1:1',
      allowed_aspect_ratios: { '1K': ['1:1', '4:5', '16:9'], '2K': ['1:1', '4:5', '16:9'], '4K': ['1:1'] },
    },
  }
  await generateBackendImage(configured, { prompt: 'Draw a vertical poster', parameters: { quality: '4K', aspect_ratio: '4:5', count: 1 } }, async (input, init) => {
    if (String(input).endsWith('/images/generations')) {
      body = JSON.parse(String(init?.body))
      return Response.json({ id: 'task-compatible', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/compatible', mime_type: 'image/png' }] })
    }
    return new Response(Buffer.from('image'), { headers: { 'content-type': 'image/png' } })
  })
  assert.deepEqual(body, { model: 'image-router@image-1', prompt: 'Draw a vertical poster', quality: '2K', aspect_ratio: '4:5', count: 1 })
})

test('backend rejects a ratio unsupported by every model quality before submission', async () => {
  let calls = 0
  const configured: ResolvedMediaModel = {
    ...config,
    config: {
      qualities: ['1K', '2K'],
      aspect_ratios: ['1:1', '16:9'],
      allowed_aspect_ratios: { '1K': ['1:1', '16:9'], '2K': ['1:1'] },
    },
  }
  await assert.rejects(
    () => generateBackendImage(configured, { prompt: 'Draw a poster', parameters: { quality: '2K', aspect_ratio: '4:5' } }, async () => { calls++; return new Response() }),
    /unsupported_media_parameter_combination:quality=2K,aspect_ratio=4:5,allowed=1K\+1:1,1K\+16:9,2K\+1:1/,
  )
  assert.equal(calls, 0)
})

test('backend does not downgrade an explicit upscale quality', async () => {
  let calls = 0
  const configured: ResolvedMediaModel = {
    ...config,
    config: {
      qualities: ['1K', '4K'],
      aspect_ratios: ['1:1', '4:5'],
      allowed_aspect_ratios: { '1K': ['1:1', '4:5'], '4K': ['1:1'] },
    },
  }
  await assert.rejects(
    () => generateBackendImage(configured, { prompt: 'Upscale exactly', parameters: { quality: '4K', aspect_ratio: '4:5' }, preserveQuality: true }, async () => { calls++; return new Response() }),
    /unsupported_media_parameter_combination/,
  )
  assert.equal(calls, 0)
})

test('backend image editing uploads references before creating an edit task', async () => {
  const paths: string[] = []
  let editBody: Record<string, unknown> = {}
  const result = await generateBackendImage(config, {
    prompt: 'Replace the background',
    parameters: { quality: '1K', aspect_ratio: '1:1' },
    images: [{ data: Buffer.from('source'), mimeType: 'image/png' }],
  }, async (input, init) => {
    const url = String(input)
    paths.push(new URL(url).pathname)
    assert.equal(new Headers(init?.headers).get('x-api-key'), 'invoke-key')
    if (url.endsWith('/images/inputs')) {
      assert.ok(init?.body instanceof FormData)
      return Response.json({ file_id: 'file-1' }, { status: 201 })
    }
    if (url.endsWith('/images/edits')) {
      editBody = JSON.parse(String(init?.body))
      return Response.json({ id: 'task-2', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/output-2', mime_type: 'image/webp' }] }, { status: 202 })
    }
    return new Response(Buffer.from('edited'), { headers: { 'content-type': 'image/webp' } })
  })
  assert.deepEqual(paths, ['/v1/images/inputs', '/v1/images/edits', '/v1/images/outputs/output-2'])
  assert.deepEqual(editBody, { model: 'image-router@image-1', prompt: 'Replace the background', images: [{ file_id: 'file-1' }], quality: '1K', aspect_ratio: '1:1' })
  assert.equal(result.data.toString(), 'edited')
})

test('backend image errors preserve nested status, code, and message', async () => {
  await assert.rejects(
    () => generateBackendImage(config, { prompt: 'Draw safely', parameters: {} }, async () => Response.json({ error: { code: 'insufficient_credits', message: '积分不足' } }, { status: 402 })),
    /media_backend_error:402:insufficient_credits:积分不足/,
  )
})

for (const status of ['failed', 'unknown', 'expired'] as const) {
  test(`backend preserves ${status} task diagnostics after polling without resubmission`, async () => {
    const calls: string[] = [], accepted: string[] = [], logs: string[] = []
    await assert.rejects(() => generateBackendImage(config, { prompt: 'Draw safely', parameters: {} }, async (input, init) => {
      calls.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)
      return init?.method === 'POST'
        ? Response.json({ id: 'task-diagnosis', status: 'pending' })
        : Response.json({ id: 'task-diagnosis', status, error_code: 'upstream_error', error_message: '上游任务响应异常' })
    }, line => logs.push(line), { accepted: async task => { accepted.push(task.id) } }), (error: Error) => {
      assert.match(error.message, new RegExp(`^media_generation_${status}:task_id=task-diagnosis:model_id=image-1:upstream_error:上游任务响应异常`))
      if (status === 'unknown') assert.match(error.message, /不要直接重新提交/)
      return true
    })
    assert.deepEqual(calls, ['POST /v1/images/generations', 'GET /v1/images/tasks/task-diagnosis'])
    assert.deepEqual(accepted, ['task-diagnosis'])
    assert.match(logs.at(-1)!, /task_id=task-diagnosis:model_id=image-1:upstream_error:上游任务响应异常/)
    assert.doesNotMatch(logs.join('\n'), /Draw safely|invoke-key/)
  })
}

test('unknown image result without a provider reason explains uncertainty and keeps task identity', async () => {
  await assert.rejects(() => generateBackendImage(config, { prompt: 'test', parameters: {} }, async () => Response.json({ id: 'task-unknown', status: 'unknown' })), /media_generation_unknown:task_id=task-unknown:model_id=image-1:网关无法确认图片任务结果/)
})

test('succeeded image task without outputs reports missing output rather than generation succeeded', async () => {
  await assert.rejects(() => generateBackendImage(config, { prompt: 'test', parameters: {} }, async () => Response.json({ id: 'task-empty', status: 'succeeded', outputs: [] })), /media_output_missing:task_id=task-empty:model_id=image-1/)
})

test('image task recovery only queries the saved task without uploading or submitting', async () => {
  const calls: string[] = []
  const result = await generateBackendImage(config, { prompt: 'test', parameters: {}, images: [{ data: Buffer.from('reference'), mimeType: 'image/png' }] }, async (input, init) => {
    assert.equal(init?.method, undefined)
    const path = new URL(String(input)).pathname
    calls.push(path)
    return path.endsWith('/tasks/task-original')
      ? Response.json({ id: 'task-original', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/original', mime_type: 'image/png' }] })
      : new Response(Buffer.from('image'), { headers: { 'content-type': 'image/png' } })
  }, undefined, { resume: { id: 'task-original', baseUrl: config.baseUrl, modelId: config.id, providerModel: config.model }, accepted: async () => { assert.fail('recovery cannot create another task') } })
  assert.equal(result.data.toString(), 'image')
  assert.deepEqual(calls, ['/v1/images/tasks/task-original', '/v1/images/outputs/original'])
})

test('backend image output cannot redirect the invocation key to another origin', async () => {
  await assert.rejects(() => generateBackendImage(config, { prompt: 'Draw safely', parameters: {} }, async () => Response.json({ id: 'task-3', status: 'succeeded', outputs: [{ url: 'https://attacker.test/image.png', mime_type: 'image/png' }] }, { status: 202 })), /media_output_invalid_origin/)
})

test('session attribution is attached to task creation only and cannot replace authentication', async () => {
  const session = '10000000-0000-4000-8000-000000000001'
  const parent = '20000000-0000-4000-8000-000000000001'
  const headers = { 'X-MAI-Session-ID': session, 'X-MAI-Parent-Session-ID': parent, 'X-Api-Key': 'untrusted-key', Authorization: 'untrusted' }
  await generateBackendImage({ ...config, headers }, { prompt: 'test', parameters: {}, images: [{ data: Buffer.from('source'), mimeType: 'image/png' }] }, async (input, init) => {
    const path = new URL(String(input)).pathname
    const sent = new Headers(init?.headers)
    assert.equal(sent.get('X-Api-Key'), 'invoke-key')
    assert.equal(sent.get('Authorization'), null)
    if (path.endsWith('/images/edits')) {
      assert.equal(sent.get('X-MAI-Session-ID'), session)
      assert.equal(sent.get('X-MAI-Parent-Session-ID'), parent)
      return Response.json({ id: 't', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/o', mime_type: 'image/png' }] })
    }
    assert.equal(sent.get('X-MAI-Session-ID'), null)
    if (path.endsWith('/images/inputs')) return Response.json({ file_id: 'f' })
    return new Response(Buffer.from('image'), { headers: { 'content-type': 'image/png' } })
  })
})

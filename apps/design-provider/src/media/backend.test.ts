/**
 * [INPUT]: 依赖媒体网关适配器和请求替身。
 * [OUTPUT]: 提供生图归属和下载边界测试。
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
  const result = await generateBackendImage(config, { prompt: 'Draw a product hero', parameters: { size: '2K', ratio: '16:9' } }, async (input, init) => {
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

test('backend supplies valid defaults when image generation only has a prompt', async () => {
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
    quality: '1K',
    aspect_ratio: '1:1',
    count: 1,
  })
})

test('backend forwards provider-specific image parameters without silently filtering them', async () => {
  let body: Record<string, unknown> = {}
  await generateBackendImage(config, {
    prompt: 'Create a reusable asset',
    parameters: {
      output_format: 'png',
      background: 'transparent',
      input_fidelity: 'high',
      seed: 42,
      provider_options: { safety: 'standard' },
    },
  }, async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/images/generations')) {
      body = JSON.parse(String(init?.body))
      return Response.json({ id: 'task-parameters', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/parameters', mime_type: 'image/png' }] })
    }
    return new Response(Buffer.from('image'), { headers: { 'content-type': 'image/png' } })
  })
  assert.deepEqual(body, {
    model: 'image-router@image-1',
    prompt: 'Create a reusable asset',
    quality: '1K',
    aspect_ratio: '1:1',
    count: 1,
    output_format: 'png',
    background: 'transparent',
    input_fidelity: 'high',
    seed: 42,
    provider_options: { safety: 'standard' },
  })
})

test('backend rejects parameters that could override the request contract', async () => {
  await assert.rejects(
    () => generateBackendImage(config, { prompt: 'Draw safely', parameters: { model: 'attacker-model' } }, async () => new Response()),
    /reserved_media_parameter/,
  )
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

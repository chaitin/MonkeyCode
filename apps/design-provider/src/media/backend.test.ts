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
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { model: 'image-router@image-1', prompt: 'Draw a product hero', quality: '2K', aspect_ratio: '16:9' })
  assert.equal(new Headers(calls[0]?.init?.headers).get('x-api-key'), 'invoke-key')
  assert.equal(new Headers(calls[1]?.init?.headers).get('x-api-key'), 'invoke-key')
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

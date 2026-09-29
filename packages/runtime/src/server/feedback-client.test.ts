import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InvalidParams, MONKEYAI_METHODS as M, type FeedbackSubmitRequest } from '@monkeyai/protocol'
import { AgentApi, ApiError } from './api.ts'
import { FeedbackClient } from './feedback-client.ts'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const png = `data:image/png;base64,${PNG}`
const webp = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA='
const response = (created: boolean) => ({
  id: 'feedback-1', created_at: '2026-09-29T10:00:00Z', user_id: 'never-forward', request_hash: 'never-forward',
  attachments: [{ id: 'attachment-1', mime_type: 'image/png', byte_size: 70, width: 1, height: 1, downloadable: true, object_key: 'never-forward' }],
  ...(created ? {} : { note: 'idempotent replay' }),
})
const client = (clientVersion = '26.928.1') => new FeedbackClient(new AgentApi('https://server.invalid/prefix', async () => 'access-secret'), { clientVersion, platform: 'desktop' })

test('feedback goes out as multipart over OAuth with version, platform and every image under the same field', async t => {
  let seen: FormData | null = null
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://server.invalid/prefix/api/v1/feedback')
    assert.equal(options.method, 'POST')
    const headers = new Headers(options.headers)
    assert.equal(headers.get('authorization'), 'Bearer access-secret')
    assert.equal(headers.get('idempotency-key'), 'attempt-1')
    assert.equal(headers.has('content-type'), false, 'fetch must generate the multipart boundary')
    assert.ok(options.body instanceof FormData)
    seen = await new Request(url, options).formData()
    return Response.json(response(true), { status: 201 })
  })
  const result = await client().submit({ category: 'bug', content: '画布拖图片会卡住', rating: 2, images: [png, webp], idempotencyKey: 'attempt-1' })
  assert.equal(result.error, null)
  assert.deepEqual(result.data, {
    id: 'feedback-1', created_at: '2026-09-29T10:00:00Z', created: true,
    attachments: [{ id: 'attachment-1', mime_type: 'image/png', byte_size: 70, width: 1, height: 1, downloadable: true }],
  })
  assert.doesNotMatch(JSON.stringify(result), /never-forward|object_key|request_hash/)
  const form = seen!
  assert.equal(form.get('category'), 'bug')
  assert.equal(form.get('content'), '画布拖图片会卡住')
  assert.equal(form.get('rating'), '2')
  assert.equal(form.get('platform'), 'desktop')
  assert.equal(form.get('client_version'), '26.928.1')
  const images = form.getAll('images') as File[]
  assert.deepEqual(images.map(file => [file.name, file.type]), [['feedback-1.png', 'image/png'], ['feedback-2.webp', 'image/webp']])
  assert.equal(Buffer.from(await images[0]!.arrayBuffer()).toString('base64'), PNG)
})

test('optional fields stay out of the form; an idempotent replay comes back as not created', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const form = await new Request(url, options).formData()
    assert.deepEqual([...form.keys()].sort(), ['category', 'client_version', 'content', 'platform'])
    assert.equal(new Headers(options.headers).has('idempotency-key'), false)
    return Response.json(response(false), { status: 200 })
  })
  const result = await client('x'.repeat(80)).submit({ category: 'experience', content: '挺好用' })
  assert.equal(result.data?.created, false)
})

test('client_version is cut to the server limit of 64 characters', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const form = await new Request(url, options).formData()
    assert.equal((form.get('client_version') as string).length, 64)
    return Response.json(response(true), { status: 201 })
  })
  assert.equal((await client('v'.repeat(80)).submit({ category: 'other', content: 'x' })).error, null)
})

test('server outcomes map to stable issues and never throw', async t => {
  const cases: [number | 'network' | 'malformed', string][] = [
    [400, 'invalid'], [413, 'invalid'], [401, 'unauthorized'], [404, 'unsupported'], [501, 'unsupported'], [409, 'conflict'], [500, 'unavailable'], [503, 'unavailable'],
    ['network', 'unavailable'], ['malformed', 'invalid_response'],
  ]
  for (const [status, issue] of cases) {
    t.mock.method(globalThis, 'fetch', async () => {
      if (status === 'network') throw new TypeError('fetch failed')
      if (status === 'malformed') return Response.json({ id: 'feedback-1', created_at: 'not a date', attachments: [] }, { status: 201 })
      return Response.json({ error: { code: 'x', message: 'never-forward' } }, { status })
    })
    t.mock.method(console, 'warn', () => {})
    const result = await client().submit({ category: 'bug', content: 'x' })
    assert.deepEqual(result, { data: null, error: issue }, String(status))
  }
})

test('a missing token is reported as unauthorized without a request; stop() makes later submits unavailable', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json(response(true), { status: 201 }) })
  const anonymous = new FeedbackClient(new AgentApi('https://server.invalid', async () => null), { clientVersion: 'dev', platform: 'desktop' })
  assert.deepEqual(await anonymous.submit({ category: 'bug', content: 'x' }), { data: null, error: 'unauthorized' })
  const stopped = client()
  stopped.stop()
  assert.deepEqual(await stopped.submit({ category: 'bug', content: 'x' }), { data: null, error: 'unavailable' })
  assert.equal(calls, 0)
  assert.ok(new ApiError(401, 'x') instanceof Error)
})

test('the method table enforces the server limits and keeps only whitelisted fields', () => {
  const params = (value: unknown) => M.feedbackSubmit.params(value)
  const reason = (value: unknown) => { try { params(value); return null } catch (error) { return error instanceof InvalidParams ? error.reason : String(error) } }
  assert.deepEqual(params({ category: 'bug', content: ' x ', rating: 5, images: [png], idempotencyKey: 'a-b_C', platform: 'web', user_id: 'other' }), { category: 'bug', content: ' x ', rating: 5, images: [png], idempotencyKey: 'a-b_C' } satisfies FeedbackSubmitRequest)
  assert.equal(reason({ category: 'bug', images: [png] }), null, 'images alone are enough')
  assert.equal(reason({ category: 'praise', content: 'x' }), 'invalid_category')
  assert.equal(reason({ content: 'x' }), 'invalid_category')
  assert.equal(reason({ category: 'bug' }), 'empty_feedback')
  assert.equal(reason({ category: 'bug', content: '  \n' }), 'empty_feedback')
  assert.equal(reason({ category: 'bug', content: '字'.repeat(5000) }), null)
  assert.equal(reason({ category: 'bug', content: '字'.repeat(5001) }), 'invalid_content')
  assert.equal(reason({ category: 'bug', content: 'x', rating: 0 }), 'invalid_rating')
  assert.equal(reason({ category: 'bug', content: 'x', rating: 6 }), 'invalid_rating')
  assert.equal(reason({ category: 'bug', content: 'x', rating: 2.5 }), 'invalid_rating')
  assert.equal(reason({ category: 'bug', images: [png, png, png, png] }), 'too_many_images')
  assert.equal(reason({ category: 'bug', images: ['data:image/gif;base64,R0lGODlhAQABAAAAACw='] }), 'invalid_images')
  assert.equal(reason({ category: 'bug', images: ['data:image/png;base64,not base64!'] }), 'invalid_images')
  assert.equal(reason({ category: 'bug', images: [42] }), 'invalid_images')
  // 5 MiB 的图片刚好放行，再多一个字节就拒绝；三张合计不能超过 15 MiB
  const bytes = (n: number) => `data:image/png;base64,${Buffer.alloc(n, 1).toString('base64')}`
  assert.equal(reason({ category: 'bug', images: [bytes(5 * 1024 * 1024)] }), null)
  assert.equal(reason({ category: 'bug', images: [bytes(5 * 1024 * 1024 + 1)] }), 'invalid_images')
  assert.equal(reason({ category: 'bug', images: [bytes(5 * 1024 * 1024), bytes(5 * 1024 * 1024), bytes(5 * 1024 * 1024)] }), null)
  assert.equal(reason({ category: 'bug', images: [bytes(5 * 1024 * 1024), bytes(5 * 1024 * 1024), bytes(5 * 1024 * 1024 - 2), bytes(3)] }), 'too_many_images')
  assert.equal(reason({ category: 'bug', content: 'x', idempotencyKey: '' }), 'invalid_idempotencyKey')
  assert.equal(reason({ category: 'bug', content: 'x', idempotencyKey: 'has space' }), 'invalid_idempotencyKey')
  assert.equal(reason({ category: 'bug', content: 'x', idempotencyKey: 'k'.repeat(129) }), 'invalid_idempotencyKey')
})

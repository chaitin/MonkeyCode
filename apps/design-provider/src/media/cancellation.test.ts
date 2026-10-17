/**
 * [INPUT]: 依赖真实 MCP HTTP 入口、独立请求取消信号和网关替身。
 * [OUTPUT]: 验证取消终止对应网关请求，保留并发调用并阻止迟到产物保存。
 * [POS]: 引擎调用到媒体网络与存储的取消回归；不推断外部网关任务已停止。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { startLoopbackMcp, statelessMcp } from '@monkeyai/capability-kit'
import { MediaService } from './media-service.ts'
import { mediaTools, MEDIA_TOOLS } from './tools.ts'
import type { MediaServiceDeps } from './types.ts'

function service(fetch: typeof globalThis.fetch, saved: string[]) {
  return new MediaService({
    resolveModel: () => ({ id: 'image', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'test-key', model: 'image' }),
    readSource: () => { throw new Error('unexpected source read') },
    saveArtifact: (sessionId, input) => {
      saved.push(input.prompt)
      return { sourcePath: `${sessionId}/${saved.length}.png`, mimeType: input.mimeType, size: input.data.length }
    },
    fetch,
  } satisfies MediaServiceDeps)
}

async function until(condition: () => boolean) {
  const deadline = Date.now() + 2000
  while (!condition() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(condition(), 'condition did not become true')
}

test('aborting one engine-style MCP HTTP request cancels its gateway fetch without stopping another call in the same session', { timeout: 10_000 }, async t => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#ffffff' } }).png().toBuffer()
  const pending = new Map<string, { signal: AbortSignal; finish(): void }>()
  const saved: string[] = []
  const media = service(async (input, init) => {
    if (String(input).includes('/images/outputs/')) return new Response(png, { headers: { 'Content-Type': 'image/png' } })
    const prompt = JSON.parse(String(init?.body)).prompt as string
    const signal = init?.signal
    assert.ok(signal)
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      pending.set(prompt, { signal, finish: () => {
        signal.removeEventListener('abort', abort)
        resolve(Response.json({ id: prompt, status: 'succeeded', outputs: [{ url: `/v1/images/outputs/${prompt}`, mime_type: 'image/png' }] }))
      } })
      if (signal.aborted) abort()
    })
  }, saved)
  const server = await startLoopbackMcp({ name: 'cancel-test', authenticate: value => value === 'test-token', routes: {
    '/media': statelessMcp({ name: 'media', version: '1', tools: MEDIA_TOOLS, call: mediaTools({ media, session: () => 'same-session' }) }),
  } })
  const first = new AbortController(), second = new AbortController()
  t.after(async () => { first.abort(); second.abort(); await server.close() })
  // Go 引擎的 HTTPTransport 用请求 context 中止 HTTP，不依赖独立 POST 的取消通知。
  const call = (prompt: string, signal: AbortSignal) => fetch(server.url('/media'), {
    method: 'POST', signal,
    headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: prompt, method: 'tools/call', params: { name: 'media_generate_image', arguments: { prompt } } }),
  })
  const cancelled = assert.rejects(call('first', first.signal))
  const succeeding = call('second', second.signal)
  void succeeding.catch(() => {})
  await until(() => pending.size === 2)
  first.abort()
  await cancelled
  await until(() => pending.get('first')!.signal.aborted)
  assert.equal(pending.get('second')!.signal.aborted, false)
  pending.get('second')!.finish()
  const response = await succeeding
  assert.equal(response.status, 200)
  const result = await response.json() as { error?: unknown; result?: { isError?: boolean } }
  assert.equal(result.error, undefined)
  assert.notEqual(result.result?.isError, true)
  assert.deepEqual(saved, ['second'])
})

test('a late output from a transport that ignores cancellation cannot be saved', async () => {
  const abort = new AbortController(), saved: string[] = []
  let downloading = false, finish!: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  const media = service(async input => {
    if (String(input).endsWith('/images/generations')) return Response.json({ id: 'task', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/task', mime_type: 'image/png' }] })
    downloading = true
    await hold
    return new Response('late image', { headers: { 'Content-Type': 'image/png' } })
  }, saved)
  const handle = mediaTools({ media, session: () => 'session' })
  const task = handle('media_generate_image', { prompt: 'cancelled' }, { headers: {}, signal: abort.signal, progress: async () => {} })
  await until(() => downloading)
  abort.abort()
  finish()
  assert.equal((await task).isError, true)
  assert.deepEqual(saved, [])
})

test('an already cancelled request performs no gateway or artifact work', async () => {
  const saved: string[] = [], abort = new AbortController()
  let fetched = false
  const media = service(async () => { fetched = true; return new Response() }, saved)
  abort.abort()
  const handle = mediaTools({ media, session: () => 'session' })
  await assert.rejects(handle('media_generate_image', { prompt: 'cancelled' }, { headers: {}, signal: abort.signal, progress: async () => {} }))
  assert.equal(fetched, false)
  assert.deepEqual(saved, [])
})

test('cancelling an accepted video task stops subsequent polling and does not save an artifact', { timeout: 5000 }, async () => {
  const abort = new AbortController()
  let polling = false, requests = 0, saved = 0
  const media = new MediaService({
    resolveModel: () => null,
    resolveVideoModel: () => ({ id: 'video', protocol: 'monkeyai_video', baseUrl: 'https://gateway.test/v1', apiKey: 'test-key', model: 'video' }),
    readSource: () => { throw new Error('unexpected reference read') },
    saveArtifact: () => { saved++; throw new Error('cancelled video must not be saved') },
    fetch: async input => {
      requests++
      assert.ok(String(input).endsWith('/videos/generations'), 'cancelled task must not start another poll')
      return Response.json({ id: 'accepted-video', status: 'pending' })
    },
  })
  const handle = mediaTools({ media, session: () => 'session' })
  const result = handle('media_generate_video', { prompt: 'video', mode: 'text_to_video' }, { headers: {}, signal: abort.signal, progress: async () => { polling = true } })
  await until(() => polling)
  abort.abort()
  assert.equal((await result).isError, true)
  assert.equal(requests, 1)
  assert.equal(saved, 0)
})

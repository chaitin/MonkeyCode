/**
 * [INPUT]: 依赖真实设计上传和 runtimeFetch、动态宿主凭据及可控 Fetch。
 * [OUTPUT]: 验证二进制、当前凭据、目标隔离、取消、错误确认及 HTTP 状态的结构化错误。
 * [POS]: 界面媒体传输回归，不触碰 MCP 客户端或订阅。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CANVAS_UPLOAD_ID_HEADER, CANVAS_UPLOAD_OFFSET_HEADER, CAPABILITY_SESSION_HEADER } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

function setup(options: { remote?: boolean; endpoint?: () => unknown } = {}) {
  const loader = createSourceLoader({
    '@/services/host': { host: { getRuntimeEndpoint: options.endpoint ?? (async () => ({ httpBase: 'http://127.0.0.1:12345', token: 'current' })) }, windowTarget: () => options.remote ? { transport: 'relay' } : null },
    '@/services/capabilities': { callCapability: () => assert.fail('上传内容不能进入 MCP'), onCapabilityNotification: () => assert.fail('上传不能变更订阅') },
  })
  return loader.load(loader.source('services/design/index.ts')).designUploadChunk as typeof import('../src/services/design').designUploadChunk
}

test('media bytes go directly in the HTTP body using the current runtime token without MCP or Base64', async t => {
  let lookups = 0, requests = 0
  const upload = setup({ endpoint: async () => ({ httpBase: 'http://127.0.0.1:12345', token: ++lookups === 1 ? 'old' : 'fresh' }) })
  const blob = new Blob([new Uint8Array([0, 128, 255, 10])])
  t.mock.method(globalThis, 'btoa', () => assert.fail('不能转 Base64'))
  t.mock.method(globalThis, 'fetch', async (input: unknown, init: RequestInit) => {
    requests++
    assert.equal(String(input), 'http://127.0.0.1:12345/cap/monkeyai-design/mcp')
    assert.equal(init.method, 'POST'); assert.equal(init.body, blob)
    assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error')
    const headers = new Headers(init.headers)
    assert.equal(headers.get('Authorization'), 'Bearer fresh')
    assert.equal(headers.get('Content-Type'), 'application/octet-stream')
    assert.equal(headers.get(CAPABILITY_SESSION_HEADER), 's')
    assert.equal(headers.get(CANVAS_UPLOAD_ID_HEADER), 'upload')
    assert.equal(headers.get(CANVAS_UPLOAD_OFFSET_HEADER), '8')
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array([0, 128, 255, 10]))
    return Response.json({ receivedBytes: 12 })
  })
  await upload('s', 'upload', 8, blob, new AbortController().signal)
  assert.equal(requests, 1)
})

test('upload HTTP errors and incorrect acknowledgements fail explicitly without replay', async t => {
  let status = 413, requests = 0
  t.mock.method(globalThis, 'fetch', async () => { requests++; return status === 200 ? Response.json({ receivedBytes: 0 }) : new Response('private backend detail', { status }) })
  const upload = setup(), blob = new Blob(['data']), signal = new AbortController().signal
  for (const [code, reason] of [[413, 'uploadPartTooLarge'], [400, 'uploadRejected'], [500, 'uploadHttp']] as const) {
    status = code
    await assert.rejects(upload('s', 'upload', 0, blob, signal), { message: 'mediaExport.errors.' + reason, values: { status: code } })
  }
  status = 200
  await assert.rejects(upload('s', 'upload', 0, blob, signal), { message: 'mediaExport.errors.uploadProgress' })
  assert.equal(requests, 4)
})

test('remote, unavailable, pre-cancelled and changed runtime targets send no media', async t => {
  let lookups = 0
  t.mock.method(globalThis, 'fetch', () => assert.fail('不能发送文件'))
  const endpoint = async () => { lookups++; return null }
  const signal = new AbortController().signal, blob = new Blob(['data'])
  await assert.rejects(setup({ remote: true, endpoint })('s', 'u', 0, blob, signal), /remote_host_unsupported/)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(setup({ endpoint })('s', 'u', 0, blob, controller.signal), { name: 'AbortError' })
  assert.equal(lookups, 0)
  await assert.rejects(setup({ endpoint })('s', 'u', 0, blob, signal), /runtime_unavailable/)
  assert.equal(lookups, 1)
  let calls = 0
  const changed = setup({ endpoint: async () => ({ httpBase: 'http://127.0.0.1:' + (++calls === 1 ? 12345 : 12346), token: 'current' }) })
  await assert.rejects(changed('s', 'u', 0, blob, signal), /device_target_changed/)
})

test('cancelling an in-flight binary chunk aborts fetch without a retry', async t => {
  const controller = new AbortController()
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init: RequestInit) => {
    requests++
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
      controller.abort()
    })
  })
  await assert.rejects(setup()('s', 'u', 0, new Blob(['data']), controller.signal), { name: 'AbortError' })
  assert.equal(requests, 1)
})

test('浏览器返回 AbortError 时仍可区分媒体上传超时', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let started!: () => void
  const sending = new Promise<void>(resolve => { started = resolve })
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      started()
    })
  })
  const pending = setup()('s', 'u', 0, new Blob(['bytes']), new AbortController().signal)
  const observed = assert.rejects(pending, { message: 'mediaExport.errors.uploadTimeout' })
  await sending
  t.mock.timers.tick(60_000)
  await observed
})

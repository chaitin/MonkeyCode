/**
 * [INPUT]: 真实回环 HTTP、逐次授权加载器和可取消流。
 * [OUTPUT]: 验证 Range/HEAD 转发、随机能力地址、Host 边界、错误状态、撤销及在途回收。
 * [POS]: 远程媒体到浏览器边界的回归；不连接外部设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { MediaProxy } from '../src/main/media-proxy.ts'

const fixture = t => { const proxy = new MediaProxy(); t.after(() => proxy.close()); return proxy }
test('media capabilities forward safe HEAD and Range requests without exposing credentials', async t => {
  const proxy = fixture(t), methods = []
  const url = await proxy.create(async request => {
    methods.push(request.method)
    assert.equal(request.headers.get('Authorization'), null)
    if (request.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': '10' } })
    assert.equal(request.headers.get('Range'), 'bytes=2-4')
    return new Response('234', { status: 206, headers: { 'Content-Length': '3', 'Content-Range': 'bytes 2-4/10' } })
  })
  assert.match(new URL(url).pathname, /^\/files\/[a-f0-9]{64}\/media$/)
  assert.equal((await fetch(url, { method: 'HEAD' })).headers.get('Content-Length'), '10')
  const response = await fetch(url, { headers: { Range: 'bytes=2-4' } })
  assert.equal(response.status, 206); assert.equal(response.headers.get('Content-Range'), 'bytes 2-4/10'); assert.equal(await response.text(), '234')
  assert.deepEqual(methods, ['HEAD', 'GET'])
})
test('unknown capabilities, nonlocal Host and write methods never reach the file loader', async t => {
  const proxy = fixture(t); let calls = 0
  const url = await proxy.create(async () => { calls++; return new Response('unexpected') })
  assert.equal((await fetch(new URL('/unknown/video', url))).status, 404)
  assert.equal((await fetch(url, { method: 'POST' })).status, 404)
  const status = await new Promise((resolve, reject) => {
    const pending = request(url, { headers: { Host: 'untrusted.example' } }, response => { response.resume(); resolve(response.statusCode) })
    pending.on('error', reject); pending.end()
  })
  assert.equal(status, 404); assert.equal(calls, 0)
})
for (const [code, status] of [['file_unavailable', 404], ['file_access_denied', 403], ['preview_too_large', 413], ['file_read_failed', 502]]) test(`${code} is translated to HTTP ${status}`, async t => {
  const proxy = fixture(t), url = await proxy.create(async () => { throw new Error(code) })
  assert.equal((await fetch(url)).status, status)
})
test('releasing a capability aborts its active stream and revokes future reads', async t => {
  const proxy = fixture(t); let aborted = false
  const url = await proxy.create(async (_request, signal) => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array([1]))
    signal.addEventListener('abort', () => { aborted = true; controller.error(new Error('released')) }, { once: true })
  } })))
  const response = await fetch(url), reader = response.body.getReader()
  assert.deepEqual((await reader.read()).value, new Uint8Array([1]))
  const next = assert.rejects(reader.read())
  proxy.release(url); await next
  assert.equal(aborted, true); assert.equal((await fetch(url)).status, 404)
})

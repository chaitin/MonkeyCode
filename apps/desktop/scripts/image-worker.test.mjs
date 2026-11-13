/**
 * [INPUT]: 依赖纯监督器、可控子进程和真实 sharp 像素操作。
 * [OUTPUT]: 验证探测隔离、运行故障、探测期与运行期队列预算、取消回收与编码回归。
 * [POS]: 不启动桌面窗口的图片 worker 回归；原生二进制兼容另由发行包验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(new URL('../package.json', import.meta.url))
const ts = require('typescript'), sharp = require('sharp')
const root = fileURLToPath(new URL('../src/image-worker/', import.meta.url))
function load(path) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  new Function('require', 'module', 'exports', code)(id => id.startsWith('.') ? load(resolve(dirname(path), id + '.ts')) : require(id), module, module.exports)
  return module.exports
}
const { ImageWorkerController } = load(resolve(root, 'controller.ts'))
const { createImageOperations } = load(resolve(root, 'operations.ts'))
const job = { type: 'prepareBrowserPreview', png: new Uint8Array([1]), width: 64, height: 64 }
const output = { mimeType: 'image/png', data: new Uint8Array([2]) }
const tick = () => new Promise(resolve => setImmediate(resolve))
const unavailable = reason => error => error.failure?.reason === reason

function fixture(t, options = {}) {
  const children = []
  class Child extends EventEmitter {
    messages = []
    killed = false
    postMessage(message) {
      this.messages.push(message)
      this.emit('sent', message)
      if (message.job.type === 'probe' && !options.hangProbe) queueMicrotask(() => this.reply(message, options.preflight ?? { state: 'passed' }))
    }
    reply(message, result = output) { this.emit('message', { ...message, job: undefined, ok: true, result }) }
    kill() { this.killed = true; this.emit('exit', 0) }
  }
  const controller = new ImageWorkerController({ spawn: () => { const child = new Child(); children.push(child); return child }, limits: { probeMs: 200, workMs: 1000, idleMs: 60_000, ...options.limits } })
  t.after(() => controller.close())
  return { controller, children }
}

test('preflight is shared, classified and never loads native code into the supervisor', async t => {
  const f = fixture(t, { preflight: { state: 'failed', reason: 'unsupported_cpu' } })
  const [a, b] = await Promise.all([f.controller.preflight(), f.controller.preflight()])
  assert.deepEqual(a, { state: 'failed', reason: 'unsupported_cpu' }); assert.deepEqual(a, b)
  await assert.rejects(f.controller.request(job), unavailable('unsupported_cpu'))
  assert.equal(f.children.length, 1); assert.equal(f.children[0].killed, true)
  const absent = new ImageWorkerController()
  assert.deepEqual(await absent.preflight(), { state: 'failed', reason: 'unsupported_platform' })
  absent.close()
})

test('hung probe has a bounded failure and does not prevent application work', async t => {
  const f = fixture(t, { hangProbe: true, limits: { probeMs: 15 } })
  assert.deepEqual(await f.controller.preflight(), { state: 'failed', reason: 'probe_failed' })
  assert.equal(f.children[0].killed, true)
})

test('requests waiting for a probe reserve queue slots and cancellation releases them', async t => {
  const f = fixture(t, { hangProbe: true, limits: { queue: 1, probeMs: 1000 } })
  const abort = new AbortController()
  const first = f.controller.request(job, { signal: abort.signal })
  const cancelled = assert.rejects(first, /cancel-probe-wait/)
  await Promise.all(Array.from({ length: 20 }, () => assert.rejects(f.controller.request(job), /image_queue_full/)))
  assert.equal(f.children.length, 1)
  assert.deepEqual(f.children[0].messages.map(message => message.job.type), ['probe'])
  abort.abort(new Error('cancel-probe-wait'))
  await cancelled
  assert.equal(f.children[0].killed, false, '取消等待者不终止共享探测')
  const next = f.controller.request(job)
  const child = f.children[0]
  child.reply(child.messages[0], { state: 'passed' })
  await tick()
  child.reply(child.messages.at(-1))
  assert.deepEqual(await next, output)
  const active = f.controller.request(job), queued = f.controller.request(job)
  await assert.rejects(f.controller.request(job), /image_queue_full/)
  child.reply(child.messages.at(-1)); await active
  child.reply(child.messages.at(-1)); await queued
})

test('probe wait bytes are bounded and a caller timeout releases its reservation', async t => {
  const f = fixture(t, { hangProbe: true, limits: { queue: 4, queueBytes: 3, probeMs: 1000 } })
  const input = { ...job, png: new Uint8Array(2) }
  const first = f.controller.request(input, { timeoutMs: 20 })
  const expired = assert.rejects(first, /image_operation_timeout/)
  await assert.rejects(f.controller.request(input), /image_queue_full/)
  await expired
  assert.equal(f.children[0].killed, false)
  const replacement = { ...job, png: new Uint8Array(3) }
  const next = f.controller.request(replacement)
  const child = f.children[0]
  child.reply(child.messages[0], { state: 'passed' })
  await tick()
  child.reply(child.messages.at(-1)); await next
  const again = f.controller.request(replacement)
  await tick()
  child.reply(child.messages.at(-1)); await again
})

test('failed probes release reservations and retain the classified failure', async t => {
  const f = fixture(t, { hangProbe: true, limits: { queue: 1 } })
  const first = f.controller.request(job)
  const failed = assert.rejects(first, unavailable('unsupported_cpu'))
  f.children[0].reply(f.children[0].messages[0], { state: 'failed', reason: 'unsupported_cpu' })
  await failed
  await assert.rejects(f.controller.request(job), unavailable('unsupported_cpu'))
  assert.equal(f.children.length, 1)
})

test('unexpected runtime exit fails work without replay and cannot change preflight', async t => {
  const f = fixture(t)
  await f.controller.ensure()
  const first = f.controller.request(job), second = f.controller.request(job)
  const failures = Promise.all([assert.rejects(first, unavailable('runtime_failed')), assert.rejects(second, unavailable('runtime_failed'))])
  await tick(); f.children[0].emit('exit', 1); await failures
  assert.equal(f.children[0].killed, false, '已退出的 PID 不再安排 TERM 或延迟 KILL')
  assert.equal(f.children.length, 1)
  assert.deepEqual(await f.controller.preflight(), { state: 'passed' })
  assert.equal(f.controller.snapshot().reason, 'runtime_failed')
})

test('active cancellation restarts only queued work and ignores the old worker response', async t => {
  const f = fixture(t), abort = new AbortController()
  await f.controller.ensure()
  const first = f.controller.request(job, { signal: abort.signal }), second = f.controller.request(job)
  const cancelled = assert.rejects(first, /cancel-test/)
  await tick(); const old = f.children[0], stale = old.messages.at(-1)
  abort.abort(new Error('cancel-test')); await cancelled; await tick()
  assert.equal(old.killed, true); assert.equal(f.children.length, 2)
  old.reply(stale)
  const child = f.children[1]
  assert.deepEqual(child.messages.map(message => message.job.type), ['probe', 'prepareBrowserPreview'])
  child.reply(child.messages.at(-1)); assert.deepEqual(await second, output)
  assert.equal(f.controller.snapshot().state, 'available')
})

test('worker replacement shares capacity between preserved jobs and probe waiters', async t => {
  const options = { hangProbe: false, limits: { queue: 2, probeMs: 1000 } }
  const f = fixture(t, options), abort = new AbortController()
  await f.controller.ensure()
  const active = f.controller.request(job, { signal: abort.signal })
  const cancelled = assert.rejects(active, /restart-worker/)
  const preserved = f.controller.request(job)
  options.hangProbe = true
  abort.abort(new Error('restart-worker'))
  await cancelled
  const waiting = f.controller.request(job)
  await assert.rejects(f.controller.request(job), /image_queue_full/)
  assert.equal(f.children.length, 2)
  const child = f.children[1]
  child.reply(child.messages[0], { state: 'passed' })
  await tick()
  child.reply(child.messages.at(-1)); await preserved
  child.reply(child.messages.at(-1)); await waiting
  assert.equal(child.messages.filter(message => message.job.type !== 'probe').length, 2)
  assert.equal(f.controller.snapshot().state, 'available')
})

test('queue timeout and overflow do not kill the active job or degrade capability', async t => {
  const f = fixture(t, { limits: { queue: 1 } })
  await f.controller.ensure()
  const first = f.controller.request(job)
  await tick()
  const queued = f.controller.request(job, { timeoutMs: 15 })
  const expired = assert.rejects(queued, /image_queue_timeout/)
  await tick()
  await assert.rejects(f.controller.request(job), /image_queue_full/)
  await expired
  assert.equal(f.children[0].killed, false); assert.equal(f.controller.snapshot().state, 'available')
  f.children[0].reply(f.children[0].messages.at(-1)); await first
})

test('work timeout fails current and queued work; the next explicit request may recreate a worker', async t => {
  const f = fixture(t, { limits: { workMs: 20 } })
  await f.controller.ensure()
  const first = f.controller.request(job)
  const failed = assert.rejects(first, unavailable('runtime_failed'))
  await failed
  assert.equal(f.controller.snapshot().reason, 'runtime_failed')
  const next = f.controller.request(job)
  await tick(); f.children[1].reply(f.children[1].messages.at(-1)); await next
  assert.deepEqual(await f.controller.preflight(), { state: 'passed' })
})

test('oversized images are rejected without spawning; an already cancelled caller also never spawns', async t => {
  const f = fixture(t)
  await assert.rejects(f.controller.request({ ...job, width: 16384, height: 16384 }), /image_resource_limit/)
  const abort = new AbortController(); abort.abort(new Error('already-cancelled'))
  await assert.rejects(f.controller.request(job, { signal: abort.signal }), /already-cancelled/)
  assert.equal(f.children.length, 0)
})

test('PPT image normalization retains the original exact pixel algorithms', async () => {
  const source = await sharp({ create: { width: 123, height: 64, channels: 4, background: '#12345680' } }).png().toBuffer()
  const rendered = await sharp(source).rotate(90).png().toBuffer()
  const execute = createImageOperations(async () => sharp)
  assert.deepEqual(await execute({ type: 'probe' }), { state: 'passed' })
  const result = await execute({ type: 'preparePptxImages', source, rendered })
  const oldBitmap = input => sharp(input).resize(960, 540, { fit: 'fill' }).flatten({ background: '#ffffff' }).removeAlpha().blur(1).raw().toBuffer()
  assert.deepEqual(result.sourceBitmap, await oldBitmap(source))
  assert.deepEqual(result.renderedBitmap, await oldBitmap(rendered))
  assert.deepEqual(result.sourcePng, await sharp(source).resize(960, 540).png().toBuffer())
})

test('browser encoding preserves transparency and the OHOS JPEG restriction', async () => {
  const pixels = Buffer.alloc(64 * 64 * 4, 255)
  for (let i = 0; i < pixels.length / 2; i += 4) pixels[i] = 0
  const png = await sharp(pixels, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer()
  const input = { ...job, png }
  const result = await createImageOperations(async () => sharp)(input)
  assert.equal(result.mimeType, 'image/jpeg'); assert.deepEqual(result.data, await sharp(png).jpeg({ quality: 95 }).toBuffer())
  assert.deepEqual(await createImageOperations(async () => sharp, false)(input), { mimeType: 'image/png', data: png })
  pixels[3] = 0
  const transparent = await sharp(pixels, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer()
  assert.equal((await createImageOperations(async () => sharp)({ ...input, png: transparent })).mimeType, 'image/png')
  await assert.rejects(createImageOperations(async () => sharp)({ ...input, width: 65 }), /html_preview_unavailable/)
})

test('only the known CPU loader error is classified as unsupported hardware', async () => {
  const load = text => async () => { throw new Error(text) }
  assert.deepEqual(await createImageOperations(load('Unsupported CPU: Prebuilt binaries for linux-x64 require v2 microarchitecture'))({ type: 'probe' }), { state: 'failed', reason: 'load_failed' })
  assert.deepEqual(await createImageOperations(load('Unsupported CPU: Prebuilt binaries for Linux x64 require v2 microarchitecture'))({ type: 'probe' }), { state: 'failed', reason: 'unsupported_cpu' })
  assert.deepEqual(await createImageOperations(load('missing shared object'))({ type: 'probe' }), { state: 'failed', reason: 'load_failed' })
})

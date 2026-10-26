/**
 * [INPUT]: 真实媒体流、取消信号与隔离临时目录。
 * [OUTPUT]: 验证原始字节完整保存、长度错误不覆盖原件和取消后的临时文件清理。
 * [POS]: 宿主视频流式落盘回归，不通过 renderer 缓存整文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveMediaStream } from '../src/main/media-save.ts'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'monkeyai-media-save-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, destination: join(directory, 'video.mp4') }
}

test('native streaming save preserves every original byte across chunks', async t => {
  const { destination, directory } = await fixture(t)
  const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 255])
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(bytes.slice(0, 4))
    controller.enqueue(bytes.slice(4))
    controller.close()
  } })
  await saveMediaStream(new Response(body, { headers: { 'Content-Length': String(bytes.length) } }), destination, new AbortController().signal)
  assert.deepEqual(new Uint8Array(await readFile(destination)), bytes)
  assert.deepEqual(await readdir(directory), ['video.mp4'])
})

test('a truncated stream preserves the existing destination and removes its partial file', async t => {
  const { destination, directory } = await fixture(t)
  await writeFile(destination, 'original')
  await assert.rejects(saveMediaStream(new Response(new Uint8Array([1, 2]), { headers: { 'Content-Length': '3' } }), destination, new AbortController().signal), /file_download_failed/)
  assert.equal(await readFile(destination, 'utf8'), 'original')
  assert.deepEqual(await readdir(directory), ['video.mp4'])
})

test('a stalled stream without a length must fail rather than save a false-success empty file', async t => {
  const { destination, directory } = await fixture(t)
  await writeFile(destination, 'original')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let cancelled = false, entered
  const waiting = new Promise(resolve => { entered = resolve })
  const schedule = setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => { const timer = schedule(callback, delay, ...args); if (delay === 60_000) entered(); return timer })
  const saving = saveMediaStream(new Response(new ReadableStream({ cancel() { cancelled = true } })), destination, new AbortController().signal)
  const rejected = assert.rejects(saving, /file_read_timeout/)
  await waiting
  t.mock.timers.tick(60_001)
  await rejected
  assert.equal(cancelled, true)
  assert.equal(await readFile(destination, 'utf8'), 'original')
  assert.deepEqual(await readdir(directory), ['video.mp4'])
})

for (const [status, code] of [[403, 'file_access_denied'], [404, 'file_unavailable'], [413, 'preview_too_large']]) test(`HTTP ${status} cancels the rejected response before opening a temporary file`, async t => {
  const { destination, directory } = await fixture(t)
  let cancelled = false
  const response = new Response(new ReadableStream({ cancel() { cancelled = true } }), { status })
  await assert.rejects(saveMediaStream(response, destination, new AbortController().signal), new RegExp(code))
  assert.equal(cancelled, true); assert.deepEqual(await readdir(directory), [])
})

test('cancelling a stalled stream releases its reader without replacing the original file', async t => {
  const { destination, directory } = await fixture(t)
  await writeFile(destination, 'original')
  let cancelled = false
  const body = new ReadableStream({ cancel() { cancelled = true } })
  const abort = new AbortController()
  const saving = saveMediaStream(new Response(body), destination, abort.signal)
  const rejected = assert.rejects(saving, { name: 'AbortError' })
  await new Promise(resolve => setImmediate(resolve))
  abort.abort()
  await rejected
  assert.equal(cancelled, true)
  assert.equal(await readFile(destination, 'utf8'), 'original')
  assert.deepEqual(await readdir(directory), ['video.mp4'])
})

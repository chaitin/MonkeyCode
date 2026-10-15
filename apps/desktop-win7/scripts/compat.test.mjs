/**
 * [INPUT]: 依赖组合信号与流转换，以及可取消的 Node/Web 流夹具。
 * [OUTPUT]: 验证取消、错误、背压与锁释放，不依赖本机 Node 的转换实现。
 * [POS]: Node 16 兼容层的独立回归；真实旧宿主由 compat-smoke 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { ReadableStream } from 'node:stream/web'
import { once } from 'node:events'
import { readableToWeb, readableFromWeb } from '../src/compat/streams.ts'
import { anySignal } from '../src/compat/abort.ts'

test('组合信号采用第一个取消原因并拒绝非法输入', () => {
  const a = new AbortController(), b = new AbortController()
  const signal = anySignal([a.signal, a.signal, b.signal])
  b.abort('second'); a.abort('first')
  assert.equal(signal.reason, 'second')
  assert.equal(anySignal([a.signal, b.signal]).reason, 'first')
  assert.throws(() => anySignal([{}]), TypeError)
})

test('Node/Web 流双向转换保留字节且释放 reader', async () => {
  const stream = readableToWeb(Readable.from([Buffer.from('中文'), Buffer.from(' stream')]))
  const chunks = []
  for await (const chunk of readableFromWeb(stream)) chunks.push(chunk)
  assert.equal(Buffer.concat(chunks).toString(), '中文 stream')
  assert.equal(stream.locked, false)
})

test('取消 Web 流会销毁 Node 源，提前关闭向读取方报错', async () => {
  const source = new Readable({ read() {} })
  const web = readableToWeb(source)
  await web.cancel(new Error('cancel'))
  assert.equal(source.destroyed, true)
  const broken = new Readable({ read() {} })
  const read = readableToWeb(broken).getReader().read()
  broken.destroy()
  await assert.rejects(read, /closed before completion/)
})

test('销毁 Node 流能取消尚未返回数据的 Web reader', async () => {
  let cancelled = false
  const web = new ReadableStream({ cancel() { cancelled = true } })
  const node = readableFromWeb(web)
  node.resume()
  await new Promise(resolve => setImmediate(resolve))
  const closed = once(node, 'close')
  node.destroy()
  await closed
  assert.equal(cancelled, true)
  assert.equal(web.locked, false)
})

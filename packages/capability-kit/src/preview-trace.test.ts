import assert from 'node:assert/strict'
import test from 'node:test'
import { createPreviewTrace } from './preview-trace.ts'

function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('preview trace pairs stages, reports pending work and removes timers without exposing errors', async t => {
  const timers = new Map<object, () => void>()
  t.mock.method(globalThis, 'setInterval', (run: () => void) => {
    const timer = { unref() {} }
    timers.set(timer, run)
    return timer
  })
  t.mock.method(globalThis, 'clearInterval', (timer: object) => timers.delete(timer))
  const lines: string[] = []
  const trace = createPreviewTrace('request', 'test', line => lines.push(line))
  assert.equal(await trace.step('success', () => 42), 42)
  assert.equal(timers.size, 0)
  const gate = deferred()
  const pending = trace.step('capture', () => gate.promise)
  for (const callback of timers.values()) callback()
  const error = Object.assign(new Error('<html>private</html> Bearer secret'), { code: 'ECONNRESET' })
  gate.reject(error)
  await assert.rejects(pending, value => value === error)
  assert.equal(timers.size, 0)
  const events = lines.map(line => JSON.parse(line.slice('[preview-trace] '.length)))
  assert.deepEqual(events.map(event => [event.stage, event.status]), [
    ['success', 'start'], ['success', 'done'], ['capture', 'start'], ['capture', 'pending'], ['capture', 'error'],
  ])
  assert.equal(events.at(-1).error_code, 'ECONNRESET')
  assert.ok(events.every(event => event.request_id === 'request' && event.pid === process.pid && event.elapsed_ms >= 0))
  assert.ok(!lines.join('').includes('private'))
  assert.ok(!lines.join('').includes('secret'))
  const late = deferred()
  const work = trace.step('late', () => late.promise)
  assert.equal(timers.size, 1)
  trace.close()
  assert.equal(timers.size, 0)
  late.resolve()
  await work
  await trace.step('late-cleanup', () => {})
  assert.equal(timers.size, 0)
})

test('a failed diagnostic sink does not change the screenshot result', async () => {
  const trace = createPreviewTrace('request', 'test', () => { throw new Error('disk unavailable') })
  assert.equal(await trace.step('capture', () => 'image'), 'image')
  trace.close()
})

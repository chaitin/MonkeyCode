import assert from 'node:assert/strict'
import test from 'node:test'
import { createPreviewTask, previewError } from './preview-task.ts'

test('one deadline bounds hung work and prevents late work from starting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const task = createPreviewTask(50)
  let finish!: (value: string) => void
  const work = task.run(() => new Promise<string>(resolve => { finish = resolve }))
  const failed = assert.rejects(work, /canvas_preview_timeout/)
  t.mock.timers.tick(50)
  await failed
  let ran = false
  await assert.rejects(task.run(() => { ran = true }), /canvas_preview_timeout/)
  assert.equal(ran, false)
  finish('late image')
  task.close()
})

test('parent cancellation is immediate and already-cancelled work never starts', async () => {
  const parent = new AbortController()
  const task = createPreviewTask(50_000, parent.signal)
  const reason = previewError('cancelled-by-caller')
  const failed = assert.rejects(task.run(() => new Promise(() => {})), value => value === reason)
  parent.abort(reason)
  await failed
  task.close()
  const cancelled = createPreviewTask(50_000, parent.signal)
  let ran = false
  await assert.rejects(cancelled.run(() => { ran = true }), value => value === reason)
  assert.equal(ran, false)
  cancelled.close()
})

test('closing a finished task clears its deadline and parent listener', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const parent = new AbortController()
  const task = createPreviewTask(50, parent.signal)
  assert.equal(await task.run(() => 42), 42)
  task.close()
  t.mock.timers.tick(100)
  parent.abort()
  assert.equal(task.signal.aborted, false)
})

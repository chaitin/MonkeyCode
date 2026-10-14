import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasActivity } from './activity.ts'

test('node activity isolates sessions, counts nested tasks, and releases failed tasks', async () => {
  const activity = new CanvasActivity()
  const events: ReturnType<CanvasActivity['snapshot']>[] = []
  activity.notify = value => events.push(value)
  let finish!: () => void
  const outer = activity.run('s', ['a'], 'generating', () => new Promise<void>(resolve => { finish = resolve }))
  assert.deepEqual(activity.tasks('s'), [{ nodeId: 'a', kind: 'generating' }])
  activity.assertIdle('other', ['a'])
  activity.assertIdle('s', ['b'])
  await assert.rejects(activity.run('s', ['a'], 'processing', async () => {}), /canvas_node_busy/)
  await activity.run('s', ['a'], 'processing', async () => {}, false)
  assert.deepEqual(activity.tasks('s'), [{ nodeId: 'a', kind: 'generating' }], '子任务完成不能释放外层任务')
  await assert.rejects(activity.run('s', ['b'], 'processing', async () => { throw new Error('failed') }), /failed/)
  activity.assertIdle('s', ['b'])
  finish()
  await outer
  assert.deepEqual(activity.tasks('s'), [])
  assert.ok(events.every((value, index) => index === 0 || value.revision > events[index - 1]!.revision))
})

test('an old task cannot release a new task after session activity is forgotten', async () => {
  const activity = new CanvasActivity()
  let finishOld!: () => void, finishNew!: () => void
  const old = activity.run('s', ['a'], 'processing', () => new Promise<void>(resolve => { finishOld = resolve }))
  activity.forget('s')
  const next = activity.run('s', ['a'], 'processing', () => new Promise<void>(resolve => { finishNew = resolve }))
  finishOld()
  await old
  assert.deepEqual(activity.tasks('s'), [{ nodeId: 'a', kind: 'processing' }])
  finishNew()
  await next
  assert.deepEqual(activity.tasks('s'), [])
})

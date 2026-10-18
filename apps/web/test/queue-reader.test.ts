/**
 * [INPUT]: 依赖真实队列读取协调器和可控查询结果。
 * [OUTPUT]: 验证通知合并、修订追赶、断线隔离与错误后重试。
 * [POS]: 远程队列刷新回归；读取过程中不提交任何变更。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionQueueResponse } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const snapshot = (eventSeq: number, sessionId = 's'): SessionQueueResponse => ({ sessionId, eventSeq, queue: { paused: true, messages: [{ id: 'm', text: String(eventSeq), attachments: [] }] } })
function fixture() {
  const loader = createSourceLoader({})
  const { createQueueReader } = loader.load(loader.source('features/sessions/queue-reader.ts')) as typeof import('../src/features/sessions/queue-reader')
  const reads: { id: string; resolve(value: SessionQueueResponse): void; reject(error: Error): void }[] = []
  const applied: SessionQueueResponse[] = [], errors: unknown[] = []
  const reader = createQueueReader({ load: id => new Promise((resolve, reject) => { reads.push({ id, resolve, reject }) }), apply: value => applied.push(value), failed: (_id, error) => errors.push(error) })
  return { reader, reads, applied, errors }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('burst notifications share one request, then catch up once to the newest revision', async () => {
  const f = fixture()
  const pending = f.reader.read('s', 1)
  for (let seq = 2; seq <= 100; seq++) assert.equal(f.reader.read('s', seq), pending)
  assert.equal(f.reads.length, 1)
  f.reads[0].resolve(snapshot(50))
  await tick()
  assert.equal(f.reads.length, 2)
  assert.deepEqual(f.applied, [], 'do not apply a snapshot already known to be stale')
  f.reads[1].resolve(snapshot(101))
  await pending
  assert.deepEqual(f.applied, [snapshot(101)])
})

test('old results and errors cannot replace a reconnected or removed view', async () => {
  const f = fixture()
  const old = f.reader.read('s', 10)
  f.reader.clear()
  const current = f.reader.read('s', 1)
  f.reads[0].resolve(snapshot(20))
  await old
  assert.deepEqual(f.applied, [])
  f.reads[1].resolve(snapshot(2))
  await current
  const removed = f.reader.read('s', 3)
  f.reader.forget('s')
  f.reads[2].reject(new Error('old connection'))
  await removed
  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.applied, [snapshot(2)])
})

test('a response older than its request or for another session fails without an endless retry', async () => {
  const f = fixture()
  const first = f.reader.read('s', 10)
  const rejected = assert.rejects(first, /session_read_failed/)
  f.reads[0].resolve(snapshot(9))
  await rejected
  assert.equal(f.reads.length, 1)
  const again = f.reader.read('s', 10)
  const wrong = assert.rejects(again, /session_read_failed/)
  f.reads[1].resolve(snapshot(10, 'other'))
  await wrong
  const retry = f.reader.read('s', 10)
  f.reads[2].resolve(snapshot(10))
  await retry
  assert.equal(f.errors.length, 2)
  assert.deepEqual(f.applied, [snapshot(10)])
})

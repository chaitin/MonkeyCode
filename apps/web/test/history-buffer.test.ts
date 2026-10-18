/**
 * [INPUT]: 依赖真实缓冲容器、事件修订和可控资源预算。
 * [OUTPUT]: 验证单会话及窗口总量、丢弃边界、重复序号和生命周期回收。
 * [POS]: 历史回放的内存与完整性回归；不会用截断正文代替预算控制。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'
import type { BufferedEvent } from '../src/features/sessions/transcript'

const loader = createSourceLoader({})
const { HistoryBuffers } = loader.load(loader.source('features/sessions/history-buffer.ts')) as typeof import('../src/features/sessions/history-buffer')
const event = (seq: number, text = 'text'): BufferedEvent => ({ type: 'update', seq, value: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, _meta: { eventSeq: seq, updateIndex: 0 } } })

test('per-view eviction preserves the entire remaining events and requires a covering snapshot', () => {
  const buffers = new HistoryBuffers({ viewEvents: 2 })
  const pending = buffers.begin('s')
  pending.push(event(5, 'one'))
  pending.push(event(5, 'two'))
  pending.push(event(6, 'three'))
  assert.deepEqual(pending.events(), [event(5, 'two'), event(6, 'three')])
  assert.equal(pending.coveredBy(4), false)
  assert.equal(pending.coveredBy(5), true, 'a snapshot covers every update sharing the same event revision')
})

test('window limits evict the oldest retained event across sessions and record loss on its owner', () => {
  const buffers = new HistoryBuffers({ totalEvents: 2 })
  const a = buffers.begin('a'), b = buffers.begin('b')
  a.push(event(4)); b.push(event(9)); a.push(event(5))
  assert.equal(buffers.usage().events, 2)
  assert.deepEqual(a.events(), [event(5)])
  assert.deepEqual(b.events(), [event(9)])
  assert.equal(a.coveredBy(3), false)
  assert.equal(b.coveredBy(0), true, 'other sessions do not inherit the discarded revision')
})

test('UTF-8 bytes and oversized single events obey both byte budgets without truncating content', () => {
  const sample = event(1, '中文👋'.repeat(40))
  const size = new TextEncoder().encode(JSON.stringify(sample)).byteLength
  const buffers = new HistoryBuffers({ viewBytes: size + 1, totalBytes: size + 1 })
  const a = buffers.begin('a'), b = buffers.begin('b')
  a.push(sample); b.push(sample)
  assert.deepEqual(a.events(), [])
  assert.deepEqual(b.events(), [sample])
  assert.equal(buffers.usage().bytes, size)
  b.push(event(2, 'x'.repeat(size * 2)))
  assert.deepEqual(b.events(), [sample])
  assert.equal(b.coveredBy(1), false)
  assert.equal(b.coveredBy(2), true)
})

test('unversioned loss cannot be declared covered, and clear releases pending references', () => {
  const buffers = new HistoryBuffers({ viewEvents: 1 })
  const old = buffers.begin('s')
  const missing = event(0)
  if (missing.type === 'update') delete missing.value._meta
  old.push(missing); old.push(event(2))
  assert.equal(old.coveredBy(100), false)
  buffers.clear()
  assert.deepEqual(old.events(), [])
  assert.deepEqual(buffers.usage(), { bytes: 0, events: 0 })
  const current = buffers.begin('s')
  old.push(event(3))
  assert.deepEqual(current.events(), [])
  current.push(event(1))
  assert.equal(current.coveredBy(0), true)
  buffers.delete('s')
  assert.deepEqual(buffers.usage(), { bytes: 0, events: 0 })
})

test('an explicitly supplied zero revision is valid and can be covered by the initial snapshot', () => {
  const buffers = new HistoryBuffers({ viewEvents: 1 })
  const pending = buffers.begin('s')
  pending.push(event(0)); pending.push(event(1))
  assert.equal(pending.coveredBy(0), true)
  assert.deepEqual(pending.events(), [event(1)])
})

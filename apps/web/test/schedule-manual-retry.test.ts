import { test } from 'node:test'
import assert from 'node:assert/strict'
import { manualRunKey, submitManualRun, ManualRunStorageError } from '../src/features/schedules/manual-run.ts'

test('回执丢失后重新创建页面仍确认原轮次；确认后允许主动另跑一轮', async () => {
  const entries = new Map<string, string>(), accepted = new Set<string>()
  const storage = () => ({ getItem: (k: string) => entries.get(k) ?? null, setItem: (k: string, v: string) => { entries.set(k, v) }, removeItem: (k: string) => { entries.delete(k) } })
  const key = manualRunKey({ accountId: 'a', serverUrl: 'one' }, 'plan')
  const submit = async (id: string) => { assert.equal(entries.get(key), id); accepted.add(id) }
  await assert.rejects(submitManualRun(storage(), key, async id => { await submit(id); throw Error('回执丢失') }))
  assert.notEqual(key, manualRunKey({ accountId: 'b', serverUrl: 'one' }, 'plan'))
  assert.notEqual(key, manualRunKey({ accountId: 'a', serverUrl: 'two' }, 'plan'))
  assert.equal((await submitManualRun(storage(), key, submit)).retry, true)
  assert.equal(accepted.size, 1)
  assert.equal((await submitManualRun(storage(), key, submit)).retry, false)
  assert.equal(accepted.size, 2)
  let sent = false
  await assert.rejects(submitManualRun({ ...storage(), setItem: () => { throw Error('存储不可用') } }, key, async () => { sent = true }), ManualRunStorageError)
  assert.equal(sent, false)
  const conflict = { data: { reason: 'schedule_conflict' } }
  await assert.rejects(submitManualRun(storage(), key, async () => { throw conflict }), e => e === conflict)
  assert.equal(entries.has(key), false)
})

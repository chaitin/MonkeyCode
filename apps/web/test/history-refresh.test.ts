/**
 * [INPUT]: 依赖真实历史刷新协调器和可控分页读取。
 * [OUTPUT]: 验证通知合并、事件追赶、阅读位置保护与断线隔离。
 * [POS]: 超大正文刷新回归；失败不自动无限重试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
function fixture() {
  const loader = createSourceLoader({})
  const { createHistoryRefresh } = loader.load(loader.source('features/sessions/history-refresh.ts')) as typeof import('../src/features/sessions/history-refresh')
  const reads: ((revision: number | null) => void)[] = []
  let latest = true, visible = true, marks = 0, navigation: Promise<void> | undefined
  const refresh = createHistoryRefresh({ visible: () => visible, latest: () => latest, revision: () => undefined, mark: () => { marks++ }, wait: () => navigation, load: () => new Promise(resolve => { reads.push(resolve) }) })
  return { refresh, reads, marks: () => marks, latest: (value: boolean) => { latest = value }, visible: (value: boolean) => { visible = value }, navigate: (value: Promise<void>) => { navigation = value } }
}
test('notifications collapse into one read and a newer in-flight revision requires only one follow-up', async () => {
  const f = fixture()
  f.refresh.changed({ sessionId: 's', eventSeq: 1 })
  await tick()
  for (let seq = 2; seq <= 100; seq++) f.refresh.changed({ sessionId: 's', eventSeq: seq })
  assert.equal(f.reads.length, 1)
  f.reads[0](50)
  await tick()
  assert.equal(f.reads.length, 2)
  f.reads[1](100)
  await tick()
  assert.equal(f.reads.length, 2)
})
test('navigation to older history completes without a refresh returning it to the live tail', async () => {
  const f = fixture()
  let complete!: () => void
  f.navigate(new Promise(resolve => { complete = resolve }))
  f.refresh.changed({ sessionId: 's', eventSeq: 1 })
  await tick()
  f.latest(false)
  complete()
  await tick()
  assert.equal(f.reads.length, 0)
  assert.equal(f.marks(), 1)
})
test('disconnect and failed reads stop follow-ups while a later notification can retry', async () => {
  const f = fixture()
  f.refresh.changed({ sessionId: 's', eventSeq: 1 })
  await tick()
  f.refresh.changed({ sessionId: 's', eventSeq: 3 })
  f.refresh.clear()
  f.reads[0](1)
  await tick()
  assert.equal(f.reads.length, 1)
  f.refresh.changed({ sessionId: 's', eventSeq: 4 })
  await tick()
  f.reads[1](null)
  await tick()
  assert.equal(f.reads.length, 2)
  f.visible(false)
  f.refresh.changed({ sessionId: 's', eventSeq: 5 })
  await tick()
  assert.equal(f.reads.length, 2)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods } from '@agentclientprotocol/sdk'
import { createSourceLoader } from './helpers/load-source.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
function fixture() {
  const reads: { id: string; mode: string; resolve: (v: unknown) => void; reject: (e: Error) => void }[] = []
  const agent = { request: (_: string, p: { sessionId: string; _meta: { reading: string } }) => new Promise((resolve, reject) => reads.push({ id: p.sessionId, mode: p._meta.reading, resolve, reject })) }
  const loader = createSourceLoader({ '@/services/host': { host: {} }, '@/services/acp': { methods, connect: async () => agent, disconnect() {}, setHandlers() {} } })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  return { state: useSessions.getState, reads }
}
const page = (id: string) => ({ session: { id, cwd: '/w', mode: 'auto', status: 'idle' }, messages: [{ id: 'm', role: 'user', at: 1, parts: [{ type: 'text', text: id }] }], eventSeq: 5, olderCursor: null, newerCursor: null, toolCalls: {} })

test('旧会话等待恢复时可打开另一条；换账号后迟到的完整页不能覆盖同名会话', async () => {
  const { state, reads } = fixture()
  const a = state().open('a'); await tick()
  reads[0].resolve({ session: { id: 'a' }, readingPreview: [{ id: 'm', role: 'user', text: '旧账号' }] }); await tick()
  const b = state().open('b'); await tick(); assert.equal(reads[2].id, 'b'); reads[2].resolve(page('b')); await b
  assert.equal(state().views.b.readingPreview, undefined); assert.equal(state().views.a.historySeq, undefined)
  state().reset(); const fresh = state().open('a'); await tick(); reads[3].resolve(page('a')); await fresh
  const current = state().views.a; reads[1].resolve(page('旧账号')); await a
  assert.equal(state().views.a, current); state().reset()
})

test('不可验证的旧历史只进入恢复状态；失败可重试且不推进事件序号', async () => {
  const { state, reads } = fixture()
  const load = state().open('a'); await tick(); reads[0].resolve({ session: { id: 'a' }, readingPreview: [] }); await tick()
  assert.deepEqual(state().views.a.readingPreview, []); assert.equal(reads[1].mode, 'tail')
  reads[1].reject(new Error('无法恢复')); await load; assert.ok(state().views.a.historyError); assert.equal(state().views.a.historySeq, undefined)
  const retry = state().showLatest('a'); await tick(); reads[2].resolve(page('a')); await retry
  assert.equal(state().views.a.historySeq, 5); assert.equal(state().views.a.historyError, undefined); assert.equal(state().views.a.readingPreview, undefined); state().reset()
})

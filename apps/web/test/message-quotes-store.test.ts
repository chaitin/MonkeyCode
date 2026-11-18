/**
 * [INPUT]: 依赖真实会话编排、可控执行端能力和历史请求。
 * [OUTPUT]: 验证旧端门禁、提交快照、稳定编号定位和来源消失时的保留。
 * [POS]: 独立消息引用数据链路回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods } from '@agentclientprotocol/sdk'
import type { MessageQuote, SessionHistoryPage } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const quote: MessageQuote = { sessionId: 's', messageId: 'source', role: 'assistant', at: 1000, text: '原文' }
const tick = () => new Promise(resolve => setImmediate(resolve))
function fixture() {
  let supported = true, missing = false
  const requests: { method: string; params: any }[] = []
  const page = (id: string): SessionHistoryPage => ({
    session: { id: 's', cwd: '/w', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' },
    messages: [{ id, at: 1000, role: 'assistant', parts: [{ type: 'text', text: id }] }],
    toolCalls: {}, olderCursor: 'older', newerCursor: id === 'source' ? 'newer' : null, eventSeq: 10,
  })
  const agent = { request: async (method: string, params: any) => {
    requests.push({ method, params })
    if (method === '_monkeyai/session/messages') {
      if (missing && params.messageId) throw new Error('Source message not found')
      return page(params.messageId ?? 'latest')
    }
    return { sessionId: 's', eventSeq: 10, queue: { paused: true, messages: [] } }
  } }
  const loader = createSourceLoader({
    i18next: { t: (key: string) => key },
    '@/services/acp': { methods, connect: async () => agent, disconnect() {}, setHandlers() {}, supportsMessageQuotes: () => supported },
    '@/services/host': { host: {}, windowTarget: () => null },
  })
  const { useSessions: store } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  return { store, requests, supported: (next: boolean) => { supported = next }, missing: () => { missing = true } }
}

test('旧执行端在上传和写请求之前拒绝引用，升级后原样提交', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  f.supported(false)
  const before = f.requests.length
  await assert.rejects(f.store.getState().queue({ sessionId: 's', action: 'add', id: 'q', text: '要求', quote }))
  assert.equal(f.requests.length, before)
  f.supported(true)
  await f.store.getState().send('s', '要求', [], undefined, undefined, quote)
  const sent = f.requests.find(row => row.method === '_monkeyai/session/queue' && row.params.action === 'add')
  assert.deepEqual(sent?.params.quote, quote)
  assert.equal(sent?.params.text, '要求')
  assert.equal(f.store.getState().views.s.submission, undefined)
})

test('跨页引用按消息编号取页，返回保持阅读偏移，来源丢失保留现有内容', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  f.store.getState().revealMessage('s', 'source', null, { byId: true, search: { query: '原文', occurrence: 0, start: 0, end: 2 } })
  await tick()
  const request = f.requests.find(row => row.params.messageId === 'source')
  assert.ok(request)
  assert.equal(request.params.cursor, undefined)
  assert.equal(f.store.getState().views.s.messages[0].id, 'source')
  f.store.getState().revealMessage('s', 'latest', null, { byId: true, offset: -37 })
  await tick()
  assert.equal(f.store.getState().views.s.scrollTarget?.offset, -37)
  const before = f.store.getState().views.s.messages
  f.missing()
  f.store.getState().revealMessage('s', 'gone', null, { byId: true })
  await tick()
  assert.deepEqual(f.store.getState().views.s.messages, before)
  assert.ok(f.store.getState().views.s.quoteSourceError)
  assert.equal(f.store.getState().views.s.historyError, undefined)
  await f.store.getState().send('s', '原文消失后仍解释快照', [], undefined, undefined, quote)
})

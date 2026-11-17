/**
 * [INPUT]: 真实多段引用协议、草稿、输入框、会话发送及持久恢复边界。
 * [OUTPUT]: 验证连续追加、去重、独立移除、总预算、旧端门禁和完整快照恢复。
 * [POS]: 多段引用独立回归；不以拼接文本替代各段来源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { methods } from '@agentclientprotocol/sdk'
import { isMessageQuotes, messageQuotes, messageQuoteFields, withMessageQuotes, type MessageQuote, type ComposerDraft, type SessionHistoryPage } from '@monkeyai/protocol'
import type { QuoteRecoveryEntry } from '../src/features/sessions/quote-recovery'
import type { ClientOperation } from '../src/services/acp/operation-storage'
import { fixture, tick } from './helpers/composer.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import * as drafts from '../src/features/sessions/drafts.ts'

const first: MessageQuote = { sessionId: 's', messageId: 'source', role: 'assistant', at: 1000, text: '第一选段 😀', selection: { start: 0, end: 7 } }
const second: MessageQuote = { ...first, text: '第二选段', selection: { start: 20, end: 24 } }
const quotes = [first, second]
const original = (): ComposerDraft => ({ text: '比较这两段', files: [], quotes: structuredClone(quotes) })

test('多段协议按总码点和数量限制，清空、单段和多段字段互不残留', () => {
  assert.ok(isMessageQuotes(quotes))
  assert.ok(isMessageQuotes([]))
  assert.ok(isMessageQuotes(Array.from({ length: 16 }, () => first)))
  assert.equal(isMessageQuotes(Array.from({ length: 17 }, () => first)), false)
  assert.equal(isMessageQuotes([first, { ...second, sessionId: 'other' }]), false)
  assert.ok(isMessageQuotes([{ ...first, text: '😀'.repeat(32000) }, { ...second, text: '字'.repeat(32000) }]))
  assert.equal(isMessageQuotes([{ ...first, text: '😀'.repeat(64000) }, second]), false)
  assert.deepEqual(messageQuotes(null), [])
  assert.deepEqual(messageQuoteFields(quotes), { quotes })
  assert.deepEqual(withMessageQuotes({ text: '不改正文', quotes }, [second]), { text: '不改正文', quote: second })
  assert.deepEqual(withMessageQuotes({ quote: first }, []), {})
})

test('同消息不同选段连续追加，精确重复去重，逐段移除且全部随发送提交', async () => {
  const f = fixture(), sent: unknown[][] = [], removals = new Map<MessageQuote, () => void>()
  const c = f.mount('multi:append', {
    sessionId: 's', quotesAvailable: true, multipleQuotesAvailable: true,
    quoteControl: (quote: MessageQuote, remove: () => void) => { removals.set(quote, remove); return null },
    onSubmit: async (...args: unknown[]) => { sent.push(args) },
  })
  c.text('比较这两段')
  await c.props.ref.current.quoteMessage(first)
  await c.props.ref.current.quoteMessage(second)
  await c.props.ref.current.quoteMessage(structuredClone(first))
  assert.deepEqual(drafts.getDraft('multi:append').quotes, quotes)
  assert.equal(c.find('li').filter(node => node.props.className === 'composer-quote-item').length, 2)
  removals.get(first)!()
  assert.deepEqual(messageQuotes(drafts.getDraft('multi:append')), [second])
  assert.equal(c.input().props.value, '比较这两段')
  await c.props.ref.current.quoteMessage(first)
  c.key(); await tick()
  assert.deepEqual(sent, [['比较这两段', [], { quotes: [second, first] }]])
  assert.deepEqual(messageQuotes(drafts.getDraft('multi:append')), [])
})

test('最多追加十六段，旧端拒绝第二段但不替换第一段', async () => {
  const f = fixture()
  const c = f.mount('multi:count', { sessionId: 's', quotesAvailable: true, multipleQuotesAvailable: true })
  c.text('要求')
  for (let index = 0; index < 17; index++) await c.props.ref.current.quoteMessage({ ...first, messageId: 'source-' + index })
  assert.equal(messageQuotes(drafts.getDraft('multi:count')).length, 16)
  assert.equal(c.error(), 'quote.limit')
  const old = f.mount('multi:old', { sessionId: 's', quotesAvailable: true })
  old.input()
  await old.props.ref.current.quoteMessage(first)
  await old.props.ref.current.quoteMessage(second)
  assert.deepEqual(messageQuotes(drafts.getDraft('multi:old')), [first])
  assert.equal(old.error(), 'quote.multipleUnavailable')
  c.props.multipleQuotesAvailable = false
  assert.equal(c.mainButtons()[0].props.disabled, true)
  assert.equal(messageQuotes(drafts.getDraft('multi:count')).length, 16)
})

test('总文字预算超限时保留此前的引用和正文', async () => {
  const f = fixture(), c = f.mount('multi:budget', { sessionId: 's', quotesAvailable: true, multipleQuotesAvailable: true })
  c.text('要求')
  const full = { ...first, text: '😀'.repeat(64000) }
  await c.props.ref.current.quoteMessage(full)
  await c.props.ref.current.quoteMessage(second)
  assert.deepEqual(messageQuotes(drafts.getDraft('multi:budget')), [full])
  assert.equal(c.error(), 'quote.limit')
  assert.equal(c.input().props.value, '要求')
})

test('多段纯引用草稿落盘与重载保留每段来源', t => {
  drafts.clearDrafts()
  t.after(() => { drafts.clearDrafts(); drafts.setDraftWriter(null) })
  const writes: (ComposerDraft | null)[] = [], key = drafts.sessionDraftKey('alice', 's')
  drafts.setDraftWriter((_target, value) => { writes.push(value) })
  const draft = { ...original(), text: '' }
  drafts.saveDraft(key, draft); drafts.flushDrafts()
  assert.deepEqual(writes, [draft])
  drafts.clearDrafts()
  drafts.hydrateDrafts('alice', { sessions: { s: writes[0]! }, newSessions: {} })
  assert.deepEqual(drafts.getDraft(key), draft)
})

test('多段队列编辑保留或单独移除，清空传 null，结束还原原多段草稿', async () => {
  for (const removeCount of [0, 1, 2]) {
    const f = fixture(), saved: unknown[][] = [], removals = new Map<MessageQuote, () => void>()
    const c = f.mount('multi:edit', {
      sessionId: 's', quotesAvailable: true, multipleQuotesAvailable: true,
      quoteControl: (quote: MessageQuote, remove: () => void) => { removals.set(quote, remove); return null },
      onSaveQueuedMessage: async (...args: unknown[]) => { saved.push(args) },
    })
    c.input()
    assert.equal(c.props.ref.current.restoreQuoteDraft(original()), true)
    await c.edit({ id: 'queued', text: '排队要求', attachments: [], quotes })
    c.props.queueEditingIds = ['queued']
    c.input()
    for (const quote of quotes.slice(0, removeCount)) { removals.get(quote)!(); c.input() }
    c.key(); await tick()
    assert.equal(saved.length, 1)
    assert.deepEqual(saved[0][5], removeCount === 0 ? quotes : removeCount === 1 ? second : null)
    assert.deepEqual(drafts.getDraft('multi:edit'), original())
  }
})

test('失败恢复全部选段但不覆盖新稿，显式恢复也只填空稿', async () => {
  for (const newer of [false, true]) {
    const f = fixture()
    let fail!: (error: Error) => void
    const c = f.mount('multi:failure', {
      sessionId: 's', quotesAvailable: true, multipleQuotesAvailable: true,
      onSubmit: () => new Promise((_resolve, reject) => { fail = reject }),
    })
    c.input()
    assert.equal(c.props.ref.current.restoreQuoteDraft(original()), true)
    c.key()
    if (newer) c.text('等待时写的新稿')
    fail(new Error('offline')); await tick()
    assert.deepEqual(drafts.getDraft('multi:failure'), newer ? { text: '等待时写的新稿', files: [] } : original())
    assert.equal(c.props.ref.current.restoreQuoteDraft(original()), false)
    c.text('')
    if (!newer) continue
    assert.equal(c.props.ref.current.restoreQuoteDraft(original()), true)
    assert.deepEqual(drafts.getDraft('multi:failure'), original())
  }
})

test('独立失败备份重建保留多段快照且拒绝混用字段', async () => {
  const values = new Map<string, QuoteRecoveryEntry>()
  const database = {
    async list() { return [...values.values()].map(value => structuredClone(value)) },
    async put(entry: QuoteRecoveryEntry) { values.set(entry.key, structuredClone(entry)) },
    async remove(key: string) { values.delete(key) },
  }
  const loader = createSourceLoader({})
  const { QuoteRecoveryRecords } = loader.load(loader.source('features/sessions/quote-recovery.ts')) as typeof import('../src/features/sessions/quote-recovery')
  const records = new QuoteRecoveryRecords('alice:s:s', 's', database), draft = original()
  const entry = await records.prepare(draft)
  draft.quotes![1].text = '后改内容'
  assert.deepEqual((await new QuoteRecoveryRecords('alice:s:s', 's', database).list())[0].draft, original())
  await assert.rejects(records.prepare({ ...original(), quote: first }), /quote_recovery_storage_unavailable/)
  await assert.rejects(records.prepare({ ...original(), quotes: [first, { ...second, sessionId: 'other' }] }), /quote_recovery_storage_unavailable/)
  await records.remove(entry)
  assert.deepEqual(await records.list(), [])
})

test('会话发送携带全部快照和持久恢复上下文，旧端门禁早于写入', async t => {
  let multiple = false
  const requests: { method: string; params: any }[] = []
  const page: SessionHistoryPage = { session: { id: 's', cwd: '/w', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' }, messages: [], toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 1 }
  const agent = { request: async (method: string, params: any) => {
    requests.push({ method, params })
    return method === '_monkeyai/session/messages' ? page : { sessionId: 's', queue: { paused: true, messages: [] }, eventSeq: 1 }
  } }
  const loader = createSourceLoader({
    i18next: { t: (key: string) => key },
    '@/services/acp': { methods, connect: async () => agent, disconnect() {}, setHandlers() {}, supportsMessageQuotes: (count = 1) => count <= 1 || multiple },
    '@/services/host': { host: {}, windowTarget: () => null },
  })
  const { useSessions: store } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  t.after(() => store.getState().reset())
  await store.getState().open('s')
  const before = requests.length
  await assert.rejects(store.getState().send('s', '比较', [], [], undefined, quotes))
  for (const value of [[], [first]]) await assert.rejects(store.getState().queue({ sessionId: 's', action: 'update', id: 'queued', text: '比较', quotes: value }))
  assert.equal(requests.length, before)
  multiple = true
  await store.getState().send('s', '比较', [], [], 'multi-message', quotes)
  const sent = requests.find(value => value.method === '_monkeyai/session/queue' && value.params.action === 'add')
  assert.deepEqual(sent?.params.quotes, quotes)
  assert.equal(sent?.params.quote, undefined)
  assert.equal(store.getState().views.s.submission, undefined)

  let recovery: unknown
  const senderLoader = createSourceLoader({
    '@/services/acp/operations': { clientOperations: { acknowledgeCreation: async () => {} } },
    '@/services/host': { host: {}, windowTarget: () => null },
  })
  const { createSessionSender } = senderLoader.load(senderLoader.source('features/sessions/submission.ts')) as typeof import('../src/features/sessions/submission')
  const view = store.getState().views.s
  await createSessionSender({ epoch: () => 1, current: () => true, view: () => view, patch() {}, latest: async () => {}, queue: async (_request, options) => { recovery = options?.recovery } })('s', '比较', [], [], 'multi-message', quotes)
  assert.deepEqual(recovery, { text: '比较', attachments: [], messageId: 'multi-message', quotes })
})

test('未确认操作的多段恢复上下文重建保真，拒绝跨会话及双字段', async () => {
  let stored: ClientOperation[] = []
  const loader = createSourceLoader({
    './record-database': { RecordDatabase: class {
      async list() { return stored }
      async put(entry: ClientOperation) { stored = [structuredClone(entry)] }
    } },
  })
  const { IndexedOperationStorage, operationKey } = loader.load(loader.source('services/acp/operation-storage.ts')) as typeof import('../src/services/acp/operation-storage')
  const target = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }, id = randomUUID()
  const entry: ClientOperation = { version: 1, key: operationKey(target, id), operationId: id, target, method: '_monkeyai/session/queue', params: { sessionId: 's', id, action: 'add', quotes, _meta: { operationId: id } }, context: { text: '比较', attachments: [], messageId: id, quotes }, createdAt: 1000, state: 'pending', sessionId: 's' }
  await new IndexedOperationStorage().put(entry)
  assert.deepEqual((await new IndexedOperationStorage().list(target))[0].context?.quotes, quotes)
  for (const patch of [{ quote: first }, { quotes: [first, { ...second, sessionId: 'other' }] }]) {
    await assert.rejects(new IndexedOperationStorage().put({ ...entry, context: { ...entry.context!, ...patch } }), /operation_storage_unavailable/)
  }
})

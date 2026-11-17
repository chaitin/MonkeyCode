/**
 * [INPUT]: 真实草稿、会话 store、引用备份、输入框与恢复界面；数据库和请求仅在边界替换。
 * [OUTPUT]: 覆盖异步写入失败重试、修订竞争、账号隔离、独立恢复与来源错误清理。
 * [POS]: 补漏独立回归，不修改既有测试或共享夹具，不自动重发消息。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { methods } from '@agentclientprotocol/sdk'
import type { ComposerDraft, MessageQuote, SessionHistoryPage } from '@monkeyai/protocol'
import type { QuoteRecoveryEntry } from '../src/features/sessions/quote-recovery'
import type { QuoteRecoveryHandle } from '../src/features/sessions/QuoteRecovery'
import { fixture, tick } from './helpers/composer.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const quote: MessageQuote = { sessionId: 's', messageId: 'source', role: 'assistant', at: 1000, text: '失败后也要找回的引用 😀' }
const original = () => ({ text: '旧要求', files: [{ name: 'input.txt', uri: 'file:///input.txt' }], quote })
const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

function deferred<T = unknown>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
function cache(t: TestContext) {
  const loader = createSourceLoader({})
  const drafts = loader.load(loader.source('features/sessions/drafts.ts')) as typeof import('../src/features/sessions/drafts')
  t.after(() => { drafts.clearDrafts(); drafts.setDraftWriter(null) })
  return drafts
}

test('草稿异步拒绝后保留待写，重连使用新写入口补写同一引用', async t => {
  const drafts = cache(t), pending = deferred()
  const key = drafts.sessionDraftKey('alice', 's'), writes: unknown[] = []
  drafts.setDraftWriter((_target, value) => { writes.push(value); return pending.promise })
  drafts.saveDraft(key, original())
  drafts.flushDrafts(); drafts.flushDrafts()
  assert.equal(writes.length, 1)
  pending.reject(new Error('offline'))
  await tick()
  drafts.setDraftWriter(async (_target, value) => { writes.push(value) })
  drafts.flushDrafts()
  await tick()
  drafts.flushDrafts()
  assert.deepEqual(writes, [original(), original()])
})

test('草稿保存失败在同一连接退避补写，成功后不重复写', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const drafts = cache(t)
  let attempts = 0
  drafts.setDraftWriter(async () => { if (++attempts === 1) throw new Error('disk busy') })
  drafts.saveDraft(drafts.sessionDraftKey('alice', 's'), original())
  drafts.flushDrafts()
  await tick()
  t.mock.timers.tick(1499)
  assert.equal(attempts, 1)
  t.mock.timers.tick(1)
  await tick()
  assert.equal(attempts, 2)
  t.mock.timers.tick(5000)
  assert.equal(attempts, 2)
})

test('同一草稿写入串行，旧确认不能清掉等待期间的新修订', async t => {
  const drafts = cache(t), first = deferred(), second = deferred()
  const key = drafts.sessionDraftKey('alice', 's'), writes: unknown[] = []
  drafts.setDraftWriter((_target, value) => { writes.push(value); return writes.length === 1 ? first.promise : second.promise })
  drafts.saveDraft(key, original()); drafts.flushDrafts()
  const newer = { ...original(), text: '新要求', quote: { ...quote, messageId: 'newer' } }
  drafts.saveDraft(key, newer); drafts.flushDrafts()
  assert.equal(writes.length, 1)
  first.resolve(undefined)
  await tick()
  assert.deepEqual(writes, [original(), newer])
  second.resolve(undefined)
  await tick()
  drafts.flushDrafts()
  assert.equal(writes.length, 2)
})

test('换连接和清理账号后，旧请求不能确认新账号或同键的新稿', async t => {
  const drafts = cache(t), first = deferred(), second = deferred()
  const key = drafts.sessionDraftKey('alice', 's')
  drafts.setDraftWriter(() => first.promise)
  drafts.saveDraft(key, original()); drafts.flushDrafts()
  drafts.clearDrafts()
  const newer = { text: '切换后的要求', files: [], quote }
  drafts.setDraftWriter(() => second.promise)
  drafts.saveDraft(key, newer); drafts.flushDrafts()
  first.resolve(undefined)
  await tick()
  second.reject(new Error('offline again'))
  await tick()
  const writes: unknown[] = []
  drafts.setDraftWriter((_target, value) => writes.push(value))
  drafts.flushDrafts()
  assert.deepEqual(writes, [newer])
})

test('初次草稿读取不覆盖尚未确认的引用输入', t => {
  const drafts = cache(t), key = drafts.sessionDraftKey('alice', 's')
  drafts.saveDraft(key, original())
  drafts.hydrateDrafts('alice', { sessions: { s: { text: '盘上的旧内容', files: [] } }, newSessions: {} })
  assert.deepEqual(drafts.getDraft(key), original())
})

function recordsFixture() {
  const values = new Map<string, QuoteRecoveryEntry>()
  let failing = false
  const database = {
    async list() { return [...values.values()].map(value => structuredClone(value)) },
    async put(value: QuoteRecoveryEntry) { if (failing) throw new Error('storage blocked'); values.set(value.key, structuredClone(value)) },
    async remove(key: string) { values.delete(key) },
  }
  const loader = createSourceLoader({})
  const { QuoteRecoveryRecords } = loader.load(loader.source('features/sessions/quote-recovery.ts')) as typeof import('../src/features/sessions/quote-recovery')
  return { values, database, fail: () => { failing = true }, make: (scope = 'alice:s:s') => new QuoteRecoveryRecords(scope, 's', database) }
}

test('独立备份保留完整引用和附件，重建后按账号及设备作用域隔离', async () => {
  const f = recordsFixture(), records = f.make(), draft = original()
  const entry = await records.prepare(draft)
  draft.text = '后续输入'
  draft.files[0].name = 'changed.txt'
  assert.deepEqual((await f.make().list())[0].draft, original())
  assert.deepEqual(await f.make('bob:s:s').list(), [])
  assert.deepEqual(await f.make('alice:another-device:s').list(), [])
  await assert.rejects(f.make('bob:s:s').remove(entry), /quote_recovery_storage_unavailable/)
  await records.remove(entry)
  assert.deepEqual(await records.list(), [])
})

test('备份读取拒绝坏引用和跨会话快照，写入失败不冒充成功', async () => {
  const f = recordsFixture(), records = f.make()
  const entry = await records.prepare(original())
  f.values.set(entry.key, { ...entry, draft: { ...entry.draft, quote: { ...quote, sessionId: 'other' } } })
  await assert.rejects(records.list(), /quote_recovery_storage_unavailable/)
  await assert.rejects(records.prepare({ ...original(), quote: { ...quote, text: '' } }), /quote_recovery_storage_unavailable/)
  f.fail()
  await assert.rejects(records.prepare(original()), /storage blocked/)
})

async function recoveryUi(t: TestContext, options: { blocked?: boolean } = {}) {
  const f = recordsFixture(), calls: ComposerDraft[] = []
  if (options.blocked) f.fail()
  const translation = fakeTranslation().useTranslation()
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => translation },
    '@/services/host': { windowTarget: () => null },
    '@/services/acp/record-database': { RecordDatabase: class {
      list = f.database.list; put = f.database.put; remove = f.database.remove
    } },
    './MessageQuote': { MessageQuoteCard: ({ quote }: { quote: MessageQuote }) => React.createElement('blockquote', {}, quote.text) },
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props) },
  })
  const { QuoteRecovery } = loader.load(loader.source('features/sessions/QuoteRecovery.tsx'))
  const composer = fixture(), sent = deferred()
  let attempts = 0
  const ref = React.createRef<QuoteRecoveryHandle>()
  const c = composer.mount('alice:s:s', {
    sessionId: 's', quotesAvailable: true,
    prepareQuoteSend: (draft: ComposerDraft) => ref.current!.prepare(draft),
    onSubmit: () => { attempts++; return sent.promise },
  })
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => { root.render(React.createElement(QuoteRecovery, {
    ref, draftKey: 'alice:s:s', sessionId: 's',
    onRestore: (draft: ComposerDraft) => { calls.push(draft); return c.props.ref.current.restoreQuoteDraft(draft) },
  })) })
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const click = async (label: string) => {
    await React.act(async () => { [...node.querySelectorAll('button')].find(button => button.textContent === label)!.click() })
  }
  return { f, calls, node, c, ref, sent, click, attempts: () => attempts }
}

test('本机引用发送失败且已有新稿时，独立入口保留旧输入且恢复不自动发送', async t => {
  const f = await recoveryUi(t)
  f.c.text('旧要求')
  await f.c.props.ref.current.quoteMessage(quote)
  await React.act(async () => { f.c.key(); await tick() })
  assert.equal(f.attempts(), 1)
  assert.equal(f.node.querySelector('[data-quote-recovery-entry]'), null, '请求尚在提交时不闪出失败提示')
  f.c.text('等待期间的新要求')
  await React.act(async () => { f.sent.reject(new Error('offline')); await tick() })
  assert.equal(f.c.input().props.value, '等待期间的新要求')
  assert.ok(f.node.textContent?.includes(quote.text))
  await f.click('quote.recoveryRestore')
  assert.equal(f.c.input().props.value, '等待期间的新要求')
  assert.ok(f.node.textContent?.includes('quote.recoveryDraftExists'))
  f.c.text('')
  await f.click('quote.recoveryRestore')
  assert.equal(f.c.input().props.value, '旧要求')
  assert.deepEqual(f.calls.at(-1)?.quote, quote)
  assert.equal(f.attempts(), 1)
  assert.equal(f.f.values.size, 1, '恢复到草稿本身不能当作发送成功')
  await React.act(async () => {
    const finish = await f.ref.current!.prepare(f.calls.at(-1)!)
    assert.equal(f.f.values.size, 1, '相同恢复输入复用已有备份')
    await finish(true)
  })
  assert.equal(f.f.values.size, 0)
  await React.act(async () => {
    const finish = await f.ref.current!.prepare(f.calls.at(-1)!)
    await finish(false)
  })
  await f.click('quote.recoveryRemove')
  assert.equal(f.f.values.size, 0)
})

test('引用备份写入失败时不清原稿也不提交消息', async t => {
  const f = await recoveryUi(t, { blocked: true })
  f.c.text('旧要求')
  await f.c.props.ref.current.quoteMessage(quote)
  await React.act(async () => { f.c.key(); await tick() })
  assert.equal(f.attempts(), 0)
  assert.equal(f.c.input().props.value, '旧要求')
  assert.ok(f.node.textContent?.includes('quote.recoveryStorage'))
  assert.equal(f.f.values.size, 0)
})

test('引用已确认发送才清理备份；准备期间更改输入则保留新稿且不发送', async t => {
  const f = await recoveryUi(t)
  f.c.text('旧要求')
  await f.c.props.ref.current.quoteMessage(quote)
  await React.act(async () => { f.c.key(); await tick() })
  assert.equal(f.f.values.size, 1)
  await React.act(async () => { f.sent.resolve(undefined); await tick() })
  assert.equal(f.f.values.size, 0)

  let finish!: (accepted: boolean) => Promise<void>
  const pending = deferred<(accepted: boolean) => Promise<void>>()
  let attempts = 0
  const c = fixture().mount('prepare:s:s', { sessionId: 's', quotesAvailable: true, onSubmit: async () => { attempts++ }, prepareQuoteSend: () => pending.promise })
  c.text('准备前的输入')
  await c.props.ref.current.quoteMessage(quote)
  c.key()
  c.text('准备期间的新稿')
  finish = async accepted => { assert.equal(accepted, false) }
  pending.resolve(finish)
  await tick()
  assert.equal(c.input().props.value, '准备期间的新稿')
  assert.equal(attempts, 0)
})

function storeFixture() {
  let failSource = false
  let draftWrite: (() => Promise<unknown>) | undefined
  let sourceRead: (() => Promise<unknown>) | undefined
  const requests: { method: string; params: any }[] = []
  const agent = { request: async (method: string, params: any) => {
    requests.push({ method, params })
    if (method === methods.agent.session.list) return { sessions: [] }
    if (method === '_monkeyai/draft/set') return draftWrite?.()
    if (method === '_monkeyai/session/messages') {
      if (params.messageId && sourceRead) return sourceRead()
      if (failSource && params.messageId) throw new Error('source missing')
      return {
        session: { id: 's', cwd: '/w', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' },
        messages: [{ id: 'loaded', at: 1000, role: 'assistant', parts: [{ type: 'text', text: '原文' }] }],
        toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 10,
      } satisfies SessionHistoryPage
    }
    return {}
  } }
  const loader = createSourceLoader({
    i18next: { t: (key: string) => key },
    '@/services/acp': { methods, connect: async () => agent, disconnect() {}, setHandlers() {}, supportsMessageQuotes: () => true },
    '@/services/host': { host: {}, windowTarget: () => null },
  })
  const { useSessions: store } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  const drafts = loader.load(loader.source('features/sessions/drafts.ts')) as typeof import('../src/features/sessions/drafts')
  return { store, drafts, requests, sourceRead: (read: () => Promise<unknown>) => { sourceRead = read }, failSource: () => { failSource = true }, draftWrite: (write: () => Promise<unknown>) => { draftWrite = write } }
}

test('会话安装的草稿写入口返回真实确认，拒绝后重连补写', async t => {
  const f = storeFixture(), pending = deferred()
  t.after(() => f.store.getState().reset())
  f.draftWrite(() => pending.promise)
  await f.store.getState().init()
  assert.equal(f.store.getState().ready, true)
  f.drafts.saveDraft(f.drafts.sessionDraftKey('alice', 's'), original())
  f.drafts.flushDrafts()
  pending.reject(new Error('offline'))
  await tick()
  f.draftWrite(async () => ({}))
  await f.store.getState().init()
  await tick()
  assert.equal(f.requests.filter(row => row.method === '_monkeyai/draft/set').length, 2)
})

test('来源读取失败后导航到已加载消息，清除旧错误且不再发历史请求', async t => {
  const f = storeFixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  f.failSource()
  f.store.getState().revealMessage('s', 'gone', null, { byId: true })
  await tick()
  assert.ok(f.store.getState().views.s.quoteSourceError)
  const reads = f.requests.filter(row => row.method === '_monkeyai/session/messages').length
  f.store.getState().revealMessage('s', 'loaded', null, { byId: true, offset: -17 })
  assert.equal(f.store.getState().views.s.quoteSourceError, undefined)
  assert.equal(f.store.getState().views.s.scrollTarget?.offset, -17)
  assert.equal(f.requests.filter(row => row.method === '_monkeyai/session/messages').length, reads)
})

test('旧来源请求迟到的失败不能在新的成功导航后重新显示错误', async t => {
  const f = storeFixture(), pending = deferred()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  f.sourceRead(() => pending.promise)
  f.store.getState().revealMessage('s', 'gone', null, { byId: true })
  await tick()
  f.store.getState().revealMessage('s', 'loaded', null, { byId: true })
  pending.reject(new Error('late source failure'))
  await tick()
  assert.equal(f.store.getState().views.s.quoteSourceError, undefined)
  assert.equal(f.store.getState().views.s.loading, null)
})

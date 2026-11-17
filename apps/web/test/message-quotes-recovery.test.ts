/**
 * [INPUT]: 真实草稿、发送编排、操作持久校验和恢复组件。
 * [OUTPUT]: 验证未确认引用的重启恢复、草稿保护和旧端升级补写；不自动重发。
 * [POS]: 独立消息引用恢复回归，不修改既有测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as React from 'react'
import type { ComposerDraft, MessageQuote } from '@monkeyai/protocol'
import type { ClientOperation } from '../src/services/acp/operation-storage'
import type { Draft } from '../src/features/sessions/drafts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const quote: MessageQuote = { sessionId: 's', messageId: 'source', role: 'assistant', at: 1000, text: '重启后也必须保留的引用 😀' }
const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

test('引用发送把原始要求、附件和引用快照交给持久恢复入口', async () => {
  let saved: unknown
  const loader = createSourceLoader({
    '@/services/acp/operations': { clientOperations: { acknowledgeCreation: async () => {} } },
    '@/services/host': { host: {}, windowTarget: () => null },
    '@/services/design': { remoteDesignAvailable: () => false },
  })
  const { createSessionSender } = loader.load(loader.source('features/sessions/submission.ts')) as typeof import('../src/features/sessions/submission')
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  let view = { ...emptyView('s', '/w'), status: 'idle' }
  const files = [{ name: 'input.txt', uri: 'file:///input.txt' }]
  await createSessionSender({
    epoch: () => 1, current: () => true, latest: async () => {},
    view: () => view, patch: (_id, update) => { view = update(view) },
    queue: async (_request, options) => { saved = options?.recovery },
  })('s', '本次要求', files, [], 'message-id', quote)
  assert.deepEqual(saved, { text: '本次要求', attachments: files, messageId: 'message-id', quote })
})

test('持久操作重建保留引用，并拒绝坏引用或跨会话恢复上下文', async () => {
  let stored: ClientOperation[] = []
  const loader = createSourceLoader({
    './record-database': { RecordDatabase: class {
      async list() { return stored }
      async put(entry: ClientOperation) { stored = [JSON.parse(JSON.stringify(entry))] }
    } },
  })
  const { IndexedOperationStorage, operationKey } = loader.load(loader.source('services/acp/operation-storage.ts')) as typeof import('../src/services/acp/operation-storage')
  const target = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }, id = randomUUID()
  const entry: ClientOperation = { version: 1, key: operationKey(target, id), operationId: id, target, method: '_monkeyai/session/queue', params: { sessionId: 's', id, action: 'add', quote, _meta: { operationId: id } }, context: { text: '本次要求', attachments: [], messageId: id, quote }, createdAt: 1000, state: 'pending', sessionId: 's' }
  await new IndexedOperationStorage().put(entry)
  assert.deepEqual((await new IndexedOperationStorage().list(target))[0].context?.quote, quote)
  for (const bad of [null, { ...quote, sessionId: 'another' }, { ...quote, text: '' }]) {
    const value = JSON.parse(JSON.stringify(entry))
    value.context.quote = bad
    await assert.rejects(new IndexedOperationStorage().put(value), /operation_storage_unavailable/)
  }
})

test('未连接或旧端拒写后保留引用待写，升级重连后补写完整快照', () => {
  const loader = createSourceLoader({})
  const cache = loader.load(loader.source('features/sessions/drafts.ts')) as typeof import('../src/features/sessions/drafts')
  const key = cache.sessionDraftKey('account', 's')
  const draft = { text: '离线时补写的要求', files: [], quote }
  cache.saveDraft(key, draft)
  cache.flushDrafts()
  cache.setDraftWriter(() => false)
  cache.flushDrafts()
  assert.deepEqual(cache.getDraft(key), draft)
  const writes: unknown[] = []
  cache.setDraftWriter((target, value) => { writes.push({ target, value }) })
  cache.flushDrafts()
  cache.flushDrafts()
  assert.deepEqual(writes, [{ target: { sessionId: 's' }, value: draft }])
  cache.clearDrafts()
  cache.setDraftWriter(null)
})

async function recovery(t: TestContext, options: { local?: Draft; remote?: ComposerDraft; supported?: boolean; completed?: boolean; whileReading?: Draft } = {}) {
  const id = randomUUID(), target = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }
  const entry: ClientOperation = { version: 1, key: id, operationId: id, target, method: '_monkeyai/session/queue', params: { sessionId: 's', id, action: 'add', quote, _meta: { operationId: id } }, sessionId: 's', createdAt: 1000, state: 'outcome_unknown', needsAttention: true, context: { text: '本次要求', attachments: [], messageId: id, quote } }
  const calls: [string, unknown][] = []
  let local = options.local ?? { text: '', files: [] }
  const snapshot = { connected: true, error: null, entries: [entry] }
  const checker = createSourceLoader({}).load(createSourceLoader({}).source('services/acp/operations.ts')).checkedOperationRecord
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'react-router': { useNavigate: () => (path: string) => { calls.push(['navigate', path]) } },
    '@/services/acp/operations': { checkedOperationRecord: checker, clientOperations: { subscribe: () => () => {}, getSnapshot: () => snapshot } },
    '@/services/acp': { supportsMessageQuotes: () => options.supported !== false, connect: async () => ({ request: async (method: string, params: unknown) => {
      calls.push([method, params])
      if (method === '_monkeyai/operations/get') {
        if (!options.completed) throw Object.assign(new Error('not found'), { code: -32002 })
        return { version: 1, operationId: id, method: entry.method, target, sessionId: 's', clientMessageId: id, state: 'completed', result: { sessionId: 's', clientMessageId: id, action: 'add' } }
      }
      if (method === '_monkeyai/drafts') {
        if (options.whileReading) local = options.whileReading
        return { sessions: options.remote ? { s: options.remote } : {} }
      }
      return {}
    } }) },
    './store': { useSessions: { getState: () => ({ notificationScope: { accountId: 'account' }, open: async (sessionId: string) => { calls.push(['open', sessionId]) } }) } },
    './drafts': { sessionDraftKey: () => 'account:s:s', getDraft: () => local, saveDraft: (_key: string, draft: Draft) => { local = draft; calls.push(['draft', draft]) } },
    '@/shared/errors': { friendlyError: (error: string) => error },
    '@monkeyai/ui/components/alert': { Alert: ({ children }: { children: React.ReactNode }) => React.createElement('div', {}, children), AlertDescription: ({ children }: { children: React.ReactNode }) => React.createElement('div', {}, children) },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
  })
  const { OperationRecovery } = loader.load(loader.source('features/sessions/OperationRecovery.tsx'))
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => { root.render(React.createElement(OperationRecovery)) })
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const restore = async () => {
    await React.act(async () => { [...node.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'operationRecovery.restore')!.click() })
  }
  return { calls, node, restore, draft: () => local }
}

test('重启后的待确认引用只恢复草稿，不自动发送；已受理消息只打开会话', async t => {
  const f = await recovery(t)
  await f.restore()
  assert.deepEqual(f.draft(), { text: '本次要求', files: [], quote })
  assert.deepEqual(f.calls.map(([method]) => method), ['_monkeyai/operations/get', '_monkeyai/drafts', '_monkeyai/draft/set', 'draft', 'open', 'navigate'])
  assert.deepEqual(f.calls[2][1], { target: { sessionId: 's' }, draft: { text: '本次要求', files: [], quote } })
  const done = await recovery(t, { completed: true })
  await done.restore()
  assert.deepEqual(done.calls.map(([method]) => method), ['_monkeyai/operations/get', 'open', 'navigate'])
})

test('恢复不覆盖本机、执行端或读取期间新产生的纯引用草稿', async t => {
  for (const location of ['local', 'remote', 'whileReading'] as const) {
    const draft = { text: '', files: [], quote: { ...quote, messageId: 'newer' } }
    const f = await recovery(t, { [location]: draft })
    await f.restore()
    assert.match(f.node.textContent ?? '', /recovery_draft_exists/)
    assert.equal(f.calls.some(([method]) => method === '_monkeyai/draft/set' || method === 'draft'), false)
  }
})

test('旧执行端不会将恢复的引用降级为无引用草稿', async t => {
  const f = await recovery(t, { supported: false })
  await f.restore()
  assert.match(f.node.textContent ?? '', /quote.unavailable/)
  assert.equal(f.calls.some(([method]) => method === '_monkeyai/draft/set' || method === 'draft'), false)
})

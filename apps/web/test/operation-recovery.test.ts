/**
 * [INPUT]: 依赖真实恢复组件、React DOM、会话入口和草稿替身。
 * [OUTPUT]: 恢复入口默认折叠，仅未决记录可查状态。验证存储失败的重试反馈、状态查询不重发、草稿保护、资源回执边界及专家失败回执中的连接器名称。
 * [POS]: 待确认提交的用户交互回归；消息发送必须仍由用户发起。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { randomUUID } from 'node:crypto'
import type { ClientOperation } from '../src/services/acp/operation-storage'
import type { OperationSnapshot } from '../src/services/acp/operations'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

async function fixture(t: TestContext, customize?: (entry: ClientOperation) => void, options: { storageError?: string; refresh?: () => Promise<void> } = {}) {
  const id = randomUUID(), messageId = randomUUID()
  const entry: ClientOperation = { version: 1, key: id, operationId: id, target: { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }, method: 'session/new', params: { _meta: { operationId: id } }, createdAt: 1, state: 'completed', needsAttention: true, sessionId: 'restored-session', context: { text: 'original task', attachments: [], messageId } }
  customize?.(entry)
  const calls: [string, unknown][] = []
  let localDraft = { text: '', files: [] as unknown[] }
  let remoteDraft: unknown = undefined
  let childState = 'missing'
  let snapshot: OperationSnapshot = { connected: true, error: options.storageError ? 'operation_storage_unavailable' : null, entries: options.storageError ? [] : [entry], storageError: options.storageError }
  const listeners = new Set<() => void>()
  const source = createSourceLoader({})
  const checker = source.load(source.source('services/acp/operations.ts')).checkedOperationRecord
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'react-router': { useNavigate: () => (path: string) => { calls.push(['navigate', path]) } },
    '@/services/acp/operations': { checkedOperationRecord: checker, clientOperations: { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, getSnapshot: () => snapshot, refresh: async () => { calls.push(['refresh', null]); await options.refresh?.() }, forget: async (id: string) => { calls.push(['forget', id]) } } },
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: unknown) => {
      calls.push([method, params])
      if (method === '_monkeyai/operations/get') {
        if (childState === 'missing') throw Object.assign(new Error('not found'), { code: -32002 })
        return { version: 1, operationId: messageId, method: '_monkeyai/session/queue', target: entry.target, sessionId: entry.sessionId, clientMessageId: messageId, state: childState, result: { sessionId: entry.sessionId, clientMessageId: messageId, action: 'add' } }
      }
      if (method === '_monkeyai/drafts') return { sessions: remoteDraft ? { [entry.sessionId!]: remoteDraft } : {} }
      return {}
    } }) },
    './store': { useSessions: { getState: () => ({ notificationScope: { accountId: 'local-account' }, open: async (id: string) => { calls.push(['open', id]) } }) } },
    './drafts': { sessionDraftKey: (account: string, id: string) => `${account}:${id}`, getDraft: () => localDraft, saveDraft: (key: string, value: unknown) => { calls.push(['draft', { key, value }]) } },
    '@monkeyai/ui/components/alert': { Alert: ({ children }: { children: React.ReactNode }) => React.createElement('div', {}, children), AlertDescription: ({ children }: { children: React.ReactNode }) => React.createElement('div', {}, children) },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
  })
  const { OperationRecovery } = loader.load(loader.source('features/sessions/OperationRecovery.tsx'))
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => { root.render(React.createElement(OperationRecovery, { connectors: [{ id: 'docs', name: '文档搜索' }] })) })
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const click = async (name: string) => { await React.act(async () => { [...node.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === `operationRecovery.${name}`)!.click() }) }
  return { node, entry, calls, click, update: (value: OperationSnapshot) => { snapshot = value; for (const listener of listeners) listener() }, child: (value: string) => { childState = value }, localDraft: (text: string) => { localDraft = { text, files: [] } }, remoteDraft: (text: string) => { remoteDraft = { text, files: [] } } }
}

test('storage failure without pending submissions explains retry progress and a repeated failure', async t => {
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const f = await fixture(t, undefined, { storageError: 'UnknownError: Internal error opening backing store', refresh: () => pending })
  assert.match(f.node.textContent ?? '', /operationRecovery.storageTitle/)
  assert.doesNotMatch(f.node.textContent ?? '', /operationRecovery.title|operationRecovery.restore|operationRecovery.hint/)
  await f.click('retryStorage')
  const button = f.node.querySelector('button')!
  assert.equal(button.disabled, true)
  assert.equal(button.textContent, 'operationRecovery.checking')
  await React.act(async () => { finish(); await pending })
  assert.equal(button.disabled, false)
  assert.match(f.node.querySelector('[role="status"]')?.textContent ?? '', /operationRecovery.retryFailed/)
  assert.match(f.node.querySelector('details')?.textContent ?? '', /UnknownError: Internal error opening backing store/)
  assert.deepEqual(f.calls, [['refresh', null]])
  await React.act(async () => { f.update({ connected: true, entries: [], error: null }) })
  assert.equal(f.node.textContent, '')
})

test('checking and opening a recovered session never submit the original mutation', async t => {
  const f = await fixture(t, entry => { entry.state = 'outcome_unknown' })
  const details = f.node.querySelector('details')!
  assert.equal(details.open, false)
  assert.equal(details.querySelector('summary')?.textContent, 'operationRecovery.title count=1')
  details.querySelector('summary')!.click()
  assert.equal(details.open, true)
  await f.click('refresh')
  await f.click('open')
  assert.deepEqual(f.calls, [['refresh', null], ['open', 'restored-session'], ['navigate', '/sessions/restored-session']])
})

test('离开创建页后恢复的失败回执仍显示连接器名称', async t => {
  const f = await fixture(t, entry => {
    entry.state = 'failed'
    entry.error = { message: 'Internal error', data: { details: 'required connector provider "docs" has no connected instance' } }
  })
  assert.match(f.node.textContent!, /offlineConnector name=文档搜索/)
  assert.doesNotMatch(f.node.textContent!, /required connector provider|UnknownConnector/)
})

test('restoring an unsubmitted first message writes a draft and does not send it', async t => {
  const f = await fixture(t)
  await f.click('restore')
  assert.deepEqual(f.calls.map(call => call[0]), ['_monkeyai/operations/get', '_monkeyai/drafts', '_monkeyai/draft/set', 'draft', 'open', 'navigate'])
  assert.deepEqual(f.calls[2][1], { target: { sessionId: 'restored-session' }, draft: { text: 'original task', files: [] } })
})

test('a first message already submitted only opens its session', async t => {
  const f = await fixture(t)
  f.child('completed')
  await f.click('restore')
  assert.deepEqual(f.calls.map(call => call[0]), ['_monkeyai/operations/get', 'open', 'navigate'])
})

test('recovery preserves both the visible draft and a newer draft on the execution device', async t => {
  for (const location of ['local', 'remote'] as const) {
    const f = await fixture(t)
    if (location === 'local') f.localDraft('already typing')
    else f.remoteDraft('typed on the other desktop')
    await f.click('restore')
    assert.match(f.node.textContent ?? '', /recovery_draft_exists/)
    assert.equal(f.calls.some(call => call[0] === '_monkeyai/draft/set'), false)
  }
})

test('resource recovery identifies the saved resource and never offers session or draft actions', async t => {
  const f = await fixture(t, entry => {
    entry.method = '_monkeyai/resources/save'
    entry.params = { kind: 'rule', input: { name: 'Remote rule', content: 'private body' } }
    entry.result = { kind: 'rule', resourceId: randomUUID(), etag: '"1"' }
    delete entry.context
    delete entry.sessionId
  })
  assert.match(f.node.textContent ?? '', /Remote rule/)
  assert.match(f.node.textContent ?? '', /operationRecovery.resourceId/)
  assert.doesNotMatch(f.node.textContent ?? '', /private body|operationRecovery.open|operationRecovery.restore/)
  assert.doesNotMatch(f.node.textContent ?? '', /operationRecovery.refresh/)
  assert.deepEqual(f.calls, [])
})

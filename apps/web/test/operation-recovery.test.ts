/**
 * [INPUT]: 依赖真实恢复组件、React DOM、会话入口和草稿替身。
 * [OUTPUT]: 验证状态查看不重发、草稿恢复、已有草稿保护和资源回执不进入会话。
 * [POS]: 待确认提交的用户交互回归；消息发送必须仍由用户发起。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { randomUUID } from 'node:crypto'
import type { ClientOperation } from '../src/services/acp/operation-storage'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

async function fixture(t: TestContext, customize?: (entry: ClientOperation) => void) {
  const id = randomUUID(), messageId = randomUUID()
  const entry: ClientOperation = { version: 1, key: id, operationId: id, target: { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }, method: 'session/new', params: { _meta: { operationId: id } }, createdAt: 1, state: 'completed', needsAttention: true, sessionId: 'restored-session', context: { text: 'original task', attachments: [], messageId } }
  customize?.(entry)
  const calls: [string, unknown][] = []
  let localDraft = { text: '', files: [] as unknown[] }
  let remoteDraft: unknown = undefined
  let childState = 'missing'
  const snapshot = { connected: true, error: null, entries: [entry] }
  const source = createSourceLoader({})
  const checker = source.load(source.source('services/acp/operations.ts')).checkedOperationRecord
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'react-router': { useNavigate: () => (path: string) => { calls.push(['navigate', path]) } },
    '@/services/acp/operations': { checkedOperationRecord: checker, clientOperations: { subscribe: () => () => {}, getSnapshot: () => snapshot, refresh: async () => { calls.push(['refresh', null]) }, forget: async (id: string) => { calls.push(['forget', id]) } } },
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
    '@/shared/errors': { friendlyError: (value: string) => value },
    '@monkeyai/ui/components/alert': { Alert: ({ children }: { children: React.ReactNode }) => React.createElement('div', {}, children), AlertDescription: ({ children }: { children: React.ReactNode }) => React.createElement('div', {}, children) },
    '@monkeyai/ui/components/button': { Button: ({ children, variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props, children) },
  })
  const { OperationRecovery } = loader.load(loader.source('features/sessions/OperationRecovery.tsx'))
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  await React.act(async () => { root.render(React.createElement(OperationRecovery)) })
  t.after(async () => { await React.act(async () => root.unmount()); node.remove() })
  const click = async (name: string) => { await React.act(async () => { [...node.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === `operationRecovery.${name}`)!.click() }) }
  return { node, entry, calls, click, child: (value: string) => { childState = value }, localDraft: (text: string) => { localDraft = { text, files: [] } }, remoteDraft: (text: string) => { remoteDraft = { text, files: [] } } }
}

test('checking and opening a recovered session never submit the original mutation', async t => {
  const f = await fixture(t)
  await f.click('refresh')
  await f.click('open')
  assert.deepEqual(f.calls, [['refresh', null], ['open', 'restored-session'], ['navigate', '/sessions/restored-session']])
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
  await f.click('refresh')
  assert.deepEqual(f.calls, [['refresh', null]])
})

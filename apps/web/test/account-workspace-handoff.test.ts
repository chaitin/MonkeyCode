import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { create } from 'zustand'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('宿主已换号但未连上时不展示工作台；迟到的旧回执、失败重试和重新选择按账号隔离', async t => {
  const dom = createMarkdownDom(), make = (id: string) => ({ id, server: { url: 'https://server.invalid' } })
  type Scope = { accountId: string; serverUrl: string }
  type Sessions = { notificationScope: Scope | null; ready: boolean; connectError: string | null; reset(): void; init(scope: Scope): void; retryConnect(): void }
  let retries = 0
  const useSessions = create<Sessions>(set => ({ notificationScope: null, ready: false, connectError: null,
    reset: () => set({ notificationScope: null, ready: false, connectError: null }),
    init: scope => set({ notificationScope: scope }), retryConnect: () => { retries++ },
  }))
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), 'react-router': { Link: 'a' },
    '@/features/sessions/store': { useSessions }, '@/features/projects/store': { useProjects: { getState: () => ({ reset() {} }) } },
    '@/services/host': { host: { switchAccount: async (id: string) => ({ loggedIn: true, account: make(id) }), listAccounts: async () => ({ accounts: [] }) } },
  })
  const { useAuth } = loader.load(loader.source('entities/account/store.ts'))
  const { AccountWorkspace } = loader.load(loader.source('app/AccountWorkspace.tsx'))
  useAuth.setState({ account: make('A') })
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const content = () => document.body.textContent ?? ''
  const ack = (id: string) => React.act(async () => useSessions.setState({ notificationScope: { accountId: id, serverUrl: make(id).server.url }, ready: true }))
  const select = (id: string) => React.act(async () => useAuth.getState().switchAccount(id))
  await React.act(async () => root.render(React.createElement(AccountWorkspace, {}, '工作台内容')))
  await ack('A'); await select('B')
  assert.match(content(), /handoffPending/); assert.doesNotMatch(content(), /工作台内容/)
  await ack('A'); assert.match(content(), /handoffPending/)
  await React.act(async () => useSessions.setState({ notificationScope: { accountId: 'B', serverUrl: make('B').server.url }, ready: false, connectError: 'runtime_not_ready' }))
  assert.match(content(), /handoffRetry/); document.querySelector('button')!.click(); assert.equal(retries, 1)
  await select('A'); await ack('B'); assert.doesNotMatch(content(), /工作台内容/)
  await ack('A'); assert.equal(content(), '工作台内容')
})

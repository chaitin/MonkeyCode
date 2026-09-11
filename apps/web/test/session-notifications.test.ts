import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { sessionDisplayStatus } from '../src/features/sessions/session-status.ts'
import * as errors from '../src/shared/errors.ts'

test('header and sidebar use the same request, execution, completion and error priority', () => {
  assert.equal(sessionDisplayStatus('running', false, false), 'running')
  assert.equal(sessionDisplayStatus('running', true, false), 'awaitingApproval')
  assert.equal(sessionDisplayStatus('running', false, true), 'awaitingInput')
  assert.equal(sessionDisplayStatus('error', false, false), 'error')
  assert.equal(sessionDisplayStatus('interrupted', false, false), 'interrupted')
  assert.equal(sessionDisplayStatus('idle', false, false, { kind: 'success' } as any), 'success')
  assert.equal(sessionDisplayStatus('idle', false, false, { kind: 'error' } as any), 'error')
  assert.equal(sessionDisplayStatus('idle', false, false), null)
})

test('real notification lifecycle deduplicates toasts, navigates, acknowledges unread status and cleans resolved requests', async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const ts = require('typescript')
  const { createRoot } = await import('react-dom/client')
  const router = await import('react-router')
  const { create } = require('zustand')
  let focused = false
  let visibility = 'visible'
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => focused })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  const scope = { accountId: 'alice', serverUrl: 'https://example.test' }
  const useAuth = create(() => ({ account: { id: scope.accountId, server: { url: scope.serverUrl } } }))
  const native: any[] = [], dismissed: any[] = [], toasts: any[] = [], closed: string[] = []
  const listeners = new Set<(target: any) => void>()
  const host = {
    showSessionNotification: async (value: any) => { native.push(value); return true },
    dismissSessionNotification: async (value: any) => { dismissed.push(value) },
    onSessionNotificationClick: (listener: (target: any) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
  }
  let handlers: any
  const translate = (key: string) => key
  const dependencies: Record<string, any> = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-router': router,
    'react-i18next': { useTranslation: () => ({ t: translate }) },
    zustand: { create },
    '@/services/host': { host },
    '@/features/auth/store': { useAuth },
    '@/shared/errors': errors,
    '@/features/settings/store': { useSettings: { getState: () => ({ reset() {} }) } },
    '@/services/acp': { setHandlers: (value: any) => { handlers = value }, methods: {}, connect: async () => {}, disconnect() {} },
    sonner: { toast: { ...Object.fromEntries(['success', 'warning', 'error'].map(kind => [kind, (title: string, options: any) => toasts.push({ kind, title, ...options })])), dismiss: (id: string) => closed.push(id) } },
  }
  const load = (name: string) => {
    const code = ts.transpileModule(readFileSync(new URL('../src/features/sessions/' + name, import.meta.url), 'utf8'), { fileName: name, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    const module = { exports: {} as any }
    new Function('require', 'exports', 'module', code)((name: string) => { assert.ok(name in dependencies, name); return dependencies[name] }, module.exports, module)
    return module.exports
  }
  const { useSessions } = load('store.ts')
  dependencies['./store'] = { useSessions }
  useSessions.setState({ notificationScope: scope, sessions: ['one', 'two'].map(id => ({ id, title: id, status: 'idle', cwd: '/workspace', updatedAt: '' })) })
  const { SessionNotifications } = load('SessionNotifications.tsx')
  let path = ''
  function Location() { path = router.useLocation().pathname; return null }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    assert.equal(listeners.size, 0)
    dom.close()
  })
  await React.act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(router.MemoryRouter, null,
    React.createElement(Location), React.createElement(SessionNotifications)))))
  assert.equal(listeners.size, 1)
  const state = async (sessionId: string, status: string) => React.act(async () => handlers.onSessionState({ sessionId, state: { status }, eventSeq: 1, finish: false }))
  await state('one', 'running')
  await state('one', 'idle')
  await state('one', 'idle')
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].kind, 'success')
  assert.equal(native.length, 1)
  assert.equal(useSessions.getState().attention.one.kind, 'success')
  await React.act(async () => toasts[0].action.onClick())
  assert.equal(path, '/sessions/one')
  assert.equal(useSessions.getState().attention.one, undefined)
  assert.equal(dismissed[0].id, native[0].id)

  focused = true
  const beforeActive = { toasts: toasts.length, native: native.length }
  await state('one', 'running')
  await state('one', 'idle')
  assert.equal(toasts.length, beforeActive.toasts, 'a visible active conversation needs no completion toast')
  assert.equal(native.length, beforeActive.native)
  assert.equal(useSessions.getState().attention.one, undefined, 'active conversation completion is read')

  await state('two', 'running')
  await state('two', 'idle')
  assert.equal(toasts.length, beforeActive.toasts + 1, 'another conversation still notifies in a focused app')
  assert.equal(useSessions.getState().attention.two.kind, 'success', 'another conversation keeps its unread marker')

  for (const hidden of [false, true]) {
    focused = hidden
    visibility = hidden ? 'hidden' : 'visible'
    const count = toasts.length
    await state('one', 'running')
    await state('one', 'idle')
    assert.equal(toasts.length, count + 1, 'the selected conversation still notifies while the app is in background')
    assert.equal(useSessions.getState().attention.one.kind, 'success')
    const id = toasts.at(-1).id
    focused = true
    visibility = 'visible'
    await React.act(async () => window.dispatchEvent(new window.Event('focus')))
    assert.equal(useSessions.getState().attention.one, undefined)
    assert.ok(closed.includes(id), 'returning to the visible conversation clears its completion toast')
  }

  let question: any
  await React.act(async () => { question = handlers.onQuestion({ sessionId: 'one', requestId: 'q', questions: [] }) })
  assert.equal(toasts.at(-1).kind, 'warning', 'requests must still notify in the active conversation')
  assert.equal(toasts.at(-1).action, undefined, 'the current conversation needs no View conversation button')
  await React.act(async () => useSessions.getState().answerQuestion('one', []))
  await question
  await state('one', 'error')
  assert.equal(toasts.at(-1).kind, 'error', 'errors must still notify in the active conversation')
  assert.equal(toasts.at(-1).action, undefined)

  let permission: any
  await React.act(async () => { permission = handlers.onPermission({ sessionId: 'two', toolCall: { toolCallId: 't' }, options: [] }) })
  assert.equal(toasts.at(-1).kind, 'warning')
  assert.equal(toasts.at(-1).duration, Infinity)
  const requestId = toasts.at(-1).id
  await React.act(async () => useSessions.getState().answer('two', 'allow'))
  await permission
  assert.ok(closed.includes(requestId))
  assert.ok(dismissed.some(item => item.id === requestId))
  assert.equal(useSessions.getState().attention.two, undefined)

  await state('two', 'error')
  assert.equal(toasts.at(-1).kind, 'error')
  const errorNotice = native.at(-1)
  await React.act(async () => listeners.forEach(listener => listener(errorNotice)))
  assert.equal(path, '/sessions/two')
  const successes = toasts.filter(item => item.kind === 'success').length
  await state('one', 'running')
  await state('one', 'interrupted')
  assert.equal(toasts.filter(item => item.kind === 'success').length, successes)

  await React.act(async () => useAuth.setState({ account: { id: 'bob', server: { url: scope.serverUrl } } }))
  await React.act(async () => listeners.forEach(listener => listener(native[0])))
  assert.equal(path, '/sessions/two', 'old account notification cannot navigate in the new account')
  await state('one', 'running')
  await state('one', 'idle')
  assert.equal(toasts.filter(item => item.kind === 'success').length, successes, 'queued notices are checked against the current account')
})

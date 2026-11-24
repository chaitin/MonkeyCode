/**
 * [INPUT]: 依赖真实会话状态、通知组件和受控宿主及审批。
 * [OUTPUT]: 验证准备阶段不报完成、设置开关不重播已展示提醒；覆盖新提醒的单次延后展示、未读保留，以及关闭设置时已读或失效的系统通知回收。
 * [POS]: 会话通知生命周期回归；同时核对前后台错误摘要与会话归属。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { hasPendingStyleChoice, sessionBadgeStatus, sessionDisplayStatus } from '../src/features/sessions/session-status.ts'
import * as errors from '../src/shared/errors.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

test('header retains complete request, execution, completion and error status', () => {
  assert.equal(sessionDisplayStatus('running', false, false), 'running')
  assert.equal(sessionDisplayStatus('running', true, false), 'awaitingApproval')
  assert.equal(sessionDisplayStatus('running', false, true), 'awaitingInput')
  assert.equal(sessionDisplayStatus('error', false, false), 'error')
  assert.equal(sessionDisplayStatus('interrupted', false, false), 'interrupted')
  assert.equal(sessionDisplayStatus('idle', false, false, { kind: 'success' } as any), 'success')
  assert.equal(sessionDisplayStatus('idle', false, false, { kind: 'error' } as any), 'error')
  assert.equal(sessionDisplayStatus('idle', false, false), null)
})

test('a pending style gate is user input rather than ordinary execution', () => {
  assert.equal(hasPendingStyleChoice({ style: { name: 'mcp__monkeyai-canvas__design_await_style_choice', status: 'in_progress' } }), true)
  assert.equal(hasPendingStyleChoice({ create: { name: 'mcp__monkeyai-canvas__canvas_create_html', status: 'pending' } }), true)
  assert.equal(hasPendingStyleChoice({ selection: { name: 'mcp__monkeyai-canvas__canvas_get_selection', status: 'in_progress' } }, true), true)
  assert.equal(hasPendingStyleChoice({ selection: { name: 'mcp__monkeyai-canvas__canvas_get_selection', status: 'in_progress' } }), false, 'ordinary selection reads are not style gates')
  assert.equal(hasPendingStyleChoice({ style: { name: 'mcp__monkeyai-canvas__design_await_style_choice', status: 'completed' } }), false)
  assert.equal(sessionBadgeStatus('running', false, hasPendingStyleChoice({ style: { name: 'design_await_style_choice', status: 'in_progress' } })), 'awaitingInput')
})

test('sidebar shows execution, pending requests and unread errors or completion', () => {
  assert.equal(sessionBadgeStatus('interrupted', false, false), null, 'a session interrupted before this launch has nothing new to show')
  assert.equal(sessionBadgeStatus('error', false, false), null)
  assert.equal(sessionBadgeStatus('interrupted', false, false, { kind: 'interrupted' } as any), null, 'interruption never asks for attention in the sidebar')
  assert.equal(sessionBadgeStatus('error', false, false, { kind: 'error' } as any), 'error')
  assert.equal(sessionBadgeStatus('idle', false, false, { kind: 'success' } as any), 'success')
  assert.equal(sessionBadgeStatus('interrupted', true, false, { kind: 'interrupted' } as any), 'awaitingApproval', 'requests outrank everything')
  assert.equal(sessionBadgeStatus('running', false, true), 'awaitingInput')
  assert.equal(sessionBadgeStatus('running', false, false), 'running')
  assert.equal(sessionBadgeStatus('idle', true, false, undefined, { agentsRunning: true }), 'awaitingApproval')
  assert.equal(sessionBadgeStatus('running', false, false, { kind: 'success' } as any), 'running')
  assert.equal(sessionBadgeStatus('idle', false, false), null)
  assert.equal(sessionBadgeStatus('idle', false, false, undefined, { agentsRunning: true }), 'backgroundAgents', 'background agents keep the execution indicator visible')
  assert.equal(sessionBadgeStatus('idle', false, false, { kind: 'error' } as any, { agentsRunning: true }), 'error', 'a settled failure outranks sub-agents still at work')
  assert.equal(sessionBadgeStatus('idle', false, false, { kind: 'interrupted' } as any, { agentsRunning: true }), 'backgroundAgents')
  assert.equal(sessionBadgeStatus('idle', false, false, { kind: 'success' } as any, { agentsRunning: true }), 'backgroundAgents', 'background execution postpones completion')
  assert.equal(sessionBadgeStatus('running', false, false, { kind: 'error' } as any), 'running', 'retrying replaces old failure reminders with execution')
})

test('real notification lifecycle deduplicates toasts, navigates, acknowledges unread status and cleans resolved requests', { timeout: UI_TEST_TIMEOUT }, async t => {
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
    '@/entities/account/store': { useAuth },
    '@/shared/errors': errors,
    '@/features/settings/store': { useSettings: { getState: () => ({ reset() {} }) } },
    '@/services/acp': { setHandlers: (value: any) => { handlers = value }, methods: {}, connect: async () => {}, disconnect() {} },
    sonner: { toast: { ...Object.fromEntries(['success', 'warning', 'error'].map(kind => [kind, (title: string, options: any) => toasts.push({ kind, title, ...options })])), dismiss: (id: string) => closed.push(id) } },
  }
  // store 的相对模块按源码加载；SessionNotifications 里的 './store' 命中同一个缓存实例
  const loader = createSourceLoader(dependencies)
  const load = (name: string) => loader.load(loader.source('features/sessions/' + name))
  const { useSessions } = load('store.ts')
  useSessions.setState({ notificationScope: scope, sessions: ['one', 'two'].map(id => ({ id, title: id, status: 'idle', cwd: '/workspace', updatedAt: '' })) })
  const { SessionNotifications } = load('SessionNotifications.tsx')
  let path = ''
  let navigate: ReturnType<typeof router.useNavigate>
  function Location() { path = router.useLocation().pathname; navigate = router.useNavigate(); return null }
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
  let eventSeq = 0
  const state = async (sessionId: string, status: string, lastError?: string) => React.act(async () => handlers.onSessionState({ sessionId, state: { status, lastError }, eventSeq: ++eventSeq, finish: status === 'idle' }))
  // 冷会话先公布提交占位，激活后同步 goal:null；切换页面不能让这次同步冒充完成。
  const { emptyView } = load('transcript.ts')
  useSessions.setState({ views: { one: { ...emptyView('one', '/workspace'), status: 'idle' } } })
  focused = true
  await React.act(async () => navigate('/sessions/one'))
  await React.act(async () => handlers.onSessionState({ sessionId: 'one', state: {}, eventSeq: ++eventSeq, finish: false,
    queue: { paused: false, submittingId: 'input', preparing: true, inputStage: 'session', messages: [{ id: 'input', text: '继续', attachments: [] }] },
  }))
  await React.act(async () => navigate('/sessions/two'))
  await React.act(async () => handlers.onSessionState({ sessionId: 'one', state: { goal: null, goalModeAvailable: true }, eventSeq: ++eventSeq, finish: false }))
  assert.equal(toasts.length, 0, '启动成功后，后台会话仍在准备，不能弹完成提示')
  assert.equal(native.length, 0, '启动成功不能发送系统完成通知')
  assert.equal(useSessions.getState().attention.one, undefined, '侧栏不能留下虚假的完成标记')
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

  // 已展示的完成提醒不能因设置开关重播；收起浮层不等于读过后台会话。
  const completed = toasts.at(-1)
  const beforeSettings = { toasts: toasts.length, native: native.length }
  for (let cycle = 0; cycle < 2; cycle++) {
    await React.act(async () => navigate('/sessions/one?settings=general'))
    assert.ok(closed.includes(completed.id), 'opening settings hides the existing completion toast')
    assert.equal(useSessions.getState().attention.two.id, completed.id, 'hiding the toast keeps the background result unread')
    await React.act(async () => navigate('/sessions/one'))
    assert.equal(toasts.length, beforeSettings.toasts, 'closing settings must not replay a completion already shown')
    assert.equal(native.length, beforeSettings.native, 'settings toggles must not resend native notifications')
    assert.equal(useSessions.getState().attention.two.id, completed.id, 'closing settings does not read another conversation')
  }

  for (const hidden of [false, true]) {
    focused = hidden
    visibility = hidden ? 'hidden' : 'visible'
    const count: number = toasts.length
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
  const beforeQuestion = { toasts: toasts.length, native: native.length }
  await React.act(async () => { question = handlers.onQuestion({ sessionId: 'one', requestId: 'q', questions: [] }) })
  assert.equal(toasts.length, beforeQuestion.toasts, 'the visible conversation shows its question inline, no toast')
  assert.equal(native.length, beforeQuestion.native)
  assert.equal(useSessions.getState().attention.one.kind, 'request', 'the pending question keeps its attention marker')
  await React.act(async () => useSessions.getState().answerQuestion('one', []))
  await question
  assert.equal(useSessions.getState().attention.one, undefined, 'answering clears the marker')

  // 正在查看时到达的提问没有提醒；窗口随后收进托盘，要补发一次系统通知，回到前台后仍保留未回答的标记
  let hiddenQuestion: any
  const beforeHidden = { toasts: toasts.length, native: native.length }
  await React.act(async () => { hiddenQuestion = handlers.onQuestion({ sessionId: 'one', requestId: 'q-hidden', questions: [] }) })
  assert.equal(native.length, beforeHidden.native, 'still viewing: no notification yet')
  focused = false
  visibility = 'hidden'
  await React.act(async () => document.dispatchEvent(new window.Event('visibilitychange')))
  assert.equal(native.length, beforeHidden.native + 1, 'hiding the window announces the pending question')
  assert.equal(native.at(-1).kind, 'request')
  assert.equal(toasts.length, beforeHidden.toasts + 1)
  await React.act(async () => window.dispatchEvent(new window.Event('blur')))
  assert.equal(native.length, beforeHidden.native + 1, 'announced only once')
  focused = true
  visibility = 'visible'
  await React.act(async () => window.dispatchEvent(new window.Event('focus')))
  assert.equal(useSessions.getState().attention.one.kind, 'request', 'returning keeps the unanswered request')
  await React.act(async () => useSessions.getState().answerQuestion('one', []))
  await hiddenQuestion
  assert.equal(useSessions.getState().attention.one, undefined)
  assert.ok(dismissed.some(item => item.id === native.at(-1).id), 'answering dismisses the native notification')
  const description = () => {
    const content = document.createElement('div')
    content.innerHTML = renderToStaticMarkup(toasts.at(-1).description)
    return content
  }
  const unknown = 'unrecognized diagnostic\n' + 'stack frame\n'.repeat(30).trimEnd()
  await state('one', 'error', unknown)
  assert.equal(toasts.at(-1).kind, 'error', 'errors must still notify in the active conversation')
  assert.equal(toasts.at(-1).title, 'notifications.error')
  assert.equal(description().querySelector('.session-toast-reason')?.textContent, unknown)
  assert.equal(description().querySelector('.session-toast-session'), null)
  assert.equal(toasts.at(-1).action, undefined)

  let permission: any
  await React.act(async () => { permission = handlers.onPermission({ sessionId: 'two', toolCall: { toolCallId: 't' }, options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }] }) })
  assert.equal(toasts.at(-1).kind, 'warning')
  assert.equal(toasts.at(-1).duration, Infinity)
  const requestId = toasts.at(-1).id
  await React.act(async () => useSessions.getState().answer('two', 'allow'))
  await permission
  assert.ok(closed.includes(requestId))
  assert.ok(dismissed.some(item => item.id === requestId))
  assert.equal(useSessions.getState().attention.two, undefined)

  await state('two', 'error', 'provider retry limit reached after 5 retries: Post "http://example.test/v1/messages": read tcp 127.0.0.1:1234->127.0.0.1:8080: wsarecv: An existing connection was forcibly closed by the remote host.')
  assert.equal(toasts.at(-1).kind, 'error')
  assert.equal(toasts.at(-1).title, 'notifications.error')
  assert.equal(description().querySelector('.session-toast-reason')?.textContent, 'errors.modelConnectionReset')
  assert.equal(description().querySelector('.session-toast-session')?.textContent, 'two')
  assert.equal(toasts.at(-1).action.label, 'notifications.open')
  const errorNotice = native.at(-1)
  assert.equal(path, '/sessions/one')
  await React.act(async () => toasts.at(-1).action.onClick())
  assert.equal(path, '/sessions/two', '查看会话直接跳到发出错误通知的会话')
  await React.act(async () => navigate('/sessions/one'))
  await React.act(async () => listeners.forEach(listener => listener(errorNotice)))
  assert.equal(path, '/sessions/two')
  // 设置遮挡了会话；窗口有焦点也不能把尚未看到的结果标成已读。
  for (const result of ['idle', 'error']) {
    await React.act(async () => navigate('/sessions/one?settings=general'))
    const previous: { toasts: number; native: number } = { toasts: toasts.length, native: native.length }
    await state('one', 'running')
    await state('one', result)
    assert.equal(useSessions.getState().attention.one?.kind, result === 'idle' ? 'success' : 'error', 'settings-covered result stays unread')
    if (result === 'idle') {
      assert.equal(toasts.length, previous.toasts, 'completion waits until settings close')
      assert.equal(native.length, previous.native + 1, 'the hidden conversation still notifies the host')
    }
    const coveredNotice = native.at(-1)
    await React.act(async () => window.dispatchEvent(new window.Event('focus')))
    assert.ok(useSessions.getState().attention.one, 'focusing settings does not acknowledge the result')
    await React.act(async () => navigate('/sessions/one'))
    assert.equal(useSessions.getState().attention.one, undefined, 'closing settings reveals and acknowledges the current conversation')
    assert.ok(dismissed.some(item => item.id === coveredNotice.id), 'revealing the completed conversation also dismisses its native notification')
  }
  // 设置期间完成的后台会话仍要提醒，但只延后展示最新一轮且只展示一次。
  await React.act(async () => navigate('/sessions/two?settings=general'))
  const beforeDeferred = { toasts: toasts.length, native: native.length }
  for (let turn = 0; turn < 2; turn++) {
    await state('one', 'running')
    await state('one', 'idle')
  }
  assert.equal(toasts.length, beforeDeferred.toasts, 'new completion toasts wait while settings are open')
  assert.equal(native.length, beforeDeferred.native + 2, 'each new completion still notifies the host immediately')
  assert.ok(dismissed.some(item => item.id === native.at(-2).id), 'a newer completion retires the previous deferred notification')
  const deferred = native.at(-1)
  await React.act(async () => navigate('/sessions/two?settings=appearance'))
  assert.equal(toasts.length, beforeDeferred.toasts, 'switching settings sections does not show the held completion')
  await React.act(async () => navigate('/sessions/two'))
  assert.equal(toasts.length, beforeDeferred.toasts + 1, 'closing settings shows the latest deferred completion once')
  assert.equal(toasts.at(-1).id, deferred.id)
  assert.equal(native.length, beforeDeferred.native + 2, 'showing the deferred toast does not resend its native notification')
  for (let cycle = 0; cycle < 2; cycle++) {
    await React.act(async () => navigate('/sessions/two?settings=general'))
    await React.act(async () => navigate('/sessions/two'))
    assert.equal(toasts.length, beforeDeferred.toasts + 1, 'a displayed deferred completion must not be held again')
    assert.equal(useSessions.getState().attention.one.id, deferred.id, 'the deferred result stays unread until its conversation is viewed')
  }
  await React.act(async () => navigate('/sessions/one'))
  assert.ok(dismissed.some(item => item.id === deferred.id), 'viewing the conversation retires the native notification even after settings hid its toast')

  // 关闭设置与提醒失效发生在同一批更新时，不能丢失系统通知的回收记录。
  for (const invalidation of ['read', 'running', 'account']) {
    await React.act(async () => navigate('/sessions/two?settings=general'))
    await state('one', 'running')
    await state('one', 'idle')
    const stale = native.at(-1)
    const toastCount: number = toasts.length
    await React.act(async () => {
      if (invalidation === 'read') useSessions.getState().acknowledge('one')
      else if (invalidation === 'running') handlers.onSessionState({ sessionId: 'one', state: { status: 'running' }, eventSeq: ++eventSeq, finish: false })
      else useAuth.setState({ account: { id: 'bob', server: { url: scope.serverUrl } } })
      await navigate('/sessions/two')
    })
    assert.equal(toasts.length, toastCount, `${invalidation}: a stale held completion must not appear when settings close`)
    assert.ok(dismissed.some(item => item.id === stale.id), `${invalidation}: closing settings must retire the stale native notification`)
    if (invalidation === 'account') {
      await React.act(async () => {
        useSessions.getState().acknowledge('one')
        useAuth.setState({ account: { id: scope.accountId, server: { url: scope.serverUrl } } })
      })
    }
  }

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

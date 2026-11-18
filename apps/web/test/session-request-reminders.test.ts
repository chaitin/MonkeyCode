/**
 * [INPUT]: 依赖真实通知组件、会话交互状态、转录组件与可控路由、窗口可见性和滚动环境。
 * [OUTPUT]: 验证前后台提醒去重、返回撤下而非回答、后续问题、设置遮挡及取消清理，历史轻提示只在点击后定位。
 * [POS]: 待回答提醒适配的独立回归，不连接真实账号或模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'
import * as errors from '../src/shared/errors.ts'
import type { SessionView } from '../src/features/sessions/types.ts'

test('待回答只提醒一次，进入或返回会话撤下提示但不代替回答', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { createRoot } = await import('react-dom/client')
  const router = await import('react-router')
  const { create } = require('zustand')
  let focused = true
  let visibility = 'visible'
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => focused })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  const scope = { accountId: 'alice', serverUrl: 'https://example.test' }
  const useAuth = create(() => ({ account: { id: scope.accountId, server: { url: scope.serverUrl } } }))
  const native: any[] = [], dismissed: string[] = [], toasts: any[] = [], closed: string[] = []
  let handlers: any
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'react-router': router,
    '@/services/host': { host: {
      showSessionNotification: async (value: any) => { native.push(value); return true },
      dismissSessionNotification: async (value: any) => { dismissed.push(value.id) },
    } },
    '@/entities/account/store': { useAuth },
    '@/shared/errors': errors,
    '@/features/settings/store': { useSettings: { getState: () => ({ reset() {} }) } },
    '@/services/acp': { setHandlers: (value: any) => { handlers = value }, methods: {}, connect: async () => {}, disconnect() {} },
    sonner: { toast: {
      ...Object.fromEntries(['success', 'warning', 'error'].map(kind => [kind, (title: string, options: any) => toasts.push({ kind, title, ...options })])),
      dismiss: (id: string) => closed.push(id),
    } },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  useSessions.setState({ notificationScope: scope, sessions: ['one', 'two'].map(id => ({ id, title: id, status: 'idle', cwd: '/workspace', updatedAt: '' })) })
  const { SessionNotifications } = loader.load(loader.source('features/sessions/SessionNotifications.tsx'))
  let navigate!: ReturnType<typeof router.useNavigate>
  let pathname = ''
  function Location() { navigate = router.useNavigate(); pathname = router.useLocation().pathname; return null }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(React.StrictMode, null,
    React.createElement(router.MemoryRouter, { initialEntries: ['/sessions/one'] },
      React.createElement(Location), React.createElement(SessionNotifications)))))
  const go = async (path: string) => React.act(async () => navigate(path))
  const question = async (requestId: string) => React.act(async () => {
    void handlers.onQuestion({ sessionId: 'one', requestId, questions: [] })
  })
  const cancel = async (requestId: string) => React.act(async () => handlers.onRequestCancelled({ sessionId: 'one', requestId }))
  const foreground = async () => {
    focused = true
    visibility = 'visible'
    await React.act(async () => window.dispatchEvent(new window.Event('focus')))
  }
  const background = async () => {
    focused = false
    visibility = 'hidden'
    await React.act(async () => {
      window.dispatchEvent(new window.Event('blur'))
      document.dispatchEvent(new window.Event('visibilitychange'))
    })
  }

  await question('foreground')
  assert.equal(toasts.length, 0, '用户正在查看会话时，题卡本身就是回答入口')
  assert.equal(native.length, 0)
  assert.equal(useSessions.getState().attention.one.kind, 'request')
  await background()
  assert.equal(toasts.length, 1)
  assert.equal(native.length, 1, '前台收到后再切后台，只补发一次')
  const firstId = native[0].id
  await foreground()
  assert.ok(closed.includes(firstId), '返回前台立即撤下之前的待回答弹条')
  assert.ok(dismissed.includes(firstId), '系统提醒同步撤下')
  assert.equal(useSessions.getState().views.one.question.requestId, 'foreground')
  assert.equal(useSessions.getState().attention.one.kind, 'request', '查看不代表已经回答')
  await background()
  await foreground()
  assert.equal(toasts.length, 1, '同一个问题不能因反复切换窗口而重弹')
  assert.equal(native.length, 1)
  await React.act(async () => useSessions.setState({ notifications: [useSessions.getState().attention.one] }))
  assert.equal(toasts.length, 1, '重复通知投递也不重新展示')
  await cancel('foreground')
  assert.equal(useSessions.getState().attention.one, undefined)

  await question('leave-before-notified')
  const beforeLeave = toasts.length
  await go('/sessions/two')
  assert.equal(toasts.length, beforeLeave + 1, '离开尚未处理的前台问题时补发提醒')
  assert.equal(toasts.at(-1).action.label, 'notifications.answer')
  assert.equal(pathname, '/sessions/two', '提醒不能擅自切换用户正在操作的会话')
  const leaveId = toasts.at(-1).id
  await go('/sessions/one')
  assert.ok(closed.includes(leaveId), '直接进入目标会话也会撤下提醒')
  assert.ok(dismissed.includes(leaveId))
  assert.equal(useSessions.getState().attention.one.kind, 'request')
  await cancel('leave-before-notified')

  await go('/sessions/two')
  await question('background-next')
  const nextId = toasts.at(-1).id
  assert.notEqual(nextId, leaveId, '新问题使用独立通知')
  await React.act(async () => toasts.at(-1).action.onClick())
  assert.equal(pathname, '/sessions/one')
  assert.equal(useSessions.getState().views.one.question.requestId, 'background-next', '点击前往回答不能提交答案')
  assert.ok(closed.includes(nextId))
  await React.act(async () => useSessions.getState().answerQuestion('one', []))
  assert.equal(useSessions.getState().attention.one, undefined)
  assert.equal(useSessions.getState().views.one.question, null)

  await go('/sessions/one?settings=general')
  const beforeSettings = toasts.length
  await question('covered')
  assert.equal(toasts.length, beforeSettings + 1, '设置遮挡会话时不能当成看到了题卡')
  const coveredId = toasts.at(-1).id
  await foreground()
  assert.ok(!closed.includes(coveredId), '只聚焦设置不能撤下问题提醒')
  await go('/sessions/one')
  assert.ok(closed.includes(coveredId), '关闭设置后才撤下提醒')
  assert.equal(useSessions.getState().attention.one.kind, 'request')
  await cancel('covered')

  await go('/sessions/one/media-projects/project')
  await question('editor')
  const editorId = toasts.at(-1).id
  await foreground()
  assert.ok(!closed.includes(editorId), '媒体编辑页不是可回答的会话正文')
  await cancel('editor')
  assert.ok(closed.includes(editorId), '撤销问题立即撤下提醒')
  assert.ok(dismissed.includes(editorId))

  const beforeCancelled = toasts.length
  await React.act(async () => {
    void handlers.onQuestion({ sessionId: 'one', requestId: 'cancelled-in-batch', questions: [] })
    handlers.onRequestCancelled({ sessionId: 'one', requestId: 'cancelled-in-batch' })
  })
  assert.equal(toasts.length, beforeCancelled, '同次更新中已取消的问题不能留下失效提醒')
  assert.equal(useSessions.getState().attention.one, undefined)
})

test('翻看历史时显示待回答轻提示，点击才定位且保留普通回到最新入口', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { create } = createRequire(import.meta.url)('zustand')
  let isAtBottom = false
  const scrolls: string[] = [], latest: string[] = []
  const useSessions = create(() => ({
    views: {} as Record<string, SessionView>,
    showLatest: async (id: string) => { latest.push(id) },
  }))
  const context = { scrollRef: { current: null }, state: {}, isAtBottom: false, scrollToBottom: async (animation: string) => { scrolls.push(animation) } }
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': {
      StickToBottom: Object.assign(Passthrough, { Content: Passthrough }),
      useStickToBottomContext: () => ({ ...context, isAtBottom }),
    },
    './store': { useSessions },
    './AssistantMessage': { AssistantMessage: () => null },
    './ConversationSearch': { ConversationSearch: () => null },
    './InteractionCards': { PermissionCard: () => null, QuestionCard: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const question = { requestId: 'q', questions: [], resolve() {} }
  const render = async (patch: Partial<SessionView> = {}, questionShownElsewhere = false) => {
    const view = { ...emptyView('s', '/workspace'), initializing: true, question, ...patch }
    await React.act(async () => {
      useSessions.setState({ views: { s: view } })
      root.render(React.createElement(TranscriptView, { view, questionShownElsewhere, onOpenFile() {} }))
    })
  }
  const button = () => container.querySelector<HTMLButtonElement>('.chat-latest button')
  await render()
  assert.equal(button()?.textContent, 'session.pendingQuestion')
  assert.deepEqual(scrolls, [], '新问题不能把正在阅读历史的用户拉到底部')
  await React.act(async () => button()!.click())
  assert.deepEqual(scrolls, ['smooth'])
  assert.deepEqual(latest, [], '已在最新区间时无需重新加载历史')

  isAtBottom = true
  await render()
  assert.equal(button(), null, '已经能回答时不再显示轻提示')
  await render({ newerCursor: 'latest-page' })
  assert.equal(button()?.textContent, 'session.pendingQuestion', '历史页底部不等于最新问题所在位置')
  await React.act(async () => button()!.click())
  assert.deepEqual(latest, ['s'])

  isAtBottom = false
  await render({ question: null })
  assert.equal(button()?.textContent, '')
  assert.equal(button()?.getAttribute('aria-label'), 'session.latest', '没有问题时仍是原来的圆形向下箭头')
  await render({ ask: { id: 'approval' } as any })
  assert.equal(button()?.textContent, 'session.pendingApproval')
  await render({}, true)
  assert.equal(button()?.getAttribute('aria-label'), 'session.latest', '页面另有回答入口时不重复展示轻提示')
  window.matchMedia = (() => ({ matches: true })) as any
  await render()
  await React.act(async () => button()!.click())
  assert.equal(scrolls.at(-1), 'instant', '减少动态效果偏好下直接定位')
})

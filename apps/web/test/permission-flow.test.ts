/**
 * [INPUT]: 依赖真实转录、审批卡、交互协调器与隔离 DOM、可控提交回执。
 * [OUTPUT]: 验证会话信任和单次决定分开，十语切换保留在途决定与回执错误，重试沿用原答案和受理 ID。
 * [POS]: 会话审批从点击到持久回答的接线回归，不调用真实引擎。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import * as React from 'react'
import type { InteractionAnswerRequest } from '@monkeyai/protocol'
import type { i18n as I18n } from 'i18next'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { createInteractions } from '../src/features/sessions/interactions.ts'
import { emptyView } from '../src/features/sessions/transcript.ts'
import type { SessionView } from '../src/features/sessions/types'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

async function fixture(t: TestContext, submit: (request: InteractionAnswerRequest) => Promise<void> = async () => {}, locale?: I18n) {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const { create } = createRequire(import.meta.url)('zustand')
  const useSessions = create(() => ({ ready: true, views: { s: emptyView('s', '/work') } }))
  const patchView = (id: string, change: (view: SessionView) => SessionView) => useSessions.setState((state: { views: Record<string, SessionView> }) => ({ views: { ...state.views, [id]: change(state.views[id]!) } }))
  const notices: unknown[] = [], modes: string[] = [], requests: InteractionAnswerRequest[] = []
  const interactions = createInteractions({
    views: () => useSessions.getState().views, ensureView() {}, patchView,
    setStatus: (id, status) => patchView(id, view => ({ ...view, status })), syncRequest() {}, nextId: () => randomUUID(),
    submitAnswer: request => { requests.push(request); return submit(request) }, failed: error => notices.push(error),
  })
  useSessions.setState({ answer: interactions.answer, answerQuestion: interactions.answerQuestion, dismissQuestion: interactions.dismissQuestion, setMode: async (_id: string, mode: string) => { modes.push(mode) } })
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    ...(locale ? {} : { 'react-i18next': fakeTranslation() }), '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true }) },
    './store': { useSessions }, './AssistantMessage': { AssistantMessage: () => null },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx')) as typeof import('../src/features/sessions/TranscriptView')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  function Conversation() {
    const view = useSessions((state: { views: Record<string, SessionView> }) => state.views.s)
    return React.createElement(TranscriptView, { view, onOpenFile() {} })
  }
  t.after(async () => { await React.act(async () => { root.unmount(); interactions.cancelAll('s', true) }); container.remove(); dom.close() })
  await React.act(async () => {
    root.render(React.createElement(Conversation))
    void interactions.onPermission({ sessionId: 's', toolCall: { toolCallId: 'command', name: 'Bash', rawInput: { description: '检查本地服务器', command: 'curl localhost' } }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }], _meta: { requestId: 'permission', interactionVersion: randomUUID(), answerMethod: '_monkeyai/session/interaction/answer' } })
  })
  const button = (key: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === key)!
  return { container, button, notices, modes, requests, useSessions, patchView }
}

test('unrelated configuration waits do not block approval decisions; disconnection still does', async t => {
  const f = await fixture(t)
  await React.act(async () => f.patchView('s', view => ({ ...view, configuring: true })))
  assert.equal(f.button('session.allow').disabled, false)
  assert.equal(f.button('session.reject').disabled, false)
  assert.equal(f.container.querySelectorAll('.permission-actions button').length, 2, '本次决定与会话权限设置分组')
  const trust = f.container.querySelector<HTMLButtonElement>('.permission-trust')!
  assert.equal(trust.disabled, false)
  assert.equal(trust.closest('.permission-actions'), null)
  await React.act(async () => { trust.click(); trust.click() })
  assert.deepEqual(f.modes, ['bypassPermissions'])
  assert.equal(document.querySelector('[role=menu]'), null, '直接授权不打开二次选择菜单')
  assert.equal(f.requests.length, 0, '会话授权不伪装成单次回答')
  await React.act(async () => f.useSessions.setState({ ready: false }))
  for (const key of ['session.allow', 'session.reject']) assert.equal(f.button(key).disabled, true)
  assert.equal(trust.disabled, true)
  await React.act(async () => f.useSessions.setState({ ready: true }))
  await React.act(async () => f.button('session.reject').click())
  assert.deepEqual(f.requests[0]!.response, { outcome: { outcome: 'selected', optionId: 'reject' } })
})

test('a failed approval reports once in the card and retries the same durable answer', async t => {
  let attempt = 0, complete!: () => void
  const f = await fixture(t, async () => { if (++attempt === 1) throw new Error('回执未收到'); await new Promise<void>(resolve => { complete = resolve }) })
  await React.act(async () => { f.button('session.allow').click(); f.button('session.allow').click() })
  assert.equal(f.requests.length, 1)
  assert.match(f.container.querySelector('[role=alert]')?.textContent ?? '', /回执未收到/)
  assert.deepEqual(f.notices, [], '原位错误不能再弹第二次通知')
  await React.act(async () => f.button('session.allow').click())
  assert.equal(f.requests.length, 2)
  assert.equal(f.requests[0]!.answerId, f.requests[1]!.answerId)
  assert.deepEqual(f.requests[0]!.response, f.requests[1]!.response)
  assert.equal(f.button('session.reject').disabled, true)
  assert.equal(f.container.querySelector<HTMLButtonElement>('.permission-trust')!.disabled, true)
  await React.act(async () => complete())
  assert.equal(f.container.querySelector('[data-interaction=approval]'), null)
  assert.deepEqual(f.notices, [])
})

test('拒绝提交期间和失败后切换十语，卡片保留请求，仅原决定可以重试', async t => {
  const locale = await initTestI18n(...DESKTOP_LOCALES.map(item => item.value))
  let fail!: (error: Error) => void, attempts = 0
  const f = await fixture(t, async () => {
    if (++attempts === 1) await new Promise<void>((_, reject) => { fail = reject })
  }, locale)
  const card = f.container.querySelector<HTMLElement>('[data-interaction=approval]')!
  const details = card.querySelector('details')!
  details.open = true
  const trust = card.querySelector<HTMLButtonElement>('.permission-trust')!
  const reject = f.button(locale.t('session.reject'))
  await React.act(async () => reject.click())
  await React.act(async () => { await locale.changeLanguage('ja-JP') })
  assert.equal(card.querySelector('[role=status]')?.textContent, '送信中…')
  assert.match(trust.getAttribute('aria-description') ?? '', /この会話で承認待ちのツール操作をすべて許可/)
  assert.match(trust.getAttribute('aria-description') ?? '', /毎回確認せずに/)
  assert.equal(trust.disabled, true)
  await React.act(async () => fail(new Error('device_offline')))
  for (const { value } of DESKTOP_LOCALES) {
    await React.act(async () => { await locale.changeLanguage(value) })
    assert.equal(card.querySelector('[role=alert]')?.textContent, locale.t('errors.codes.device_offline'))
    assert.equal(trust.getAttribute('aria-description'), locale.t('session.trustConversationHint'))
    assert.equal(f.button(locale.t('session.reject')), reject)
    assert.equal(card.querySelector('[data-permission-purpose]')?.textContent, '检查本地服务器')
    assert.equal(details.open, true)
  }
  await React.act(async () => f.button(locale.t('session.allow')).click())
  assert.equal(card.querySelector('[role=alert]')?.textContent, locale.t('session.retryPendingAnswer'))
  await React.act(async () => { await locale.changeLanguage('fr-FR') })
  assert.equal(card.querySelector('[role=alert]')?.textContent, locale.t('session.retryPendingAnswer'))
  assert.equal(f.requests.length, 1)
  await React.act(async () => reject.click())
  assert.equal(card.isConnected, false)
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.requests[0], f.requests[1])
  assert.deepEqual(f.requests[0]!.response, { outcome: { outcome: 'selected', optionId: 'reject' } })
  assert.deepEqual(f.modes, [])
  assert.deepEqual(f.notices, [])
})

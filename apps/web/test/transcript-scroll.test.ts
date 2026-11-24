/**
 * [INPUT]: 依赖真实会话 store、发送编排和转录组件，以及可控 ACP 及连接订阅、DOM 与贴底边界。
 * [OUTPUT]: 验证快速提交、历史加载、插队保持阅读位置、上传等待、导航替换与后台更新的滚动语义。
 * [POS]: 发送到转录的接线回归；浏览器几何由 transcript-scroll.browser.mjs 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { methods } from '@agentclientprotocol/sdk'
import type { SessionHistoryPage } from '@monkeyai/protocol'
import type { SessionView } from '../src/features/sessions/types.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

async function fixture(t: TestContext) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const scrolls: string[] = [], requests: string[] = []
  let stops = 0
  let read: () => Promise<SessionHistoryPage> = async () => ({
    session: { id: 's', cwd: '/w', mode: 'auto', status: 'running', createdAt: '', updatedAt: '' },
    messages: [{ id: 'latest', role: 'assistant', at: 1, parts: [{ type: 'text', text: 'Latest reply' }] }],
    toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 1,
  })
  let enqueue = async () => ({})
  const scrollRef: { current: HTMLElement | null } = { current: null }
  const Pass = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const Scroller = ({ children }: { children?: React.ReactNode }) => React.createElement('div', { ref: (element: HTMLElement | null) => { scrollRef.current = element } }, children)
  const scrollToBottom = async (mode: string) => { scrolls.push(mode); return true }
  const loader = createSourceLoader({
    '@/services/host': { host: {}, windowTarget: () => null },
    '@/services/acp': { methods, onConnection: () => () => {}, setHandlers() {}, disconnect() {}, connect: async () => ({ request: async (method: string, request: { id: string; text: string }) => {
      requests.push(method)
      if (method === '_monkeyai/session/messages') return read()
      const receipt = await enqueue()
      if (method === '_monkeyai/session/queue' && store.getState().views.s?.status !== 'running') {
        const view = store.getState().views.s!
        patch({ messages: [...view.messages, { id: 'accepted:' + request.id, queueMessageId: request.id, role: 'user', at: 2, parts: [{ type: 'text', text: request.text }] }] })
      }
      return receipt
    } }) },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': {
      StickToBottom: Object.assign(Scroller, { Content: Pass }),
      useStickToBottomContext: () => ({ scrollRef, isAtBottom: false, escapedFromLock: true, scrollToBottom, stopScroll: () => { stops++ } }),
    },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => null },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { useSessions: store } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts')) as typeof import('../src/features/sessions/transcript')
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx')) as typeof import('../src/features/sessions/TranscriptView')
  const patch = (changes: Partial<SessionView>) => store.setState(state => ({ views: { ...state.views, s: { ...state.views.s!, ...changes } } }))
  store.setState({ views: { s: { ...emptyView('s', '/w'), status: 'idle', messages: [{ id: 'old', role: 'user', at: 1, parts: [{ type: 'text', text: 'Old message' }] }] } } })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => { root.unmount(); store.getState().reset() })
    container.remove()
    dom.close()
  })
  function Page() {
    const view = store(state => state.views.s!)
    return React.createElement(TranscriptView, { view, onOpenFile() {} })
  }
  return {
    store, patch, dom, scrolls, requests, stops: () => stops,
    mount: () => React.act(async () => root.render(React.createElement(Page))),
    read: (next: typeof read) => { read = next }, enqueue: (next: typeof enqueue) => { enqueue = next },
  }
}

test('fast local sends retain one bottom request until a committed transcript consumes it', async t => {
  const f = await fixture(t)
  await f.store.getState().send('s', 'First message')
  assert.equal(f.store.getState().views.s!.submission, undefined, 'the transient submission has already disappeared')
  assert.equal(f.store.getState().views.s!.scrollTarget?.messageId, null)
  await f.mount()
  assert.deepEqual(f.scrolls, ['smooth'])
  assert.equal(f.store.getState().views.s!.scrollTarget, undefined)

  await React.act(async () => f.store.getState().send('s', 'Second message'))
  assert.deepEqual(f.scrolls, ['smooth', 'smooth'], 'consecutive sends each restore following')
  await React.act(async () => f.patch({ status: 'running', messages: [...f.store.getState().views.s!.messages, { id: 'reply', role: 'assistant', at: 2, parts: [{ type: 'text', text: 'Background reply' }] }] }))
  assert.equal(f.scrolls.length, 2, 'ordinary stream updates cannot override a later manual scroll')
  assert.equal(f.stops(), 0, 'sending must not unlock following to reveal the user row')
})

test('切换模型显示确认的前后名称，独立兼容提醒不留下空回复页脚', async t => {
  const f = await fixture(t)
  f.patch({ messages: [
    { id: 'answer', role: 'assistant', at: 1, endedAt: 2, parts: [{ type: 'text', text: '之前的回复' }] },
    { id: 'compat', role: 'assistant', at: 3, endedAt: 3, parts: [{ type: 'history_notice', text: '兼容提醒' }] },
  ], modelSwitches: [{ at: 4, from: 'DeepSeek', to: 'GLM 5.3 Flash' }] })
  await f.mount()
  const visible = () => [...document.querySelectorAll('[role="note"]')].map(el => el.textContent)
  assert.deepEqual(visible(), ['session.modelSwitched from=DeepSeek to=GLM 5.3 Flash'])
  assert.equal(document.querySelector('[data-message-id="compat"]'), null)
  assert.ok(document.querySelector('[data-message-id="answer"]'))
  await React.act(async () => f.patch({ newerCursor: 'more' }))
  assert.deepEqual(visible(), [], '尚未翻到切换发生的位置时，不提前显示提示')
})

test('queueing while running keeps the current history window and reading position', async t => {
  const f = await fixture(t)
  f.patch({ status: 'running', newerCursor: 'newer' })
  await f.mount()
  await React.act(async () => f.store.getState().send('s', '再看看'))
  assert.deepEqual(f.requests, ['_monkeyai/session/queue'])
  assert.equal(f.store.getState().views.s!.newerCursor, 'newer')
  assert.deepEqual(f.scrolls, [])
})

test('sending from an idle history window waits for latest before requesting bottom', async t => {
  const status = 'idle'
  const f = await fixture(t)
  f.patch({ status, newerCursor: 'newer' })
  let finish!: (page: SessionHistoryPage) => void
  f.read(() => new Promise(resolve => { finish = resolve }))
  await f.mount()
  let sending!: Promise<void>
  await React.act(async () => { sending = f.store.getState().send('s', 'New message'); await new Promise(resolve => setImmediate(resolve)) })
  assert.deepEqual(f.requests, ['_monkeyai/session/messages'])
  assert.deepEqual(f.scrolls, [])
  await React.act(async () => {
    finish({ session: { id: 's', cwd: '/w', mode: 'auto', status, createdAt: '', updatedAt: '' }, messages: [], toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 1 })
    await sending
  })
  assert.equal(f.store.getState().views.s!.newerCursor, null)
  assert.deepEqual(f.scrolls, ['smooth'])
  assert.equal(f.requests.at(-1), '_monkeyai/session/queue')
})

test('空闲发送立即跟随本地消息，迟到的回执不再滚动', async t => {
  const f = await fixture(t)
  let finish!: (value: object) => void
  f.enqueue(() => new Promise(resolve => { finish = resolve }))
  await f.mount()
  let sending!: Promise<void>
  await React.act(async () => { sending = f.store.getState().send('s', 'Slow message'); await new Promise(resolve => setImmediate(resolve)) })
  assert.ok(f.store.getState().views.s!.submission)
  assert.deepEqual(f.scrolls, ['smooth'])
  await React.act(async () => { finish({}); await sending })
  assert.deepEqual(f.scrolls, ['smooth'])
})

test('a new send supersedes pending outline navigation and honors reduced motion', async t => {
  const f = await fixture(t)
  const matchMedia = window.matchMedia
  window.matchMedia = query => ({ ...matchMedia(query), matches: true })
  await f.mount()
  await React.act(async () => f.store.getState().revealMessage('s', 'old', null))
  await React.act(async () => f.store.getState().send('s', 'Go to latest'))
  await f.dom.settle()
  assert.deepEqual(f.scrolls, ['instant'])
  assert.equal(f.stops(), 0, 'the two-frame outline callback must be cancelled')
})

test('a failed history read neither enqueues a message nor consumes a bottom request', async t => {
  const f = await fixture(t)
  f.patch({ newerCursor: 'newer' })
  f.read(async () => { throw new Error('History unavailable') })
  await assert.rejects(f.store.getState().send('s', 'Keep draft'), /History unavailable/)
  assert.deepEqual(f.requests, ['_monkeyai/session/messages'])
  assert.equal(f.store.getState().views.s!.scrollTarget, undefined)
})

/**
 * [INPUT]: 真实会话 store、搜索与转录组件，可控历史读取、正文/工具/跨页小结通知、键盘和 DOM。
 * [OUTPUT]: 验证全历史查找不改阅读区、显式选择后跳转、换词清高亮、引用居中及首末边界、用户与助手的选段和整条引用虚线闪两次及取消、按钮回车、取消与缓存边界。
 * [POS]: 当前对话搜索回归；不依赖运行时变更或浏览器原生查找。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { methods } from '@agentclientprotocol/sdk'
import type { SessionHistoryPage, SessionToolSummaryNotification, SessionMessageNotification, StoredMessage } from '@monkeyai/protocol'
import type { SessionView } from '../src/features/sessions/types.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const message = (id: string, text: string, at = 1, role: StoredMessage['role'] = 'user'): StoredMessage => ({ id, role, at, parts: [{ type: 'text', text }] })
const page = (messages: StoredMessage[], olderCursor: string | null = null, newerCursor: string | null = null): SessionHistoryPage => ({
  session: { id: 's', cwd: '/w', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' },
  messages, toolCalls: {}, olderCursor, newerCursor, eventSeq: 1,
})

async function fixture(t: TestContext) {
  const dom = createMarkdownDom()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createRoot } = await import('react-dom/client')
  const requests: Record<string, unknown>[] = []
  const scrolls: ScrollToOptions[] = []
  let stops = 0
  let handlers: { onMessage?: (notification: SessionMessageNotification) => void; onUpdate?: (notification: import('@agentclientprotocol/sdk').SessionNotification) => void; onToolSummary?: (notification: SessionToolSummaryNotification) => void } = {}
  let read = async (_params: Record<string, unknown>): Promise<SessionHistoryPage> => page([message('latest', 'Currently reading', 100)])
  const scrollRef: { current: HTMLElement | null } = { current: null }
  const Scroller = ({ children }: { children?: React.ReactNode }) => React.createElement('div', {
    ref: (element: HTMLElement | null) => {
      scrollRef.current = element
      if (element) element.scrollTo = (options?: ScrollToOptions | number, top?: number) => { scrolls.push(typeof options === 'number' ? { left: options, top } : options ?? {}) }
    },
  }, children)
  const Pass = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  window.HTMLElement.prototype.scrollIntoView = () => {}
  const loader = createSourceLoader({
    '@/services/host': { host: {}, windowTarget: () => null },
    '@/services/acp': { methods, onConnection: () => () => {}, setHandlers(value: typeof handlers) { handlers = value }, disconnect() {}, connect: async () => ({ request: async (_method: string, params: Record<string, unknown>) => {
      requests.push(params)
      return read(params)
    } }) },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': {
      StickToBottom: Object.assign(Scroller, { Content: Pass }),
      useStickToBottomContext: () => ({ scrollRef, isAtBottom: false, escapedFromLock: false, scrollToBottom: async () => true, stopScroll: () => { stops++ } }),
    },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: ({ parts }: { parts: StoredMessage['parts'] }) => React.createElement('div', { className: 'conversation-search-text' }, parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n\n')) },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { useSessions: store } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts')) as typeof import('../src/features/sessions/transcript')
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx')) as typeof import('../src/features/sessions/TranscriptView')
  const search = loader.load(loader.source('features/sessions/conversation-search.ts')) as typeof import('../src/features/sessions/conversation-search')
  store.setState({ ready: true, views: { s: { ...emptyView('s', '/w'), status: 'idle', olderCursor: 'older', messages: [message('latest', 'Currently reading', 100)] } } })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let renders = 0
  function Page() {
    renders++
    const view = store(state => state.views.s!)
    return React.createElement(TranscriptView, { view, onOpenFile() {} })
  }
  await React.act(async () => root.render(React.createElement(Page)))
  scrollRef.current!.scrollTop = 137
  t.after(async () => {
    await React.act(async () => { root.unmount(); store.getState().reset() })
    container.remove()
    dom.close()
  })
  const key = async (key: string, options: KeyboardEventInit = {}, target: EventTarget = document.body) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    await React.act(async () => { target.dispatchEvent(event) })
    return event
  }
  const type = async (value: string) => {
    const input = container.querySelector<HTMLInputElement>('.conversation-search-input')!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await React.act(async () => { t.mock.timers.tick(300) })
  }
  return {
    container, store, search, dom, requests, scrolls, scrollRef, key, type,
    stops: () => stops, renders: () => renders,
    notify: (notification: SessionMessageNotification) => handlers.onMessage!(notification),
    update: (notification: import('@agentclientprotocol/sdk').SessionNotification) => handlers.onUpdate!(notification),
    summary: (notification: SessionToolSummaryNotification) => handlers.onToolSummary!(notification),
    read: (next: typeof read) => { read = next },
    patch: (changes: Partial<SessionView>) => store.setState(state => ({ views: { ...state.views, s: { ...state.views.s!, ...changes } } })),
    open: () => key('f', { ctrlKey: true }),
  }
}

test('折叠预览不能覆盖可搜索的完整步骤和工具输出', async t => {
  const f = await fixture(t)
  const history = new f.search.ConversationSearchHistory()
  const reply = message('reply', '完成', 1, 'assistant')
  const full = { ...reply, parts: [{ type: 'text' as const, text: '过程关键词' }, { type: 'tool_call' as const, toolCallId: 'call' }, ...reply.parts] }
  const tool = { id: 'call', name: 'Bash', title: '命令', kind: 'execute' as const, status: 'completed' as const, startedAt: 1, output: '输出关键词' }
  history.add({ ...page([full]), toolCalls: { call: tool } }, null)
  const folded = { ...reply, deferredSteps: 2 }
  assert.equal(history.hits('过程关键词', [folded]).length, 1)
  assert.equal(history.hits('输出关键词', [folded]).length, 1)
  assert.equal(history.hits('输出关键词', [full], true, 1, undefined, { call: { ...tool, output: undefined, deferredDetail: true } }).length, 1)
})

test('literal Unicode matching counts repeated occurrences and overlays current text', async t => {
  const f = await fixture(t)
  const history = new f.search.ConversationSearchHistory()
  history.add(page([message('old', 'İ前 C++ [x] 后 c++ [x]', 1, 'assistant')], 'start'), null)
  const hits = history.hits('C++ [x]')
  assert.equal(hits.length, 2)
  assert.deepEqual(hits.map(hit => hit.occurrence), [0, 1])
  assert.deepEqual(hits.map(hit => [hit.cursor, hit.direction]), [['start', 'newer'], ['start', 'newer']])
  assert.equal(hits[0]!.match, 'C++ [x]')
  assert.equal(hits[1]!.match, 'c++ [x]')
  assert.equal(history.hits('   ').length, 0)
  assert.equal(history.hits('C++', [message('old', 'Updated reply')]).length, 0, 'live snapshots replace stale cached text')
  assert.equal(f.search.searchText({ ...message('thought', ''), parts: [{ type: 'thought', text: 'private keyword' }] }), '')
})

test('a match spanning Markdown inline nodes produces the exact occurrence Range', async t => {
  const f = await fixture(t)
  const row = document.createElement('div')
  row.innerHTML = '<div class="conversation-search-text">İ前 <strong>关键</strong><em>词</em>，另一个关键词</div>'
  assert.equal(f.search.searchRanges(row, { query: '关键词', start: 3, end: 6 })[0]?.toString(), '关键词')
  assert.equal(f.search.searchRanges(row, { query: '关键词', start: 10, end: 13 })[0]?.toString(), '关键词')
  assert.deepEqual(f.search.searchRanges(row, { query: '关键词', start: 20, end: 23 }), [])
})

test('localized tool name hits map to the actual heading without including nearby button labels', async t => {
  const f = await fixture(t)
  const row = document.createElement('div')
  row.innerHTML = '<button data-search-tool-label="t">读取<strong>文件</strong></button><button>复制</button>'
  const tool = { toolCallId: 't', partKey: 'label', ancestors: [] }
  assert.equal(f.search.searchRanges(row, { query: '读取文件', start: 0, end: 4, tool })[0]?.toString(), '读取文件')
  assert.deepEqual(f.search.searchRanges(row, { query: '复制', start: 0, end: 2, tool }), [])
})

test('Ctrl+F and Command+F focus search; Escape restores focus without reaching task-stop handlers', async t => {
  const f = await fixture(t)
  const composer = document.createElement('textarea')
  f.container.append(composer)
  composer.focus()
  assert.equal((await f.open()).defaultPrevented, true)
  assert.equal(document.activeElement, f.container.querySelector('input'))
  assert.equal((await f.key('f', { metaKey: true })).defaultPrevented, true)
  let escaped = false
  const handler = () => { escaped = true }
  window.addEventListener('keydown', handler)
  await f.key('Escape')
  window.removeEventListener('keydown', handler)
  assert.equal(escaped, false)
  assert.equal(f.container.querySelector('[role="search"]'), null)
  assert.equal(document.activeElement, composer)
  assert.deepEqual(f.requests, [], 'opening an empty search does not fetch history')
})

test('background search reaches oldest messages without rerendering or scrolling the transcript; selection alone loads its page', async t => {
  const f = await fixture(t)
  const oldText = '开头'.repeat(100) + '早期关键词'
  f.read(async params => params.cursor === 'oldest'
    ? page([message('old', oldText)], null, 'oldest-end')
    : params.cursor === 'older'
      ? page([message('middle', '中间正文', 2, 'assistant')], 'oldest', 'middle-end')
      : page([message('latest', 'Currently reading', 100)], 'older'))
  const original = f.store.getState().views.s
  const renders = f.renders()
  await f.open()
  await f.type('关键词')
  assert.deepEqual(f.requests.map(request => request.cursor ?? null), [null, 'older', 'oldest'])
  assert.strictEqual(f.store.getState().views.s, original)
  assert.equal(f.renders(), renders)
  assert.equal(f.scrollRef.current!.scrollTop, 137)
  assert.deepEqual(f.scrolls, [])
  assert.equal(f.stops(), 0)
  const result = f.container.querySelector<HTMLButtonElement>('.conversation-search-result')!
  assert.ok(result.textContent?.includes('早期关键词'))
  await React.act(async () => { result.click() })
  await f.dom.settle()
  assert.deepEqual(f.store.getState().views.s!.messages.map(message => message.id), ['old'])
  assert.equal(f.requests.at(-1)!.cursor, 'oldest')
  assert.equal(f.requests.at(-1)!.direction, 'older')
  assert.ok(f.container.querySelector('[data-message-id="old"] .user-message-content')?.textContent?.includes('早期关键词'), 'search expands a collapsed long user message')
  assert.ok(f.container.querySelector('[data-message-id="old"][data-search-match]'))
  assert.equal(f.scrolls.length, 1)
  assert.equal(f.store.getState().views.s!.scrollTarget, undefined)
  await f.key('Escape')
  assert.equal(f.store.getState().views.s!.searchMatch, undefined)
  assert.equal(f.container.querySelector('[data-search-match]'), null)
})

test('changing keywords reuses cached history and matching results never auto-select', async t => {
  const f = await fixture(t)
  await React.act(async () => f.patch({ messages: [message('latest', '报价与合同，报价', 100)] }))
  f.read(async () => page([message('latest', '报价与合同，报价', 100)]))
  await f.open()
  await f.type('报价')
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 2)
  assert.equal(f.store.getState().views.s!.searchMatch, undefined)
  await f.type('合同')
  assert.equal(f.requests.length, 1)
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 1)
  assert.equal(f.store.getState().views.s!.searchMatch, undefined)
  await f.key('Enter', {}, f.container.querySelector('input')!)
  await f.dom.settle()
  assert.equal(f.store.getState().views.s!.searchMatch?.query, '合同')
  assert.equal(f.requests.length, 1, 'a displayed message only scrolls; it is not fetched again')
})

test('editing or clearing the keyword removes the previous highlight without moving the transcript', async t => {
  const f = await fixture(t)
  await React.act(async () => f.patch({ messages: [message('latest', '苹果与香蕉', 100)] }))
  f.read(async () => page([message('latest', '苹果与香蕉', 100)]))
  await f.open()
  await f.type('苹果')
  await f.key('Enter', {}, f.container.querySelector('input')!)
  await f.dom.settle()
  assert.ok(f.store.getState().views.s!.searchMatch)
  assert.ok(f.container.querySelector('[data-search-match]'))
  const messages = f.store.getState().views.s!.messages
  const scrolls = f.scrolls.length
  await f.type('不存在')
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 0)
  assert.equal(f.store.getState().views.s!.searchMatch, undefined)
  assert.equal(f.container.querySelector('[data-search-match]'), null)
  await f.type('香蕉')
  await f.key('Enter', {}, f.container.querySelector('input')!)
  await f.dom.settle()
  const scrollsAfterSelection = f.scrolls.length
  assert.equal(scrollsAfterSelection, scrolls + 1)
  await f.type('')
  assert.equal(f.store.getState().views.s!.searchMatch, undefined)
  assert.equal(f.container.querySelector('[data-search-match]'), null)
  assert.strictEqual(f.store.getState().views.s!.messages, messages)
  assert.equal(f.scrolls.length, scrollsAfterSelection)
  assert.equal(f.scrollRef.current!.scrollTop, 137)
})

test('Enter on search buttons preserves native activation instead of navigating matches', async t => {
  const f = await fixture(t)
  await React.act(async () => f.patch({ messages: [message('latest', '关键词 '.repeat(45), 100)] }))
  f.read(async () => page([message('latest', '关键词 '.repeat(45), 100)]))
  await f.open()
  await f.type('关键词')
  const input = f.container.querySelector('input')!
  await f.key('Enter', {}, input)
  await f.dom.settle()
  const match = f.store.getState().views.s!.searchMatch
  const scrolls = f.scrolls.length
  for (const button of f.container.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')) {
    const event = await f.key('Enter', {}, button)
    assert.equal(event.defaultPrevented, false, 'the panel must not cancel button activation')
  }
  assert.strictEqual(f.store.getState().views.s!.searchMatch, match)
  assert.equal(f.scrolls.length, scrolls)
})

test('Enter and Shift+Enter navigate repeated matches while result rendering remains bounded', async t => {
  const f = await fixture(t)
  await React.act(async () => f.patch({ messages: [message('latest', '关键词 '.repeat(5000), 100)] }))
  f.read(async () => page([message('latest', '关键词 '.repeat(5000), 100)]))
  await f.open()
  await f.type('关键词')
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 20)
  const input = f.container.querySelector('input')!
  await f.key('Enter', {}, input)
  await f.dom.settle()
  assert.equal(f.store.getState().views.s!.searchMatch?.occurrence, 0)
  await f.key('Enter', { shiftKey: true }, input)
  await f.dom.settle()
  assert.equal(f.store.getState().views.s!.searchMatch?.occurrence, 4999)
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 20)
  assert.ok(f.container.querySelector('.conversation-search-result[aria-current="true"]'))
})

test('closing search ignores an in-flight page and stops subsequent background reads', async t => {
  const f = await fixture(t)
  let finish!: (page: SessionHistoryPage) => void
  f.read(async params => params.cursor ? new Promise(resolve => { finish = resolve }) : page([message('latest', '关键词', 100)], 'older'))
  await f.open()
  await f.type('关键词')
  assert.equal(f.requests.length, 2)
  const original = f.store.getState().views.s
  await f.key('Escape')
  await React.act(async () => { finish(page([message('old', '关键词')], 'even-older')); await Promise.resolve() })
  assert.equal(f.requests.length, 2)
  assert.strictEqual(f.store.getState().views.s, original)
  assert.equal(f.container.querySelector('[role="search"]'), null)
})

test('search errors preserve partial results and retry reads the complete history', async t => {
  const f = await fixture(t)
  let failed = true
  await React.act(async () => f.patch({ messages: [message('latest', '关键词', 100)] }))
  f.read(async params => {
    if (params.cursor) {
      if (failed) throw new Error('History unavailable')
      return page([message('old', '关键词')])
    }
    return page([message('latest', '关键词', 100)], 'older')
  })
  await f.open()
  await f.type('关键词')
  assert.ok(f.container.querySelector('[role="alert"]'))
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 1)
  failed = false
  const retry = [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'session.retry')!
  await React.act(async () => { retry.click() })
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 2)
})

test('a successful live refresh clears its previous error after updating results', async t => {
  const f = await fixture(t)
  await React.act(async () => f.patch({ newerCursor: 'future', newMessages: true }))
  f.read(async () => page([message('incoming', '关键词', 100)]))
  await f.open()
  await f.type('关键词')
  f.read(async () => { throw new Error('临时读取失败') })
  await React.act(async () => {
    f.notify({ sessionId: 's', message: message('incoming', '关键词', 100), eventSeq: 2 })
    t.mock.timers.tick(150)
  })
  assert.ok(f.container.querySelector('[role="alert"]'))
  f.read(async () => ({ ...page([message('incoming', '关键词，追加关键词', 100)]), eventSeq: 3 }))
  await React.act(async () => {
    f.notify({ sessionId: 's', message: message('incoming', '关键词，追加关键词', 100), eventSeq: 3 })
    t.mock.timers.tick(150)
  })
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 2)
  assert.equal(f.container.querySelector('[role="alert"]'), null)
})

test('tool-only updates refresh search without changing the historical reading window', async t => {
  const f = await fixture(t)
  const toolMessage: StoredMessage = { id: 'tool-message', role: 'assistant', at: 200, parts: [{ type: 'tool_call', toolCallId: 'call' }] }
  let output = '先前结果'
  let seq = 1
  f.read(async () => ({
    ...page([toolMessage]), eventSeq: seq,
    toolCalls: { call: { id: 'call', name: 'Bash', title: '执行', kind: 'execute', status: 'completed', startedAt: 1, input: { command: 'pnpm build' }, output } },
  }))
  await React.act(async () => f.patch({ newerCursor: 'future' }))
  const reading = f.store.getState().views.s!.messages
  await f.open()
  await f.type('工具更新后的报错')
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 0)
  output = '工具更新后的报错'
  seq = 2
  await React.act(async () => {
    f.update({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call', status: 'failed', rawOutput: output }, _meta: { eventSeq: 1 } })
    t.mock.timers.tick(150)
  })
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 1)
  assert.strictEqual(f.store.getState().views.s!.messages, reading)
  assert.equal(f.scrollRef.current!.scrollTop, 137)
  await React.act(async () => (f.container.querySelector('.conversation-search-result') as HTMLButtonElement).click())
  assert.equal(f.store.getState().views.s!.searchMatch?.tool?.toolCallId, 'call')
})

test('a summary for an older indexed call updates search even when the card is outside the reading window', async t => {
  const f = await fixture(t)
  const old: StoredMessage = { id: 'old-tool', role: 'assistant', at: 1, parts: [{ type: 'tool_call', toolCallId: 'old-call' }] }
  let olderReads = 0
  f.read(async params => {
    if (!params.cursor) return { ...page([message('latest', 'Currently reading', 100)], 'older'), eventSeq: 3 }
    olderReads++
    return { ...page([old]), eventSeq: 3, toolCalls: { 'old-call': { id: 'old-call', name: 'ExecuteCode', title: 'ExecuteCode', kind: 'execute', status: 'completed', startedAt: 1, summary: '旧小结' } } }
  })
  const reading = f.store.getState().views.s!.messages
  await f.open()
  await f.type('新补充的批次说明')
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 0)
  await React.act(async () => {
    f.summary({ sessionId: 's', toolCallIds: ['old-call'], summary: '新补充的批次说明' })
    t.mock.timers.tick(150)
  })
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 1)
  assert.equal(olderReads, 1, '最新页重叠即停止的刷新不会补读旧工具所在页')
  assert.strictEqual(f.store.getState().views.s!.messages, reading)
  assert.equal(f.scrollRef.current!.scrollTop, 137)
})

test('a successful latest refresh does not hide an unresolved older-page failure', async t => {
  const f = await fixture(t)
  await React.act(async () => f.patch({ newerCursor: 'future', newMessages: true }))
  f.read(async params => {
    if (params.cursor) throw new Error('旧历史读取失败')
    return page([message('incoming', '关键词', 100)], 'older')
  })
  await f.open()
  await f.type('关键词')
  assert.ok(f.container.querySelector('[role="alert"]')?.textContent?.includes('旧历史读取失败'))
  f.read(async () => ({ ...page([message('incoming', '关键词', 100)], 'older'), eventSeq: 2 }))
  await React.act(async () => {
    f.notify({ sessionId: 's', message: message('incoming', '关键词', 100), eventSeq: 2 })
    t.mock.timers.tick(150)
  })
  assert.ok(f.container.querySelector('[role="alert"]')?.textContent?.includes('旧历史读取失败'))
})

test('another modal and IME composition retain their own keyboard handling', async t => {
  const f = await fixture(t)
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  const field = document.createElement('input')
  dialog.append(field)
  document.body.append(dialog)
  field.focus()
  assert.equal((await f.key('f', { ctrlKey: true }, field)).defaultPrevented, false)
  assert.equal(f.container.querySelector('[role="search"]'), null)
  dialog.remove()
  assert.equal((await f.key('f', { ctrlKey: true, isComposing: true })).defaultPrevented, false)
})

test('new and streaming messages update active search while the historical transcript stays unchanged', async t => {
  const f = await fixture(t)
  const old = message('old', '历史关键词', 1)
  let current = message('stream', '尚未命中', 100, 'assistant')
  let revision = 1
  await React.act(async () => f.patch({ messages: [old], newerCursor: 'future', newMessages: true }))
  f.read(async () => ({ ...page([old, current]), eventSeq: revision }))
  await f.open()
  await f.type('关键词')
  await f.key('Enter', {}, f.container.querySelector('input')!)
  await f.dom.settle()
  const original = f.store.getState().views.s!
  const selected = original.searchMatch
  const scrolls = f.scrolls.length
  revision = 2
  current = message('stream', '新增关键词', 100, 'assistant')
  await React.act(async () => {
    f.notify({ sessionId: 's', message: current, eventSeq: revision })
    t.mock.timers.tick(150)
  })
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 2)
  assert.strictEqual(f.store.getState().views.s, original)
  assert.strictEqual(f.store.getState().views.s!.searchMatch, selected)
  assert.equal(f.scrolls.length, scrolls)
  assert.equal(f.scrollRef.current!.scrollTop, 137)
  revision = 3
  current = message('stream', '新增关键词，追加关键词', 100, 'assistant')
  await React.act(async () => {
    f.update({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '，追加关键词' } }, _meta: { eventSeq: revision, updateIndex: 0, messageId: 'stream' } })
    t.mock.timers.tick(150)
  })
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 3, 'the same message is replaced, not appended twice')
  assert.strictEqual(f.store.getState().views.s, original)
  assert.strictEqual(f.store.getState().views.s!.searchMatch, selected)
  assert.equal(f.scrolls.length, scrolls)
  const requests = f.requests.length
  await React.act(async () => {
    f.notify({ sessionId: 'another-session', message: current, eventSeq: 4 })
    t.mock.timers.tick(150)
  })
  assert.equal(f.requests.length, requests, 'another conversation does not trigger a read')
  await f.key('Escape')
  await React.act(async () => {
    f.notify({ sessionId: 's', message: current, eventSeq: 4 })
    t.mock.timers.tick(150)
  })
  assert.equal(f.requests.length, requests, 'closed search releases its subscription')
})

test('refresh fills a burst larger than one history page without loading it into the transcript', async t => {
  const f = await fixture(t)
  const old = message('old', '历史关键词', 1)
  await React.act(async () => f.patch({ messages: [old], newerCursor: 'future', newMessages: true }))
  f.read(async () => page([old]))
  await f.open()
  await f.type('关键词')
  const original = f.store.getState().views.s
  const incoming = Array.from({ length: 45 }, (_, index) => message('new-' + index, '新增关键词', index + 2))
  f.read(async params => ({ ...(
    params.cursor === 'gap-1' ? page(incoming.slice(5, 25), 'gap-2')
      : params.cursor === 'gap-2' ? page([old, ...incoming.slice(0, 5)])
      : page(incoming.slice(25), 'gap-1')), eventSeq: 2 }))
  await React.act(async () => {
    f.notify({ sessionId: 's', message: incoming.at(-1)!, eventSeq: 2 })
    t.mock.timers.tick(150)
  })
  assert.deepEqual(f.requests.slice(1).map(request => request.cursor ?? null), [null, 'gap-1', 'gap-2'])
  // 历史页读取完毕后，匹配仍会分批完成。
  await React.act(async () => { t.mock.timers.runAll() })
  assert.ok(f.container.querySelector('[role="status"]')!.textContent!.includes('46'))
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 20)
  assert.strictEqual(f.store.getState().views.s, original)
  assert.deepEqual(f.scrolls, [])
})

test('a stale initial page cannot overwrite a newer search refresh', async t => {
  const f = await fixture(t)
  await React.act(async () => f.patch({ newerCursor: 'future', newMessages: true }))
  let resolve!: (page: SessionHistoryPage) => void
  f.read(async params => params.cursor === 'older' ? new Promise(done => { resolve = done }) : page([message('latest', '其他内容', 100)], 'older'))
  await f.open()
  await f.type('新关键词')
  const original = f.store.getState().views.s
  const updated = message('old', '新关键词', 1)
  f.read(async () => ({ ...page([updated, message('latest', '其他内容', 100)]), eventSeq: 3 }))
  await React.act(async () => {
    f.notify({ sessionId: 's', message: updated, eventSeq: 3 })
    t.mock.timers.tick(150)
  })
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 1)
  await React.act(async () => resolve(page([message('old', '过期正文', 1)])))
  assert.equal(f.container.querySelectorAll('.conversation-search-result').length, 1)
  assert.strictEqual(f.store.getState().views.s, original)
  assert.deepEqual(f.scrolls, [])
})

test('a selected cached result remains reachable after the latest page has moved', async t => {
  const f = await fixture(t)
  let fetches = 0
  f.read(async params => {
    fetches++
    return params.cursor === 'shifted' ? page([message('old', '关键词')], null, 'end')
      : page([message('latest', 'New messages', 100)], 'shifted')
  })
  await React.act(async () => f.store.getState().revealMessage('s', 'old', null, { direction: 'older', search: { query: '关键词', occurrence: 0, start: 0, end: 3 } }))
  await f.dom.settle()
  assert.equal(fetches, 2)
  assert.deepEqual(f.store.getState().views.s!.messages.map(message => message.id), ['old'])
  assert.ok(f.container.querySelector('[data-message-id="old"][data-search-match]'))
})

test('用户与助手的选段和整条引用虚线只闪两次，取消后不复亮，搜索高亮不受影响', async t => {
  const f = await fixture(t)
  const registry = new Map<string, Set<Range>>()
  const previous = new Map<string, PropertyDescriptor | undefined>(['CSS', 'Highlight'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { highlights: registry } })
  Object.defineProperty(globalThis, 'Highlight', { configurable: true, value: class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges) } } })
  t.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  const selection = { query: '后段定位', occurrence: 0, start: 3, end: 7 }
  const navigate = async (quote = true, entire = false) => {
    const location = entire ? { query: '', occurrence: 0, start: 0, end: 0 } : selection
    await React.act(async () => f.store.getState().revealMessage('s', 'latest', null, { byId: true, search: { ...location, ...(quote ? { source: 'quote' as const } : {}) } }))
    await f.dom.settle()
  }
  const tick = async (milliseconds: number) => { await React.act(async () => t.mock.timers.tick(milliseconds)) }
  for (const role of ['user', 'assistant'] as const) for (const entire of [false, true]) {
    await React.act(async () => f.patch({ messages: [message('latest', '前文 后段定位', 100, role)] }))
    await navigate(true, entire)
    const row = f.container.querySelector<HTMLElement>('[data-message-id="latest"]')!
    assert.equal([...registry.get('message-quote-navigation')!].map(range => range.toString()).join(''), entire ? '前文 后段定位' : '后段定位')
    assert.equal(row.dataset.quoteNavigationStart, entire ? '0' : '3')
    assert.equal(row.dataset.quoteNavigationEnd, entire ? 'Infinity' : '7')
    assert.equal(f.scrolls.at(-1)?.behavior, 'auto')
    await tick(300)
    assert.equal(registry.has('message-quote-navigation'), false)
    await tick(300)
    assert.equal(registry.has('message-quote-navigation'), true)
    await tick(300)
    assert.equal(registry.has('message-quote-navigation'), false)
    assert.ok(f.store.getState().views.s!.searchMatch, '第二次熄灭间隔结束前保留目标，避免常驻划线提前盖回来')
    await tick(300)
    assert.equal(registry.has('message-quote-navigation'), false)
    assert.equal(f.store.getState().views.s!.searchMatch, undefined)
    assert.equal(row.hasAttribute('data-quote-navigation-start'), false)
    assert.equal(row.hasAttribute('data-quote-navigation-end'), false)
  }

  await navigate()
  await React.act(async () => f.store.getState().clearSearchMatch('s'))
  await tick(1200)
  assert.equal(registry.has('message-quote-navigation'), false)
  assert.equal(f.container.querySelector('[data-quote-navigation-start]'), null)

  await navigate(true, true)
  await navigate()
  await tick(300)
  await navigate(true, true)
  assert.equal([...registry.get('message-quote-navigation')!].map(range => range.toString()).join(''), '前文 后段定位')
  await tick(300)
  assert.equal(registry.has('message-quote-navigation'), false, '新跳转替换旧计时器，旧选段不复亮')
  await React.act(async () => f.store.getState().clearSearchMatch('s'))

  const matchMedia = window.matchMedia
  window.matchMedia = query => ({ ...matchMedia(query), matches: true })
  await navigate()
  await tick(300)
  assert.equal(registry.has('message-quote-navigation'), true, '减少动态效果时保留静态虚线')
  await tick(600)
  assert.equal(f.store.getState().views.s!.searchMatch, undefined)

  await navigate(false)
  await tick(1500)
  assert.equal(registry.has('conversation-search'), true)
  assert.equal(registry.has('message-quote-navigation'), false)
  await React.act(async () => f.store.getState().clearSearchMatch('s'))
})

test('引用按可见区域居中并受首末边界限制，搜索仍定位顶部', async t => {
  const f = await fixture(t)
  await React.act(async () => f.patch({ messages: [message('latest', '前文 后段定位', 100, 'assistant')] }))
  const scroller = f.scrollRef.current!
  scroller.getBoundingClientRect = () => ({ top: 100, bottom: 700, height: 600 } as DOMRect)
  Object.defineProperties(scroller, { clientHeight: { configurable: true, value: 600 }, scrollHeight: { configurable: true, value: 2000 } })
  let targetTop = 750
  const bounds = () => ({ top: targetTop, bottom: targetTop + 20, height: 20 } as DOMRect)
  window.Range.prototype.getBoundingClientRect = bounds
  f.container.querySelector<HTMLElement>('[data-message-id="latest"]')!.getBoundingClientRect = bounds
  const jump = async (quote = true, entire = false) => {
    const location = entire ? { query: '', occurrence: 0, start: 0, end: 0 } : { query: '后段定位', occurrence: 0, start: 3, end: 7 }
    await React.act(async () => f.store.getState().revealMessage('s', 'latest', null, { byId: true, search: { ...location, ...(quote ? { source: 'quote' as const } : {}) } }))
    await f.dom.settle()
    const top = f.scrolls.at(-1)?.top
    await React.act(async () => f.store.getState().clearSearchMatch('s'))
    return top
  }
  assert.equal(await jump(), 497, '引用文字的中心对齐可见区域中心')
  targetTop = -300
  assert.equal(await jump(), 0, '开头空间不足时不越过顶部')
  targetTop = 2000
  assert.equal(await jump(), 1400, '末尾空间不足时不越过底部')
  targetTop = 750
  assert.equal(await jump(true, true), 497, '整条引用也按实际消息范围居中')
  assert.equal(await jump(false), 775, '普通搜索仍保留顶部 12px 间距')
})

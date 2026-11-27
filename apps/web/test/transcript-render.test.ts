/**
 * [INPUT]: 依赖真实转录、页脚、活动行组件与隔离 DOM、连接订阅与会话状态替身。
 * [OUTPUT]: 验证消息交互和渲染隔离、跨消息关联任务名称与迟到创建记录补全；压缩记录前面是拉链文件图标，显示对应触发方式的结论和释放量，独立记录不带页脚，错误仍可见，普通文件改动不再生成回复尾栏；补充消息分段不隐藏运行提示或伪装整轮结束。插队消息出现时保留阅读位置。
 * [POS]: 会话转录组件回归，覆盖未加载创建消息时的名称恢复与同步。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import * as errors from '../src/shared/errors.ts'
import type { SessionQueueSnapshot } from '@monkeyai/protocol'
import type { SessionView } from '../src/features/sessions/types.ts'
import type { QuestionCardProps } from '../src/features/sessions/InteractionCards.tsx'

/** 已读的停留判定是 500ms：早于它一点停下、晚于它一点检查 */
const DWELL_EARLY = 200
const DWELL_WAIT = 700

/**
 * 假的滚动容器：已读要求「用户自己滚到底」，所以测试必须能伪造滚动输入。
 *
 * 传 true 时把视口摆到最底部并派发一次滚轮 + scroll，模拟用户滚到底；
 * 传 false 只保留内容更高的状态，对应"程序把视口留在顶部"。
 */
function fakeScroller(atBottom = true): HTMLElement {
  const element = document.createElement('div')
  const metrics = { scrollHeight: 1000, clientHeight: 400 }
  Object.defineProperties(element, {
    scrollHeight: { get: () => metrics.scrollHeight, configurable: true },
    clientHeight: { get: () => metrics.clientHeight, configurable: true },
    scrollTop: { value: atBottom ? 600 : 0, writable: true, configurable: true },
  })
  return element
}

/**
 * 模拟一次用户滚动：先给输入事件，再给 scroll（hook 要求两者相邻）。
 *
 * Event 必须取自该元素所属的 window：测试里的元素来自 jsdom，而全局 Event
 * 是 Node 的，混用会被 dispatchEvent 拒绝（"not of type 'Event'"）。
 */
function userScrolls(element: HTMLElement): void {
  const EventCtor = element.ownerDocument.defaultView!.Event
  element.dispatchEvent(new EventCtor('wheel'))
  element.dispatchEvent(new EventCtor('scroll'))
}

test('standalone compaction records show brief notices and tokens without footers in live and replayed history', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { create } = createRequire(import.meta.url)('zustand')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView> }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const day = 86_400_000
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true, scrollToBottom: async () => {} }) },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: ({ parts }: { parts: { type: string; text?: string }[] }) => React.createElement('p', null, parts.filter(part => part.type === 'text').map(part => part.text).join('')) },
    './ReplyFiles': { ReplyFiles: () => React.createElement('div', { 'data-files': '' }, 'report.txt') },
    './MessageMetadata': {
      messageDay: (at?: number) => at === undefined ? undefined : String(Math.floor(at / day)),
      MessageDateSeparator: ({ at }: { at: number }) => React.createElement('div', { 'data-day': Math.floor(at / day) }),
      MessageFooter: () => React.createElement('div', { 'data-footer': '' }),
      MessageActivity: () => React.createElement('div', { 'data-activity': '' }),
    },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const compact = { type: 'compaction' as const, kind: 'auto', tokensSaved: 168460 }
  const messages: SessionView['messages'] = [
    { id: 'u', role: 'user', at: day - 1, parts: [{ type: 'text', text: 'Question' }] },
    { id: 'compact-auto', role: 'assistant', at: day + 1, parts: [compact] },
    { id: 'compact-manual', role: 'assistant', at: day + 2, parts: [{ ...compact, kind: 'manual' }] },
    { id: 'reply', role: 'assistant', at: day + 3, parts: [{ type: 'text', text: 'Before' }, compact, { type: 'text', text: 'After' }] },
    { id: 'failure', role: 'assistant', at: day + 4, parts: [compact, { type: 'error', reason: 'Compaction failed' }] },
    { id: 'files', role: 'assistant', at: day + 5, parts: [compact], files: [{ path: '/w/report.txt', operation: 'created', toolCallId: 'write', messageId: 'files' }] },
  ]
  const before = structuredClone(messages)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const render = async (patch: Partial<SessionView>) => {
    const view = { ...emptyView('s', '/w'), messages, ...patch }
    await React.act(async () => {
      useSessions.setState({ views: { s: view } })
      root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
    })
  }
  for (const patch of [{}, { status: 'running' as const }, { newerCursor: 'history' }]) {
    await render(patch)
    for (const id of ['compact-auto', 'compact-manual']) {
      const record = container.querySelector('[data-message-id="' + id + '"]')!
      assert.equal(record.getAttribute('data-role'), 'system')
      assert.equal(record.querySelector('.message-compaction')!.textContent, 'session.compaction.' + id.replace('compact-', '') + ' · session.compaction.saved tokens=168,460')
      assert.equal(record.querySelector('[data-footer]'), null)
    }
    assert.deepEqual([...container.querySelectorAll('.chat-message')].map(node => node.getAttribute('data-message-id')), ['u', 'compact-auto', 'compact-manual', 'reply', 'failure', 'files'])
    assert.equal(container.querySelector('[data-message-id="reply"] p')?.textContent, 'BeforeAfter', 'source indices still select the correct message')
    assert.equal(container.querySelector('.message-error')?.textContent, 'Compaction failed')
    assert.equal(container.querySelector('[data-message-id="files"] [data-files]'), null, '普通文件改动保留在工作区，不作为显式成果重复展示')
    assert.equal(container.querySelector('[data-message-id="files"]')?.getAttribute('data-role'), 'system')
    assert.equal(container.querySelectorAll('.message-compaction').length, 4, 'standalone and mixed system records use the same component')
    assert.deepEqual([...container.querySelectorAll('[data-day]')].map(node => node.getAttribute('data-day')), ['0', '1'], 'date separators remain in chronological order')
  }
  assert.deepEqual(messages, before, 'presentation does not delete stored records')
  await render({ messages: messages.slice(1, 3) })
  assert.equal(container.querySelectorAll('.message-compaction').length, 2)
  assert.equal(container.querySelector('[data-footer]'), null)
  assert.doesNotMatch(container.textContent!, /session.empty/)
  await render({ messages: messages.slice(1, 3), status: 'running' })
  assert.ok(container.querySelector('[data-activity]'), 'the completion notice does not replace the running status')
})

test('任务更新跨消息关联创建记录，迟到结果补全且不会串用其他任务名称', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { create } = createRequire(import.meta.url)('zustand')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView> }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true, scrollToBottom: async () => {} }) },
    './store': { useSessions },
    './AssistantMessage': { AssistantMessage: ({ parts, taskSubjects }: { parts: { type: string; toolCallId?: string }[]; taskSubjects: ReadonlyMap<string, string> }) => React.createElement('p', null, parts.some(part => part.toolCallId === 'update') ? taskSubjects.get('327d1503') ?? '未找到名称' : '') },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const messages: SessionView['messages'] = [
    { id: 'creation', role: 'assistant', at: 1, parts: [{ type: 'tool_call', toolCallId: 'create' }] },
    { id: 'completion', role: 'assistant', at: 2, parts: [{ type: 'tool_call', toolCallId: 'update' }] },
  ]
  const update = { id: 'update', name: 'TaskUpdate', title: 'TaskUpdate 327d1503', status: 'completed' as const, input: { task_id: '327d1503', status: 'completed' } }
  const creator = { id: 'create', name: 'TaskCreate', title: 'TaskCreate', status: 'completed' as const }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const render = async (output?: string, taskSubjects?: Record<string, string>, loadedMessages = messages) => {
    const view = { ...emptyView('s', '/w'), messages: loadedMessages, taskSubjects, toolCalls: { update, create: { ...creator, output } } }
    await React.act(async () => {
      useSessions.setState({ views: { s: view } })
      root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
    })
  }
  const text = () => container.querySelector('[data-message-id="completion"] p')?.textContent
  await render()
  assert.equal(text(), '未找到名称')
  await render(JSON.stringify({ task: { id: '327d1503', subject: '检查页面布局' } }))
  assert.equal(text(), '检查页面布局')
  await render(JSON.stringify({ task: { id: 'other', subject: '不能串用的名称' } }))
  assert.equal(text(), '未找到名称')
  await render(undefined, { '327d1503': '恢复后的名称' }, messages.slice(1))
  assert.equal(text(), '恢复后的名称')
  await render(undefined, { '327d1503': '迟到的新名称' }, messages.slice(1))
  assert.equal(text(), '迟到的新名称')
})

test('compaction notices use a brief localized line and format known token savings, including zero', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createInstance } = await import('i18next')
  for (const language of ['zh-CN', 'en-US']) {
    const i18n = createInstance()
    const FileZipIcon = ['file-zip']
    const loader = createSourceLoader({
      'react-i18next': { useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) },
      '@hugeicons/react': {
        HugeiconsIcon: (props: { className?: string; size?: number; 'aria-hidden'?: boolean; icon?: unknown }) => React.createElement('svg', {
          className: props.className,
          width: props.size,
          'aria-hidden': props['aria-hidden'],
          'data-icon': props.icon === FileZipIcon ? 'file-zip' : 'other',
        }),
      },
      '@hugeicons/core-free-icons': { FileZipIcon },
    })
    const resource = loader.load(loader.source('shared/i18n/locales/' + language + '.ts')).default
    await i18n.init({ lng: language, resources: { [language]: { translation: resource } }, interpolation: { escapeValue: false } })
    const { CompactionNotice } = loader.load(loader.source('features/sessions/CompactionNotice.tsx'))
    const render = (kind: string, tokensSaved?: number) => renderToStaticMarkup(React.createElement(CompactionNotice, { part: { type: 'compaction', kind, tokensSaved } }))
    const label = language === 'zh-CN' ? '上下文已压缩' : 'Context compacted'
    for (const kind of ['auto', 'manual', 'context_overflow']) {
      const markup = render(kind, 168460)
      assert.match(markup, new RegExp(label))
      assert.match(markup, /168,460/)
      assert.match(markup, /tokens/)
      assert.match(markup, /<svg[^>]*class="message-compaction-marker"[^>]*aria-hidden="true"[^>]*data-icon="file-zip"/)
      assert.match(markup, /width="14"/)
      assert.doesNotMatch(markup, />•</)
    }
    assert.match(render('auto', 0), /tokens|tokens freed/)
    assert.match(render('auto', 0), /0/)
    assert.doesNotMatch(render('auto'), /message-compaction-detail| · /)
    assert.doesNotMatch(render('auto', -1), /message-compaction-detail/)
    assert.match(render('local_fallback', 300), new RegExp(resource.session.compaction.fallback))
    assert.match(render('context_overflow_local', 300), /300/)
  }
})

test('prototype style question is not rendered as a second question card', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { create } = createRequire(import.meta.url)('zustand')
  const style = { ref: { kind: 'style', id: 'garden', version: 'v1', digest: 'sha256:a' }, name: '花园风格', description: '清爽的自然配色', previewUrl: '/design-styles/garden.webp' }
  const useSessions = create(() => ({
    designCatalog: async () => ({ styles: [style] }),
    designCatalogDetail: async () => null,
    dismissQuestion: async () => {},
  }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/radio-group': { RadioGroup: Passthrough, RadioGroupItem: () => null },
    '@monkeyai/ui/components/label': { Label: Passthrough },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true }) },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const { emptyView, userMessageBody } = loader.load(loader.source('features/sessions/transcript.ts'))
  assert.equal(userMessageBody('已选择设计风格「Bold storytelling」：Expressive shapes.'), '')
  assert.equal(userMessageBody('Selected design style “Bold storytelling”: Expressive shapes.'), '')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const view = {
    ...emptyView('s', '/w'),
    design: { designType: 'prototype' },
    messages: [{ id: 'u', role: 'user', at: 1, parts: [{ type: 'canvas_node', id: 'hero', title: '首屏', nodeType: 'html' }, { type: 'file', name: 'brief.pdf', uri: 'file:///brief.pdf' }, { type: 'file', name: 'logs.zip', uri: 'file:///logs.zip' }, { type: 'text', text: '设计花卉网站\n\n本次设计偏好：视觉风格「Aurora dark」：深色渐变。设计系统「Arc Browser」：现代产品界面。' }] }],
    question: { requestId: 'q', questions: [{ header: '视觉风格', question: '请选择落地页的视觉风格', options: [{ label: '自然花艺', description: '奶油白' }], multiSelect: false }], resolve: () => {} },
  } as SessionView
  useSessions.setState({ views: { s: view } })
  // 页面把风格提问显示成了风格卡片：这里不再出第二张问题卡
  await React.act(async () => root.render(React.createElement(TranscriptView, { view, onOpenFile() {}, questionShownElsewhere: true })))
  assert.equal(container.querySelector('[data-interaction="question"]'), null)
  assert.equal(container.querySelector('.design-style-suggestions'), null)
  const message = container.querySelector('[data-message-id="u"]')!
  const preferenceNotes = [...message.querySelectorAll('[aria-label^="design.preference.header"]')]
  assert.deepEqual(preferenceNotes.map(note => note.getAttribute('title')), ['视觉风格「Aurora dark」：深色渐变。', '设计系统「Arc Browser」：现代产品界面。'])
  assert.equal(preferenceNotes.every(note => note.classList.contains('message-context-chip')), true)
  assert.equal(preferenceNotes[0]?.compareDocumentPosition(message.querySelector('.bg-primary')!) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING)
  assert.equal(message.textContent?.includes('设计花卉网站'), true)
  assert.equal(message.querySelector('.bg-primary')?.textContent?.includes('本次设计偏好'), false)
  const bubble = message.querySelector('.bg-primary')!
  for (const label of ['首屏', 'brief.pdf', 'logs.zip']) {
    const chip = message.querySelector(`[aria-label="${label}"]`)
    assert.equal(chip?.classList.contains('attachment-card'), true)
    assert.equal(bubble.contains(chip), false)
    assert.equal(chip?.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING)
  }
  const fileList = message.querySelector('[aria-label="brief.pdf"]')!.parentElement!
  assert.equal(fileList, message.querySelector('[aria-label="logs.zip"]')!.parentElement)
  assert.equal(fileList.classList.contains('attachment-grid'), true, '画布产物和文件共用同一等宽网格')
  assert.equal(fileList.contains(preferenceNotes[0]!), false, 'files are separate from context tags')
  // 页面没能把它显示成风格卡片（设计状态还没拿到、画布上已经有页面）：问题卡照常出现，一个提问不能哪儿都看不见
  await React.act(async () => root.render(React.createElement(TranscriptView, { view, onOpenFile() {} })))
  assert.ok(container.querySelector('[data-interaction="question"]'), 'the question card is the fallback')
})

test('reaching the bottom of a finished turn reports read; a running turn or older history does not', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { create } = createRequire(import.meta.url)('zustand')
  const reads: string[] = []
  let atBottom = true
  const scroller = fakeScroller(true)
  const useSessions = create(() => ({
    dismissQuestion: async () => {},
    markRead: (id: string) => { reads.push(id) },
    views: {} as Record<string, SessionView>,
    sessions: [{ id: 's', cwd: '/w', title: 't', status: 'idle', updatedAt: '2026-11-08T10:00:00.000Z' }],
  }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': {
      StickToBottom: Object.assign(Passthrough, { Content: Passthrough }),
      useStickToBottomContext: () => ({ scrollRef: { current: scroller }, isAtBottom: atBottom }),
    },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const messages = [
    { id: 'u', role: 'user' as const, at: 1, parts: [{ type: 'text' as const, text: 'hi' }] },
    { id: 'a', role: 'assistant' as const, at: 2, parts: [{ type: 'text' as const, text: 'yo' }] },
  ]
  // 停留计时到点才上报：等它跑完再看结果
  const render = async (view: SessionView) => {
    await React.act(async () => root.render(React.createElement(TranscriptView, { view, onOpenFile() {} })))
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, DWELL_WAIT)) })
  }

  // 任务还在跑：即使停在底部也不算读完，否则后面产生的内容会被一并算作已读
  for (const view of [
    { ...emptyView('s', '/w'), status: 'running' as const, messages },
    { ...emptyView('s', '/w'), status: 'idle' as const, newerCursor: 'history', messages },
    { ...emptyView('s', '/w'), status: 'created' as const, messages },
  ]) {
    reads.length = 0
    await render(view)
    assert.deepEqual(reads, [], 'running, paged-back and empty turns are not read')
  }

  // 程序自动贴底不算：没出现过用户滚动输入时，即使贴近底部也不报
  reads.length = 0
  await render({ ...emptyView('s', '/w'), status: 'idle' as const, messages })
  assert.deepEqual(reads, [], 'automatic stick-to-bottom is not a read')

  // 用户自己滚到底 + 这一轮已结束 + 停满：报一次
  reads.length = 0
  await React.act(async () => { userScrolls(scroller) })
  await render({ ...emptyView('s', '/w'), status: 'idle' as const, messages })
  assert.deepEqual(reads, ['s'])

  // 用户滚上去看历史：即使之前认过底，也不再算读完
  atBottom = false
  reads.length = 0
  await render({ ...emptyView('s', '/w'), status: 'interrupted' as const, messages })
  assert.deepEqual(reads, [], 'scrolled-up reader has not finished the turn')
})

test('a brief pass through the bottom does not mark the turn read', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { create } = createRequire(import.meta.url)('zustand')
  const reads: string[] = []
  let atBottom = true
  const scroller = fakeScroller(true)
  const useSessions = create(() => ({
    dismissQuestion: async () => {},
    markRead: (id: string) => { reads.push(id) },
    views: {} as Record<string, SessionView>,
    sessions: [{ id: 's', cwd: '/w', title: 't', status: 'idle', updatedAt: '2026-11-08T10:00:00.000Z' }],
  }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': {
      StickToBottom: Object.assign(Passthrough, { Content: Passthrough }),
      useStickToBottomContext: () => ({ scrollRef: { current: scroller }, isAtBottom: atBottom }),
    },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const view = {
    ...emptyView('s', '/w'),
    status: 'idle' as const,
    messages: [{ id: 'a', role: 'assistant' as const, at: 2, parts: [{ type: 'text' as const, text: 'yo' }] }],
  }
  const render = () => React.act(async () => root.render(React.createElement(TranscriptView, { view, onOpenFile() {} })))

  // 短暂路过底部：计时在离开时被清掉，不算读完
  await render()
  await React.act(async () => { userScrolls(scroller) })
  await render()
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, DWELL_EARLY)) })
  atBottom = false
  await render()
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, DWELL_WAIT)) })
  assert.deepEqual(reads, [], 'a quick pass through the bottom is not a read')
})

test('the activity line is the last thing in the running turn, after a pending question card', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { create } = createRequire(import.meta.url)('zustand')
  const useSessions = create(() => ({ dismissQuestion: async () => {} }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/radio-group': { RadioGroup: Passthrough, RadioGroupItem: () => null },
    '@monkeyai/ui/components/label': { Label: Passthrough },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true }) },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => null },
    './MessageMetadata': {
      messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => React.createElement('div', { 'data-footer': '' }),
      MessageActivity: ({ attention }: { attention?: string }) => React.createElement('div', { 'data-activity': attention ?? 'live' }),
    },
  })
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const reply = { id: 'a', role: 'assistant', at: 2, startedAt: 1, parts: [{ type: 'text', text: '你想这轮处理哪些？' }] }
  const view = { ...emptyView('s', '/w'), status: 'running', messages: [{ id: 'u', role: 'user', at: 1, parts: [{ type: 'text', text: '看看还有什么问题' }] }, reply] } as unknown as SessionView
  useSessions.setState({ views: { s: view } })
  const render = (next: SessionView, renderQuestionCard?: (props: QuestionCardProps) => React.ReactNode) => React.act(async () => root.render(React.createElement(TranscriptView, { view: next, onOpenFile() {}, renderQuestionCard })))
  await render(view)
  const activity = () => container.querySelector('[data-activity]')
  assert.equal(activity()?.getAttribute('data-activity'), 'live')
  assert.equal(container.querySelectorAll('[data-activity]').length, 1)
  assert.equal(container.querySelector('[data-message-id="a"] [data-footer]'), null, '运行中这条回复不放结束页脚')
  // 提问卡出现：活动行在卡片下面，说明在等你回答
  const question = { requestId: 'q', questions: [{ header: '本轮范围', question: '这轮想处理哪些？', options: [{ label: '小屏与移动端', description: '' }], multiSelect: true }], resolve: () => {} }
  await render({ ...view, question } as unknown as SessionView)
  const card = container.querySelector('[data-interaction="question"]')!
  assert.ok(card)
  assert.equal(activity()?.getAttribute('data-activity'), 'awaitingInput')
  assert.equal(card.compareDocumentPosition(activity()!) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING)
  const originalActivity = activity()
  await render({ ...view, question } as unknown as SessionView, props => React.createElement('section', { 'data-interaction': 'production-revision' }, props.ask.requestId))
  const revision = container.querySelector('[data-interaction="production-revision"]')!
  assert.ok(revision, '业务确认卡与主线活动行同时保留')
  assert.equal(container.querySelector('[data-interaction="question"]'), null)
  assert.equal(activity(), originalActivity, '切换业务确认卡不重挂活动行')
  assert.equal(container.querySelectorAll('[data-activity]').length, 1)
  assert.equal(activity()?.getAttribute('data-activity'), 'awaitingInput')
  assert.equal(revision.compareDocumentPosition(activity()!) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING)
  // 一轮结束：活动行消失，回复带上自己的页脚
  await render({ ...view, status: 'idle' } as unknown as SessionView)
  assert.equal(activity(), null)
  assert.ok(container.querySelector('[data-message-id="a"] [data-footer]'))
})

test('a landed steer keeps the running indicator through the next assistant segment and only stops with runtime state', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { create } = createRequire(import.meta.url)('zustand')
  const useSessions = create(() => ({}))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/tooltip': { Tooltip: Passthrough, TooltipContent: () => null, TooltipTrigger: ({ render, children }: { render: React.ReactElement; children?: React.ReactNode }) => React.cloneElement(render, undefined, children) },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true }) },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => null },
    './ReplyFiles': { ReplyFiles: () => null },
  })
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const { emptyView, applyMessage, applyState } = loader.load(loader.source('features/sessions/transcript.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const reply = { id: 'a', role: 'assistant' as const, at: 2_000, startedAt: 1_000, parts: [{ type: 'text' as const, text: '正在修改海报流程' }] }
  let view: SessionView = { ...emptyView('s', '/w'), status: 'running', messages: [reply] }
  const render = async (patch: Partial<SessionView> = {}) => React.act(async () => {
    view = { ...view, ...patch }
    useSessions.setState({ views: { s: view } })
    root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
  })
  const activity = () => container.querySelector('.message-activity')
  await render()
  const originalActivity = activity()
  assert.ok(originalActivity)
  // 引擎先回显补充消息，下一段助手正文还没到；这时可能正在整理上下文。
  view = applyMessage(view, { sessionId: 's', eventSeq: 10, message: { id: 'u-steer-10', role: 'user', at: 3_000, origin: { type: 'steer', state: 'received' }, parts: [{ type: 'text', text: '你改完以后没有文字层和底图层了' }] } })
  view = applyState(view, { sessionId: 's', eventSeq: 10, state: {}, messageTimings: [{ id: reply.id, startedAt: 1_000, endedAt: 3_000 }] })
  await render()
  assert.equal(activity(), originalActivity, '插入补充消息不能卸载运行提示')
  assert.equal(activity()?.querySelector('.message-activity-verb')?.textContent, 'session.activity.working')
  assert.equal(activity()?.querySelector('.message-activity-detail'), null, '刚收到补充消息时不显示等待提示')
  const segment = container.querySelector('[data-message-id="a"] .message-time')
  assert.match(segment?.textContent ?? '', /^session.segmentEndedAt /, '分段结束不能冒充整轮结束')
  assert.equal(container.querySelector('.message-steer')?.textContent, 'session.steer.received')
  // 历史快照可能先带来空助手占位，活动行仍是同一个节点。
  const next = { id: 'a-steer-10', role: 'assistant' as const, at: 3_000, startedAt: 3_000, parts: [] }
  await render({ messages: [...view.messages, next] })
  assert.equal(activity(), originalActivity)
  await render({ messages: [...view.messages.slice(0, -1), { ...next, at: 4_000, parts: [{ type: 'thought', text: '检查分层约束' }] }] })
  assert.equal(activity(), originalActivity)
  assert.equal(activity()?.querySelector('.message-activity-verb')?.textContent, 'session.activity.thinking')
  for (const status of ['idle', 'interrupted', 'error'] as const) {
    await render({ status })
    assert.equal(activity(), null, `运行时进入 ${status} 才停止活动行`)
    await render({ status: 'running' })
    assert.ok(activity())
  }
  await render({ newerCursor: 'older-window' })
  assert.equal(activity(), null, '历史窗口不显示当前运行提示')
  await render({ newerCursor: null, messages: [view.messages[1]] })
  assert.ok(activity(), '只加载到补充用户消息也要显示运行提示')
  await render({ messages: [] })
  assert.ok(activity(), '运行时已启动但正文未到也不能显示为空闲')
})

test('a submitting message appears as a user bubble until the authoritative echo arrives', async t => {
  const dom = createMarkdownDom()
  const { create } = createRequire(import.meta.url)('zustand')
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({
    views: {} as Record<string, SessionView>,
    designCatalogDetail: async () => ({ ref: { id: 'winter-deck' }, name: '冬季旅行手帐', previewUrl: 'https://example.test/cover.png' }),
  }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    // 缩略图会读取附件；这里只关心消息流本身
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: ({ name }: { name: string }) => React.createElement('span', { className: 'attachment-image' }, name) },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true }) },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: ({ streaming }: { streaming: boolean }) => React.createElement('p', { 'data-streaming': streaming }, 'Previous answer') },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { emptyView, applyMessage, applyPage, applyUpdate } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let view: SessionView = { ...emptyView('s', '/w'), design: { templateRef: { id: 'winter-deck' } } as SessionView['design'] }
  const render = async (patch: Partial<SessionView>) => React.act(async () => {
    view = { ...view, ...patch }
    useSessions.setState({ views: { s: view } })
    root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
  })
  const queue: SessionQueueSnapshot = { paused: false, submittingId: 'q1', submittingMessageId: 'recorded-q1', messages: [{ id: 'q1', text: 'First question', attachments: [{ name: 'image.png', path: 'uploads/image.png', isImage: true }] }] }
  await render({ queue })
  const pending = () => container.querySelector('[data-message-id="submitting:q1"]')
  assert.equal(pending()?.getAttribute('data-role'), 'user')
  assert.match(pending()!.textContent!, /First question/)
  assert.match(pending()!.textContent!, /冬季旅行手帐/)
  assert.equal(pending()?.querySelector('img')?.getAttribute('src'), 'https://example.test/cover.png?token=t')
  assert.match(pending()!.textContent!, /image.png/)
  assert.match(pending()!.textContent!, /session.queue.submitting/)
  assert.doesNotMatch(pending()!.textContent!, /composer.activity.preparing/)
  await render({ queue: { ...queue, preparing: true } })
  assert.match(pending()!.textContent!, /composer.activity.preparing/)
  await render({ queue: { ...queue, dispatchingId: 'q1' } })
  assert.match(pending()!.textContent!, /session.queue.submitting/)
  assert.doesNotMatch(container.textContent!, /session.empty/)
  assert.deepEqual(view.messages, [], 'displaying a submission must not create a history record')

  await render({ status: 'running', messages: [{ id: 'previous', role: 'assistant', at: 1, parts: [{ type: 'text', text: 'Previous answer' }] }] })
  assert.equal(container.querySelector('[data-streaming]')?.getAttribute('data-streaming'), 'false', 'submitting the next question does not restart the previous answer animation')
  await render({ newerCursor: 'history' })
  assert.equal(pending(), null, 'the submission belongs at the live tail, not inside older history')

  await render({ newerCursor: null, queue: { paused: true, dispatchingId: 'q1', messages: queue.messages } })
  assert.equal(pending(), null, 'unconfirmed submissions return to the queue for recovery')
  await render({ queue: { ...queue, messages: [{ ...queue.messages[0], steer: { state: 'pending', order: 1 } }] } })
  assert.equal(pending(), null, 'steering still waits for the engine to acknowledge it')

  await render({ queue, messages: [] })
  await render({ queue: { paused: false, messages: [] }, messages: [{ id: 'authoritative', role: 'user', at: 2, parts: [{ type: 'text', text: 'First question' }, { type: 'file', name: 'image.png', uri: 'uploads/image.png' }] }] })
  assert.equal(pending(), null)
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"]').length, 1)
  assert.ok(container.querySelector('[data-message-id="authoritative"]'))
  assert.match(container.querySelector('[data-message-id="authoritative"]')!.textContent!, /冬季旅行手帐/)
  assert.doesNotMatch(container.textContent!, /session.queue.submitting/)

  // 新会话打开时先读到用户消息和助手占位，随后才收到同一条用户消息的实时回显。
  // 直接核对执行中的 DOM，不能等回复完成后刷新历史才检查。
  await render(applyPage(view, {
    session: { id: 's', cwd: '/w', mode: 'auto', status: 'running', createdAt: '', updatedAt: '' },
    messages: [
      { id: 'u-first', queueMessageId: 'q1', role: 'user', at: 2, parts: [{ type: 'text', text: 'hello' }] },
      { id: 'a-first', role: 'assistant', at: 2, parts: [] },
    ],
    toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 10,
  }, 'latest', []))
  await render({ queue: { ...queue, submittingMessageId: 'u-first', messages: [{ id: 'q1', text: 'hello', attachments: [] }] } })
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"]').length, 1, 'history and a still-submitting queue item share one bubble')
  assert.equal(pending(), null)
  assert.match(container.querySelector('[data-message-id="u-first"]')!.textContent!, /session.queue.submitting/)
  await render(applyMessage(view, { sessionId: 's', message: { id: 'u-first', queueMessageId: 'q1', role: 'user', at: 2, parts: [{ type: 'text', text: 'hello' }] }, eventSeq: 11 }))
  await render({ queue: { paused: false, messages: [] } })
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"]').length, 1)
  assert.match(container.querySelector('[data-message-id="u-first"]')!.textContent!, /hello/)
  await render(applyUpdate(view, { sessionId: 's', _meta: { messageId: 'a-first', eventSeq: 12, updateIndex: 0 }, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi!' } } }))
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"]').length, 1)
  assert.equal(container.querySelectorAll('[data-message-id="a-first"]').length, 1)
  assert.equal(view.status, 'running')

  // 同一队列项的上次尝试已留在历史里；重试准备期间显示新的提交占位，不能点亮旧消息。
  const retryQueue: SessionQueueSnapshot = { paused: true, submittingId: 'q1', preparationId: 'prep', messages: [{ id: 'q1', text: 'hello', attachments: [] }] }
  await render({ queue: retryQueue })
  assert.equal(pending(), null, '重试的准备不能把新气泡提前移进聊天区')
  assert.doesNotMatch(container.querySelector('[data-message-id="u-first"]')!.textContent!, /session.queue.submitting/)
  await render({
    queue: { ...retryQueue, submittingMessageId: 'u-retry' },
    messages: [...view.messages, { id: 'u-retry', queueMessageId: 'q1', role: 'user', at: 3, parts: [{ type: 'text', text: 'hello' }] }],
  })
  assert.equal(pending(), null)
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"]').length, 2, 'the previous attempt and the retry remain separate records')
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"] [role="status"]').length, 1)
  assert.doesNotMatch(container.querySelector('[data-message-id="u-first"]')!.textContent!, /session.queue.submitting/)
  assert.match(container.querySelector('[data-message-id="u-retry"]')!.textContent!, /session.queue.submitting/)
  await render({ queue: { paused: true, messages: [] } })
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"] [role="status"]').length, 0)
})

// 消息流按行订阅：流式增量只让正在生成的那条消息重渲染，其它消息的 AssistantMessage 不再被调用。

test('streaming chunks re-render only the message they belong to', async (t) => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createRoot } = await import('react-dom/client')
  let handlers: any
  const renders: Record<string, number> = {}
  const knownFiles: Record<string, unknown> = {}
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    // 缩略图会读取附件；这里只关心消息流本身
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: ({ name }: { name: string }) => React.createElement('span', { className: 'attachment-image' }, name) },
    react: React,
    'react/jsx-runtime': await import('react/jsx-runtime'),
    'react-i18next': fakeTranslation(),
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    zustand: { create },
    'zustand/react/shallow': await import('zustand/react/shallow'),
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true, scrollToBottom: () => true }) },
    '@/services/acp': { onConnection: () => () => {}, connect: async () => ({ request: async () => ({}) }), disconnect() {}, methods, setHandlers: (value: any) => { handlers = value } },
    '@/shared/errors': errors,
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': {
      AssistantMessage: ({ parts, toolCalls, files }: { parts: { text?: string }[]; toolCalls: Record<string, unknown>; files?: unknown }) => {
        const key = parts[0]?.text ?? ''
        renders[key] = (renders[key] ?? 0) + 1
        knownFiles[key] = files
        return React.createElement('p', { 'data-tools': Object.keys(toolCalls).join(',') }, parts.map((part) => part.text).join(''))
      },
    },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { TranscriptView, pickToolCalls } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const tool = (id: string) => ({ id, title: id, status: 'completed' })
  useSessions.setState({
    views: {
      s: {
        ...loader.load(loader.source('features/sessions/transcript.ts')).emptyView('s', '/w'),
        status: 'running',
        files: [{ path: '/w/outputs/report.pptx', operation: 'created', toolCallId: 't1', messageId: 'a1' }],
        messages: [
          { id: 'a1', role: 'assistant', at: 1, parts: [{ type: 'text', text: 'first' }, { type: 'tool_call', toolCallId: 't1' }] },
          { id: 'a2', role: 'assistant', at: 2, parts: [{ type: 'text', text: 'second' }] },
        ],
        toolCalls: { t1: tool('t1'), t2: tool('t2') },
      },
    },
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    dom.close()
  })
  const onOpenFile = () => {}
  const Page = () => {
    const view = useSessions((s: any) => s.views.s)
    return React.createElement(TranscriptView, { view, onOpenFile })
  }
  await React.act(async () => root.render(React.createElement(Page)))
  assert.deepEqual({ ...renders }, { first: 1, second: 1 })
  assert.equal(container.querySelector('p')?.getAttribute('data-tools'), 't1', 'each message receives only the tool calls it references')
  assert.deepEqual(knownFiles.second, [{ path: '/w/outputs/report.pptx', operation: 'created', toolCallId: 't1', messageId: 'a1' }], 'a follow-up reply receives files recorded in earlier replies')

  // 追加到第二条消息：第一条的 AssistantMessage 不重渲染
  await React.act(async () => {
    handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '!' } }, _meta: { messageId: 'a2' } })
    await new Promise(resolve => setTimeout(resolve, 40))
  })
  assert.equal(renders.first, 1)
  assert.equal(renders['second!'], 1)
  assert.equal(container.textContent, 'firstsecond!')

  // 更新一个第一条消息没用到的工具卡片：两条都不重渲染
  await React.act(async () => handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'failed' }, _meta: { messageId: 'a2' } }))
  assert.equal(renders.first, 1)
  // t2 挂到了正在生成的第二条上，所以第二条重渲染一次
  assert.equal(renders['second!'], 2)

  // 更新第一条用到的工具卡片：只有第一条重渲染
  await React.act(async () => handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' }, _meta: { messageId: 'a1' } }))
  assert.equal(renders.first, 2)
  assert.equal(renders['second!'], 2)

  // 工具子集的挑选是纯函数：没有引用工具的消息拿到同一个空对象
  const empty = pickToolCalls({ t1: tool('t1') }, [{ type: 'text', text: 'x' }])
  assert.equal(pickToolCalls({ t1: tool('t1') }, [{ type: 'thought', text: 'y' }]), empty)
  assert.deepEqual(Object.keys(pickToolCalls({ t1: tool('t1'), t2: tool('t2') }, [{ type: 'tool_call', toolCallId: 't2' }])), ['t2'])

  await React.act(async () => {
    handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Background continuation' } }, _meta: { messageId: 'background', messageOrigin: { type: 'notification' } } })
    await new Promise(resolve => setTimeout(resolve, 40))
  })
  assert.equal(container.querySelector('[data-message-id="background"] .message-origin')?.textContent, 'session.backgroundContinuation')

  // 带着唤醒它的任务：一条写明是哪个后台命令，多条只给数量；同一任务先就绪再结束只算一条
  const origin = (tasks: unknown[]) => ({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '.' } }, _meta: { messageId: 'background', messageOrigin: { type: 'notification', tasks } } })
  const download = { type: 'process', subject: '下载 installer', status: 'completed' }
  await React.act(async () => {
    handlers.onUpdate(origin([{ ...download, status: 'matched' }, download]))
    await new Promise(resolve => setTimeout(resolve, 40))
  })
  const notice = () => container.querySelector('[data-message-id="background"] .message-origin')?.textContent
  assert.equal(notice(), 'session.continuation.one task=session.continuation.task kind=session.continuation.kind.process subject=下载 installer status=session.continuation.status.completed')
  await React.act(async () => {
    handlers.onUpdate(origin([download, { type: 'agent', subject: '分析符号', status: 'error' }]))
    await new Promise(resolve => setTimeout(resolve, 40))
  })
  assert.equal(notice(), 'session.continuation.many count=2 kinds=session.continuation.kinds.mixed')
})

// 大纲要求滚到某条消息：消息流先解除贴底锁，再把它滚到顶部留一点空隙，然后清掉目标；目标不在区间里就先按游标换区间

test('a scroll target is honoured by the transcript after unlocking stick-to-bottom, and a missing target loads its page first', async (t) => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createRoot } = await import('react-dom/client')
  const requests: any[] = []
  const stops: number[] = []
  const scrollRef: { current: HTMLElement | null } = { current: null }
  const Scroller = ({ children }: { children?: React.ReactNode }) => React.createElement('div', { className: 'chat-scroll', ref: (el: HTMLElement | null) => { scrollRef.current = el } }, children)
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    // 缩略图会读取附件；这里只关心消息流本身
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: ({ name }: { name: string }) => React.createElement('span', { className: 'attachment-image' }, name) },
    react: React,
    'react/jsx-runtime': await import('react/jsx-runtime'),
    'react-i18next': fakeTranslation(),
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    zustand: { create },
    'zustand/react/shallow': await import('zustand/react/shallow'),
    'use-stick-to-bottom': {
      StickToBottom: Object.assign(Scroller, { Content: Passthrough }),
      useStickToBottomContext: () => ({ scrollRef, isAtBottom: true, escapedFromLock: false, scrollToBottom: () => true, stopScroll: () => { stops.push(Date.now()) } }),
    },
    '@/services/acp': { onConnection: () => () => {}, connect: async () => ({ request: async (method: string, params: unknown) => { requests.push({ method, params }); return { session: { id: 's', cwd: '/w', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' }, messages: [], toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 1 } } }), disconnect() {}, methods, setHandlers() {} },
    '@/shared/errors': errors,
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => null },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  useSessions.setState({
    views: { s: { ...emptyView('s', '/w'), messages: [{ id: 'u1', role: 'user', at: 1, parts: [{ type: 'text', text: 'hi' }] }, { id: 'a1', role: 'assistant', at: 1, parts: [{ type: 'text', text: 'yo' }] }] } },
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    dom.close()
  })
  const Page = () => {
    const view = useSessions((s: any) => s.views.s)
    return React.createElement(TranscriptView, { view, onOpenFile: () => {} })
  }
  await React.act(async () => root.render(React.createElement(Page)))
  const scroller = scrollRef.current!
  const scrolled: ScrollToOptions[] = []
  scroller.scrollTo = ((options: ScrollToOptions) => { scrolled.push(options) }) as typeof scroller.scrollTo
  ;(scroller.querySelector('[data-message-id="u1"]') as HTMLElement).getBoundingClientRect = () => ({ top: 300, bottom: 340, left: 0, right: 0, width: 0, height: 40, x: 0, y: 300, toJSON: () => ({}) })

  // 目标在区间里：不发请求，解锁后滚到消息顶部上方 12px
  await React.act(async () => useSessions.getState().revealMessage('s', 'u1', 'c1'))
  await dom.settle()
  assert.equal(requests.length, 0)
  assert.equal(stops.length, 1)
  assert.deepEqual(scrolled, [{ top: 288, behavior: 'smooth' }])
  assert.equal(useSessions.getState().views.s.scrollTarget, undefined, 'the target is cleared once handled')

  // 目标不在区间里：先从游标往后读一页；页里没有它就放弃
  await React.act(async () => useSessions.getState().revealMessage('s', 'u9', 'c9'))
  await React.act(async () => { for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve)) })
  await dom.settle()
  assert.deepEqual(requests.at(-1).params, { sessionId: 's', limit: 20, cursor: 'c9', direction: 'newer' })
  assert.equal(scrolled.length, 1, 'no scroll when the loaded page does not hold the target')
  assert.equal(useSessions.getState().views.s.scrollTarget, undefined)
})

test('steer footer keeps one message time while distinguishing waiting and unapplied messages', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    // 缩略图会读取附件；这里只关心消息流本身
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: ({ name }: { name: string }) => React.createElement('span', { className: 'attachment-image' }, name) },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/tooltip': { Tooltip: ({ children }: any) => children, TooltipTrigger: ({ render, children }: any) => React.cloneElement(render, {}, children), TooltipContent: () => null },
  })
  const { MessageFooter } = loader.load(loader.source('features/sessions/MessageMetadata.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const resends: string[] = []
  const resendButton = () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'session.steer.sendAsNew')
  const render = async (origin: unknown) => React.act(async () => root.render(React.createElement(MessageFooter, { onResend: (message: { id: string }) => resends.push(message.id), message: { id: 'u', role: 'user', at: 1000, parts: [{ type: 'text', text: 'Instruction' }], origin } })))
  await render({ type: 'steer', state: 'received' })
  assert.match(container.querySelector('.message-steer')!.textContent!, /session.steer.received/)
  assert.equal(resendButton(), undefined)
  assert.equal(container.querySelector('.message-steer time'), null)
  await render({ type: 'steer', state: 'applied', appliedAt: 1500 })
  assert.match(container.querySelector('.message-steer')!.textContent!, /session.steer.applied/)
  assert.equal(resendButton(), undefined)
  assert.equal(container.querySelectorAll('time').length, 1)
  assert.equal(container.querySelector('.message-time')!.getAttribute('datetime'), new Date(1000).toISOString())
  await render({ type: 'steer', state: 'deferred' })
  assert.match(container.querySelector('.message-steer')!.textContent!, /session.steer.deferred/)
  assert.deepEqual(resends, [])
  resendButton()!.click()
  assert.deepEqual(resends, ['u'])
  assert.equal(container.querySelector('.message-steer time'), null)
})

test('an accepted steer links to approvals and injected revision cards, which remount for each interaction version', async t => {
  const dom = createMarkdownDom()
  const { create } = createRequire(import.meta.url)('zustand')
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView> }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const scrolls: string[] = []
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: ({ name }: { name: string }) => React.createElement('span', { className: 'attachment-image' }, name) },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: false, scrollToBottom: (mode: string) => { scrolls.push(mode) } }) },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    './AssistantMessage': { AssistantMessage: () => React.createElement('p', null, 'Working') },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let view: SessionView = {
    ...emptyView('s', '/w'),
    status: 'running',
    messages: [{ id: 'a1', role: 'assistant', at: 1, parts: [{ type: 'tool_call', toolCallId: 't1' }] }],
    toolCalls: { t1: { id: 't1', name: 'Bash', title: 'Bash', kind: 'execute', status: 'in_progress', input: { command: 'pnpm test' } } },
  }
  const render = async (patch: Partial<SessionView>) => React.act(async () => {
    view = { ...view, ...patch }
    useSessions.setState({ views: { s: view } })
    root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
  })
  let renderQuestionCard: ((props: QuestionCardProps) => React.ReactNode) | undefined
  const renderWithCard = () => React.act(async () => {
    useSessions.setState({ views: { s: view } })
    root.render(React.createElement(TranscriptView, { view, onOpenFile() {}, renderQuestionCard }))
  })
  const steer = { id: 'q', text: 'Also update the docs', attachments: [], steer: { state: 'pending' as const, order: 3 } }
  const bubble = () => container.querySelector('[data-message-id="steer:q"]')

  await render({ queue: { paused: false, submittingId: 'q', dispatchingId: 'q', messages: [steer] } })
  assert.equal(bubble(), null, 'the list keeps the row until the engine acknowledges it')
  await render({ queue: { paused: false, messages: [steer] } })
  assert.match(bubble()!.textContent!, /Also update the docs/)
  assert.match(bubble()!.textContent!, /session\.steer\.queued · session\.steer\.waitTool tool=tools\.actions\.command pnpm test/)
  assert.deepEqual(scrolls, [], '插队确认只更新气泡，不主动滚动聊天区')

  await render({ toolCalls: { t1: { ...view.toolCalls.t1, status: 'completed' } } })
  assert.match(bubble()!.textContent!, /session\.steer\.waitModel/)

  const reveals: string[] = []
  window.HTMLElement.prototype.scrollIntoView = function () { reveals.push(this.dataset.interaction!) }
  await render({ ask: { id: 'p', toolCall: { toolCallId: 't2', title: 'Write', name: 'Write' }, options: [], resolve() {} } as unknown as SessionView['ask'] })
  assert.match(bubble()!.textContent!, /session\.steer\.waitApproval/)
  await React.act(async () => { container.querySelector<HTMLButtonElement>('[data-message-id="steer:q"] button')!.click() })
  assert.deepEqual(reveals, ['approval'])

  const submitted: unknown[] = []
  let cancelled = 0
  await React.act(async () => useSessions.setState({ answerQuestion: async (...args: unknown[]) => { submitted.push(args) }, dismissQuestion: () => { cancelled++ } }))
  const Revision = ({ ask, onSubmit, onSkip }: QuestionCardProps) => {
    const [boundVersion] = React.useState(ask.version)
    return React.createElement('section', { 'data-interaction': 'production-revision', 'data-version': boundVersion }, React.createElement('button', { onClick: () => void onSubmit([{ header: '片段修订', question: '修订本段？', selected: ['确认修订方案'] }]) }, '确认修订方案'), React.createElement('button', { onClick: onSkip }, '取消'))
  }
  renderQuestionCard = props => React.createElement(Revision, props)
  view = { ...view, ask: null, question: { requestId: 'revision-request', version: 'v1', questions: [], resolve() {} } }
  await renderWithCard()
  assert.equal(container.querySelector('[data-interaction="question"]'), null)
  assert.equal(container.querySelector('[data-interaction="production-revision"]')?.getAttribute('data-version'), 'v1')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-message-id="steer:q"] button')!.click())
  assert.deepEqual(reveals, ['approval', 'production-revision'])
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-interaction="production-revision"] button')!.click())
  assert.deepEqual(submitted, [['s', [{ header: '片段修订', question: '修订本段？', selected: ['确认修订方案'] }]]])
  view = { ...view, question: { ...view.question!, version: 'v2' } }
  await renderWithCard()
  assert.equal(container.querySelector('[data-interaction="production-revision"]')?.getAttribute('data-version'), 'v2', '同 requestId 的新交互版本不能保留旧确认状态')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-interaction="production-revision"] button:last-child')!.click())
  assert.equal(cancelled, 1)

  await render({ ask: null, question: null, messages: [...view.messages, { id: 'u-steer-9', role: 'user', at: 2, queueMessageId: 'q', parts: [{ type: 'text', text: 'Also update the docs' }] }] })
  assert.equal(bubble(), null, 'the real message replaces the bubble even before the queue snapshot catches up')
  await render({ newerCursor: 'history', messages: view.messages.slice(0, 1) })
  assert.equal(bubble(), null, 'pending steers belong at the live tail only')
})


test('user messages offer edit-and-resend while replies only offer copy', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: () => null },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/tooltip': { Tooltip: ({ children }: any) => children, TooltipTrigger: ({ render, children }: any) => React.cloneElement(render, {}, children), TooltipContent: () => null },
  })
  const { MessageFooter } = loader.load(loader.source('features/sessions/MessageMetadata.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const reused: unknown[] = []
  const onReuse = (value: unknown) => { reused.push(value) }
  const message = { id: 'u', role: 'user', at: 1000, parts: [{ type: 'text', text: 'Use react' }, { type: 'file', name: 'shot.png', uri: 'file:///w/.monkeyai/uploads/attachment-1/1-shot.png' }] }
  const render = async (value: unknown, onReuse?: (message: unknown) => void) => React.act(async () => root.render(React.createElement(MessageFooter, { message: value, onReuse })))
  await render(message, onReuse)
  const button = container.querySelector<HTMLButtonElement>('[aria-label="session.reuseMessage"]')
  assert.ok(button)
  await React.act(async () => { button!.click() })
  assert.deepEqual(reused, [message], 'the whole message goes back so text and attachments are restored together')
  await render(message)
  assert.equal(container.querySelector('[aria-label="session.reuseMessage"]'), null, 'no entry without a composer to receive it')
  await render({ ...message, id: 'a', role: 'assistant' }, onReuse)
  assert.equal(container.querySelector('[aria-label="session.reuseMessage"]'), null, 'replies are not user input')
  assert.ok(container.querySelector('[aria-label="session.copyMessage"]'))
})

test('user messages render @path references as chips that open the workspace file, keeping the raw text', async t => {
  const dom = createMarkdownDom()
  const { create } = createRequire(import.meta.url)('zustand')
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView>, designCatalogDetail: async () => null }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: ({ name }: { name: string }) => React.createElement('span', null, name) },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true }) },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => null },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const text = 'Fix @src/app.ts, then @"my docs/notes.md" and @src/ plus me@example.com'
  const view: SessionView = { ...emptyView('s', '/w'), messages: [{ id: 'u1', role: 'user', at: 1, parts: [{ type: 'text', text }] }] }
  useSessions.setState({ views: { s: view } })
  const opened: string[] = []
  await React.act(async () => root.render(React.createElement(TranscriptView, { view, onOpenFile() {}, onOpenWorkspaceFile: (path: string) => opened.push(path) })))
  const bubble = container.querySelector('[data-message-id="u1"]')!
  assert.equal(bubble.textContent, text, 'the raw text is preserved for copying')
  const chips = [...bubble.querySelectorAll('[data-mention]')]
  assert.deepEqual(chips.map(chip => [chip.tagName, chip.getAttribute('data-mention')]), [['BUTTON', 'src/app.ts'], ['BUTTON', 'my docs/notes.md'], ['SPAN', 'src/']], 'files are clickable, directories are only marked')
  await React.act(async () => { (chips[0] as HTMLButtonElement).click() })
  assert.deepEqual(opened, ['src/app.ts'])
  await React.act(async () => root.render(React.createElement(TranscriptView, { view, onOpenFile() {} })))
  assert.ok(container.querySelectorAll('[data-mention]').length === 3 && !container.querySelector('button[data-mention]'), 'without an open handler the chips are plain marks')
})

test('office/pdf attachment chips open the workspace preview, other files stay plain', async t => {
  const dom = createMarkdownDom()
  const { create } = createRequire(import.meta.url)('zustand')
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView>, designCatalogDetail: async () => null }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, args: { url: string }) => name === 'design_resource_media' ? { url: `${args.url}?token=t`, expiresAt: '' } : ({}) },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: ({ name }: { name: string }) => React.createElement('span', null, name) },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true }) },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => null },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const view: SessionView = { ...emptyView('s', '/w'), messages: [{ id: 'u1', role: 'user', at: 1, parts: [
    { type: 'file', name: '报告.xlsx', uri: '.monkeyai/uploads/attachment-1/1-report.xlsx' },
    { type: 'file', name: 'deck.pptx', uri: '.monkeyai/uploads/attachment-1/2-deck.pptx' },
    { type: 'file', name: 'notes.txt', uri: '.monkeyai/uploads/attachment-1/3-notes.txt' },
  ] }] }
  useSessions.setState({ views: { s: view } })
  const opened: Array<[string, string | undefined]> = []
  await React.act(async () => root.render(React.createElement(TranscriptView, { view, onOpenFile() {}, onOpenWorkspaceFile: (path: string, options?: { label?: string }) => opened.push([path, options?.label]) })))
  const bubble = container.querySelector('[data-message-id="u1"]')!
  assert.equal(bubble.querySelector('[aria-label="报告.xlsx"]')!.tagName, 'BUTTON')
  assert.equal(bubble.querySelector('[aria-label="deck.pptx"]')!.tagName, 'BUTTON')
  assert.equal(bubble.querySelector('[aria-label="notes.txt"]')!.tagName, 'DIV', 'non-office attachments stay plain marks')
  await React.act(async () => { (bubble.querySelector('[aria-label="报告.xlsx"]') as HTMLButtonElement).click() })
  assert.deepEqual(opened, [['.monkeyai/uploads/attachment-1/1-report.xlsx', '报告.xlsx']], 'opens the workspace path with the original attachment name as label')
})

// 远程目标先上传附件再入队：入队确认前，用户发出的内容要立刻在消息流里占位并显示上传进度，不能让输入框清空后一片空白。
test('创建交接保留已展示的首条消息和上传进度', async t => {
  const dom = createMarkdownDom()
  const { create } = createRequire(import.meta.url)('zustand')
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView> }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    // 占位里的图片要走宿主预览：这里把来源种类记在 DOM 上核对
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: ({ name, source }: { name: string; source: { kind: string } }) => React.createElement('span', { className: 'attachment-image', 'data-kind': source.kind }, name) },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }), useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true, scrollToBottom: async () => {} }) },
    './store': { useSessions },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: () => React.createElement('p', null, 'Reply') },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => React.createElement('span', { className: 'activity' }, 'activity') },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let view: SessionView = emptyView('s', '/w')
  const render = async (patch: Partial<SessionView>) => React.act(async () => {
    view = { ...view, ...patch }
    useSessions.setState({ views: { s: view } })
    root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
  })
  const submission = { id: 'q1', text: 'Review this', attachments: [{ name: 'report.pdf', uri: 'monkeyai-upload-source:report' }, { name: 'shot.png', uri: 'monkeyai-upload-source:shot' }, { name: 'old.png', uri: 'old.png', fileRef: { serverId: 'srv', userId: 'u', machineId: 'm', sessionId: 's', path: 'old.png' } }] }
  await render({ sending: true, submission, initializing: true })
  const local = () => container.querySelector('[data-message-id="submission:q1"]')
  assert.equal(local()?.getAttribute('data-role'), 'user')
  assert.match(local()!.textContent!, /Review this/)
  assert.match(local()!.textContent!, /report.pdf/)
  assert.match(local()!.querySelector('[role="status"]')!.textContent!, /session.queue.submitting/)
  assert.doesNotMatch(container.textContent!, /session.empty/)
  const kinds = Object.fromEntries([...local()!.querySelectorAll('.attachment-image')].map(node => [node.textContent, node.getAttribute('data-kind')]))
  assert.deepEqual(kinds, { 'shot.png': 'host', 'old.png': 'workspace' }, 'local files preview through the host like the composer thumbnail; reused device files go to the device')

  await render({ submission: { ...submission, upload: { index: 1, count: 2, sent: 3 * 1024 * 1024, total: 10 * 1024 * 1024 } } })
  assert.match(local()!.querySelector('[role="status"]')!.textContent!, /session.queue.uploadingMany index=1 count=2 sent=3.0 MB total=10.0 MB/)
  await render({ submission: { ...submission, upload: { index: 1, count: 1, sent: 0, total: 512 } } })
  assert.match(local()!.querySelector('[role="status"]')!.textContent!, /session.queue.uploading .*sent=0 B total=512 B/)
  // 最后一个字节也确认后，剩下的是完成受理和入队：回到普通的「正在发送」
  await render({ submission: { ...submission, upload: { index: 2, count: 2, sent: 512, total: 512 } } })
  assert.match(local()!.querySelector('[role="status"]')!.textContent!, /session.queue.submitting/)

  // 运行中发送：占位排在这一轮的活动行之后，这条消息会进待发送列表，不是对当前回复的打断
  await render({ status: 'running', messages: [{ id: 'a1', role: 'assistant', at: 1, parts: [{ type: 'text', text: 'Reply' }] }] })
  const activity = container.querySelector('.message-activity-slot')!
  assert.ok(activity, 'the live reply keeps its activity line while a local submission waits')
  assert.equal(activity.compareDocumentPosition(local()!) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING)
  await render({ status: 'idle', messages: [] })

  // 队列记下这条消息后由队列气泡接手，同一条消息只显示一个气泡
  await render({ queue: { paused: false, submittingId: 'q1', preparationId: 'prep', messages: [{ id: 'q1', text: 'Review this', attachments: [{ name: 'report.pdf', path: 'uploads/report.pdf', isImage: false }] }] } })
  assert.equal(local(), null)
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"]').length, 1)
  assert.ok(container.querySelector('[data-message-id="submitting:q1"]'))

  await render({ queue: undefined, submission: undefined, sending: false })
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"]').length, 0)
  await render({ submission, newerCursor: 'history' })
  assert.equal(local(), null, 'the placeholder belongs at the live tail, not inside older history')
  assert.deepEqual(view.messages, [], 'the placeholder never creates a history record')

  // 引擎回显比入队回执先到：历史里已有这条消息时占位让位，不出现两个气泡
  await render({ newerCursor: null, submission, queue: { paused: false, messages: [] }, messages: [{ id: 'u1', queueMessageId: 'q1', role: 'user', at: 2, parts: [{ type: 'text', text: 'Review this' }] }] })
  assert.equal(local(), null)
  assert.equal(container.querySelectorAll('.chat-message[data-role="user"]').length, 1)
})

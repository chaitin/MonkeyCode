/**
 * [INPUT]: 依赖任务停止记录、消息流与隔离 DOM。
 * [OUTPUT]: 验证停止提示的历史区间、双语文案及实时和恢复后的去重。
 * [POS]: 用户停止操作的展示回归，不从任务状态推断用户行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { SessionTask } from '@monkeyai/protocol'
import type { SessionView } from '../src/features/sessions/types.ts'
import { taskStopNotices } from '../src/features/sessions/task-stop-notices.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const task: SessionTask = { id: 'process', type: 'process', status: 'stopped', subject: '启动 Python 后端服务', background: true, toolCallId: 'call', startedAt: 10, finishedAt: 150 }
const messages: SessionView['messages'] = [
  { id: 'a1', role: 'assistant', at: 100, startedAt: 50, endedAt: 100, parts: [{ type: 'text', text: '已启动' }] },
  { id: 'u2', role: 'user', at: 200, parts: [{ type: 'text', text: '下一步' }] },
  { id: 'a2', role: 'assistant', at: 250, startedAt: 210, endedAt: 250, parts: [{ type: 'text', text: '继续工作' }] },
]

test('manual stop notices stay in their history interval and do not infer user actions from task status', () => {
  const view = { tasks: [task], messages, olderCursor: null, newerCursor: null }
  assert.equal(taskStopNotices(view).size, 0)
  const stopped = { ...task, userStops: [150, 280] }
  const positions = taskStopNotices({ ...view, tasks: [stopped] })
  assert.deepEqual([...positions.keys()], [0, 2])
  assert.equal([...positions.values()].flat().length, 2)
  assert.equal(taskStopNotices({ ...view, tasks: [stopped], messages: messages.slice(1), olderCursor: 'older' }).get(1)?.[0].at, 280)
  assert.deepEqual([...taskStopNotices({ ...view, tasks: [stopped], newerCursor: 'newer' }).values()].flat().map(notice => notice.at), [150])
  assert.deepEqual([...taskStopNotices({ ...view, tasks: [{ ...stopped, status: 'running' }] }).keys()], [0, 2], 'resuming a sub-agent does not erase earlier user actions')
})

test('manual stops use the existing divider without automatic continuation in both languages', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createInstance } = await import('i18next')
  for (const language of ['zh-CN', 'en-US']) {
    const i18n = createInstance()
    const loader = createSourceLoader({
      'react-i18next': { useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) },
      '@hugeicons/react': { HugeiconsIcon: () => null },
      '@hugeicons/core-free-icons': {},
    })
    const resource = loader.load(loader.source('shared/i18n/locales/' + language + '.ts')).default
    await i18n.init({ lng: language, resources: { [language]: { translation: resource } }, interpolation: { escapeValue: false } })
    const { ContinuationNotice } = loader.load(loader.source('features/sessions/ContinuationNotice.tsx'))
    for (const type of ['process', 'agent'] as const) {
      const props = { tasks: [{ type, subject: task.subject, status: 'stopped' }], stoppedByUser: true }
      const markup = renderToStaticMarkup(React.createElement(ContinuationNotice, props))
      assert.match(markup, /class="message-origin" role="note"/)
      assert.ok(markup.includes(resource.session.continuation.status.userStopped))
      assert.ok(markup.includes(resource.session.taskStoppedHint))
      const visible = markup.match(/<span>(.*?)<\/span>/)?.[1] ?? ''
      assert.ok(visible.includes(task.subject))
      assert.doesNotMatch(visible, /自动继续|continuing/i)
    }
    const normal = renderToStaticMarkup(React.createElement(ContinuationNotice, { tasks: [{ type: 'process', subject: 'build', status: 'completed' }] }))
    assert.match(normal, language === 'zh-CN' ? /自动继续/ : /continuing/)
  }
})

test('live and restored transcripts show confirmed stops once without fabricating replies or replacing activity', async t => {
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
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    './AssistantMessage': { AssistantMessage: ({ parts }: { parts: { text?: string }[] }) => React.createElement('p', null, parts.map(part => part.text).join('')) },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => React.createElement('div', { 'data-footer': '' }), MessageActivity: () => React.createElement('div', { 'data-activity': '' }) },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const render = async (tasks: SessionTask[], patch: Partial<SessionView> = {}) => {
    const view = { ...emptyView('s', '/w'), messages, tasks, ...patch }
    await React.act(async () => {
      useSessions.setState({ views: { s: view } })
      root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
    })
    return view
  }
  await render([task])
  assert.equal(container.querySelector('.message-origin'), null)
  const stopped = { ...task, userStops: [150] }
  const view = await render([stopped])
  const original = structuredClone(view.messages)
  assert.equal(container.querySelectorAll('.message-origin').length, 1)
  assert.match(container.querySelector('.message-origin')!.textContent!, /userStopped/)
  assert.equal(container.querySelector('[data-message-id="a1"]')!.nextElementSibling?.className, 'message-origin')
  assert.equal(container.querySelector('.message-origin')!.nextElementSibling?.getAttribute('data-message-id'), 'u2')
  assert.equal(container.querySelectorAll('[data-footer]').length, 3, 'the divider has no assistant footer')
  await render(structuredClone([stopped]))
  assert.equal(container.querySelectorAll('.message-origin').length, 1)
  await render([stopped], { status: 'running' })
  assert.ok(container.querySelector('[data-activity]'), 'the parent turn remains visibly active')
  assert.deepEqual(view.messages, original)
})

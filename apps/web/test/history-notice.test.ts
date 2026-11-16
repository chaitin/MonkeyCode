/**
 * [INPUT]: 真实转录转换、消息分组、助手与历史视图，以及隔离 DOM。
 * [OUTPUT]: 验证提醒非阻塞、同回复去重、历史回放、折叠外可见、复制隔离与纯文本安全。
 * [POS]: 历史兼容提醒的客户端回归；不连接真实运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { SessionHistoryPage } from '@monkeyai/protocol'
import type { SessionNotification } from '@agentclientprotocol/sdk'
import { applyPage, applyUpdate, emptyView } from '../src/features/sessions/transcript.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { SessionView } from '../src/features/sessions/types.ts'

const notice = (text: string, seq: number, messageId = 'a1'): SessionNotification => ({
  sessionId: 's',
  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, _meta: { historyNotice: true } },
  _meta: { messageId, eventSeq: seq, updateIndex: 0 },
})
const text = (value: string, seq: number): SessionNotification => ({
  sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } },
  _meta: { messageId: 'a1', eventSeq: seq, updateIndex: 0 },
})

test('历史提醒独立保留、同回复去重且不阻塞正文或改变运行状态', () => {
  const message = '部分旧思考未发送，对话和已保存的工具结果仍保留。'
  const initial: SessionView = { ...emptyView('s', '/w'), status: 'running' }
  assert.deepEqual(applyUpdate(initial, notice(' \n', 1)).messages, [])
  let view = applyUpdate(initial, notice(message, 2))
  view = applyUpdate(view, text('继续', 3))
  view = applyUpdate(view, notice(message, 4))
  view = applyUpdate(view, text('完成', 5))
  assert.equal(view.status, 'running')
  assert.equal(view.error, undefined)
  assert.deepEqual(view.messages[0].parts, [{ type: 'history_notice', text: message }, { type: 'text', text: '继续完成' }])
  const page: SessionHistoryPage = {
    session: { id: 's', cwd: '/w', mode: 'auto', status: 'running', createdAt: '', updatedAt: '' },
    messages: view.messages, toolCalls: {}, eventSeq: 5, olderCursor: null, newerCursor: null,
  }
  const restored = applyPage(emptyView('s', '/w'), page, 'latest', [])
  assert.deepEqual(restored.messages[0].parts, view.messages[0].parts)
  assert.deepEqual(applyUpdate(restored, notice(message, 6)).messages[0].parts, view.messages[0].parts)
  view = applyUpdate(view, notice(message, 7, 'a2'))
  assert.equal(view.messages[1].parts[0].type, 'history_notice', '新回复仍可收到同文提醒')
  const older = applyUpdate({ ...initial, newerCursor: 'older' }, notice(message, 8))
  assert.equal(older.newMessages, true)
  assert.deepEqual(older.messages, [])
})

test('提醒在执行过程折叠外保持可见，不进入复制正文，独立记录不显示空页脚', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView> }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/tooltip': {
      Tooltip: Passthrough, TooltipContent: () => null,
      TooltipTrigger: ({ render, children }: { render: React.ReactElement; children?: React.ReactNode }) => React.cloneElement(render, undefined, children),
    },
    'use-stick-to-bottom': {
      StickToBottom: Object.assign(Passthrough, { Content: Passthrough }),
      useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true, scrollToBottom: async () => {}, stopScroll() {} }),
    },
    './store': { useSessions },
    './useMessageFiles': { useMessageFiles: () => undefined },
    './ActivityViewport': { ActivityViewport: Passthrough },
    '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('p', null, text) },
    '@/shared/markdown/MarkdownFile': { MarkdownFileContext: React.createContext(null), FileReference: Passthrough },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: () => null },
    './SubagentStep': { SubagentStep: () => null },
    './ReplyFiles': { ReplyFiles: () => null },
    './GeneratedImage': { GeneratedImage: () => null },
    './GeneratedVideo': { GeneratedVideo: () => null, GeneratingVideo: () => null },
    './generation-copy': { useGenerationCopy: () => (_key: string, fallback: string) => fallback },
  })
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx')) as typeof import('../src/features/sessions/TranscriptView.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  let copied = ''
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { copied = value } } })
  const message = '部分旧思考未发送。<img src=x onerror=alert(1)>'
  let view: SessionView = {
    ...emptyView('s', '/w'), status: 'idle',
    messages: [
      { id: 'standalone', role: 'assistant', at: 1, endedAt: 2, parts: [{ type: 'history_notice', text: message }] },
      { id: 'reply', role: 'assistant', at: 3, endedAt: 4, parts: [
        { type: 'text', text: '正在检查' },
        { type: 'thought', text: '执行过程' },
        { type: 'history_notice', text: message },
        { type: 'text', text: '最终答复' },
      ] },
    ],
  }
  const render = async () => {
    await React.act(async () => {
      useSessions.setState({ views: { s: view } })
      root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
    })
  }
  await render()
  const standalone = container.querySelector('[data-message-id="standalone"]')!
  assert.equal(standalone.getAttribute('data-role'), 'system')
  assert.equal(standalone.querySelector('.message-footer'), null)
  const reply = container.querySelector('[data-message-id="reply"]')!
  const reminder = reply.querySelector('.message-history-notice')!
  assert.equal(reminder.textContent, message)
  assert.equal(reminder.getAttribute('role'), 'note')
  assert.equal(reminder.closest('.completed-reply-history'), null, '提醒不能藏进执行过程')
  assert.equal(container.querySelector('img'), null, '引擎原文不能变成 HTML')
  const copy = reply.querySelector<HTMLButtonElement>('.message-copy')!
  await React.act(async () => copy.click())
  assert.equal(copied, '最终答复')
  const toggle = reply.querySelector<HTMLButtonElement>('.completed-reply-history > .execution-summary')!
  await React.act(async () => toggle.click())
  await React.act(async () => copy.click())
  assert.equal(copied, '正在检查\n\n最终答复')
  view = { ...view, status: 'running', messages: view.messages.map(item => item.id === 'reply' ? { ...item, endedAt: undefined } : item) }
  await render()
  assert.equal(container.querySelectorAll('.message-history-notice').length, 2)
  assert.equal(container.querySelector('[role="alert"]'), null, '提醒不显示为错误')
})

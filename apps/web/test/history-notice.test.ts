/**
 * [INPUT]: 真实转录转换、消息分组、助手与历史视图，以及隔离 DOM。
 * [OUTPUT]: 验证提醒不进入会话页，投影仍保留原文，且不阻塞正文或改变运行状态。
 * [POS]: 历史兼容提醒的客户端回归；不连接真实运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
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

test('提醒不进入回复，投影仍保留原文，且不阻塞正文或改变运行状态', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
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
  const { AssistantMessage } = loader.load(loader.source('features/sessions/AssistantMessage.tsx')) as typeof import('../src/features/sessions/AssistantMessage.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const message = '部分旧思考未发送。<img src=x onerror=alert(1)>'
  const parts = [
    { type: 'text' as const, text: '正在检查' },
    { type: 'thought' as const, text: '执行过程' },
    { type: 'history_notice' as const, text: message },
    { type: 'text' as const, text: '最终答复' },
  ]
  const render = async (completed: boolean) => {
    await React.act(async () => {
      root.render(React.createElement(AssistantMessage, { parts, toolCalls: {}, completed, streaming: !completed, running: !completed }))
    })
  }
  await render(true)
  assert.equal(container.querySelector('.message-history-notice'), null)
  assert.equal(container.textContent?.includes(message), false)
  assert.equal(container.textContent?.includes('最终答复'), true)
  assert.equal(container.querySelector('img'), null, '引擎原文不能变成 HTML')
  await render(false)
  assert.equal(container.querySelector('.message-history-notice'), null)
  assert.equal(container.querySelector('[role="alert"]'), null, '提醒不显示为错误')
})

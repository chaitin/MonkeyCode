import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import * as errors from '../src/shared/errors.ts'

// 消息流按行订阅：流式增量只让正在生成的那条消息重渲染，其它消息的 AssistantMessage 不再被调用。

test('streaming chunks re-render only the message they belong to', async (t) => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createRoot } = await import('react-dom/client')
  let handlers: any
  const renders: Record<string, number> = {}
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    react: React,
    'react/jsx-runtime': await import('react/jsx-runtime'),
    'react-i18next': fakeTranslation(),
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    zustand: { create },
    'zustand/react/shallow': await import('zustand/react/shallow'),
    'use-stick-to-bottom': { StickToBottom: Object.assign(Passthrough, { Content: Passthrough }) },
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }), disconnect() {}, methods, setHandlers: (value: any) => { handlers = value } },
    '@/shared/errors': errors,
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/tool-call/presentation': { describeTool: () => ({ action: 'command' }) },
    './AssistantMessage': {
      AssistantMessage: ({ parts, toolCalls }: { parts: { text?: string }[]; toolCalls: Record<string, unknown> }) => {
        const key = parts[0]?.text ?? ''
        renders[key] = (renders[key] ?? 0) + 1
        return React.createElement('p', { 'data-tools': Object.keys(toolCalls).join(',') }, parts.map((part) => part.text).join(''))
      },
    },
    './ReplyFiles': { ReplyFiles: () => null },
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { TranscriptView, pickToolCalls } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const tool = (id: string) => ({ id, title: id, status: 'completed' })
  useSessions.setState({
    views: {
      s: {
        ...loader.load(loader.source('features/sessions/transcript.ts')).emptyView('s', '/w'),
        status: 'running',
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

  // 追加到第二条消息：第一条的 AssistantMessage 不重渲染
  await React.act(async () => handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '!' } }, _meta: { messageId: 'a2' } }))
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
})

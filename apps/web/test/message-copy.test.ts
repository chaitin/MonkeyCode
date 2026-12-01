/**
 * [INPUT]: 真实转录、助手正文、折叠组件与页脚，隔离 DOM、会话状态与剪贴板替身。
 * [OUTPUT]: 验证复制范围随最外层过程开合、搜索展开与重挂变化，复制助手示例时保留示例中的设计偏好，引用最终正文不展开过程，只有引用过程内正文才展开；内部步骤和其他消息保持独立。
 * [POS]: 消息复制的跨组件交互回归；保留真实展开状态传递，不连接运行时或读取文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { SessionView } from '../src/features/sessions/types.ts'

test('message copying follows only the outer process through toggles, search and remounts', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView> }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children)
  const loader = createSourceLoader({
    './ChatForkButton': { ChatForkButton: () => null },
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
    '@/shared/markdown/Markdown': { Markdown: ({ text, className }: { text: string; className?: string }) => React.createElement('p', { className }, text) },
    '@/shared/markdown/MarkdownFile': { MarkdownFileContext: React.createContext(null), FileReference: Passthrough },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => React.createElement('div', null, '工具返回') },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: () => null },
    './SubagentStep': { SubagentStep: () => null },
    './ReplyFiles': { ReplyFiles: () => null },
    './GeneratedImage': { GeneratedImage: () => null },
    './GeneratedVideo': { GeneratedVideo: () => null, GeneratingVideo: () => null },
    './generation-copy': { useGenerationCopy: () => (_key: string, fallback: string) => fallback },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts')) as typeof import('../src/features/sessions/transcript.ts')
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx')) as typeof import('../src/features/sessions/TranscriptView.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text) } } })
  const answer = '**最终答复**\n\n[下载图片](./result.jpg)\n\nDesign preferences:\nVisual style “Nord”.'
  const whole = '开始检查。\n\n' + answer
  const messages: SessionView['messages'] = ['a', 'b'].map(id => ({
    id, role: 'assistant', at: 1000, endedAt: 2000,
    parts: [
      { type: 'text', text: '开始检查。' },
      { type: 'thought', text: '内部思考' },
      { type: 'tool_call', toolCallId: 'read' },
      { type: 'text', text: answer },
    ],
  }))
  let view: SessionView = {
    ...emptyView('s', '/w'), messages,
    toolCalls: { read: { id: 'read', name: 'Read', title: '读取文件', status: 'completed', input: { file_path: '/w/note.md' }, output: '工具返回' } },
  }
  const render = async (patch: Partial<SessionView> = {}) => {
    view = { ...view, ...patch }
    await React.act(async () => {
      useSessions.setState({ views: { [view.id]: view } })
      root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
    })
  }
  const row = (id = 'a') => container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
  const outer = (id = 'a') => row(id).querySelector<HTMLButtonElement>('.completed-reply-history > .execution-summary')!
  const click = async (button: HTMLButtonElement) => { assert.ok(button); await React.act(async () => button.click()) }
  const copy = async (expected: string, id = 'a') => {
    await click(row(id).querySelector<HTMLButtonElement>('.message-copy')!)
    assert.equal(copied.at(-1), expected)
  }

  await render()
  assert.equal(outer().getAttribute('aria-expanded'), 'false')
  await copy(answer)
  const finalStart = whole.replace(/\s+/gu, ' ').indexOf('最终答复')
  for (const id of ['a', 'b']) {
    await render({ searchMatch: { messageId: id, source: 'quote', query: '最终答复', occurrence: 0, start: finalStart, end: finalStart + 4 } })
    assert.equal(outer(id).getAttribute('aria-expanded'), 'false', '引用最终正文不打开执行过程')
    await copy(answer, id)
  }
  await render({ searchMatch: { messageId: 'a', source: 'quote', query: '', occurrence: 0, start: 0, end: 0 } })
  assert.equal(outer().getAttribute('aria-expanded'), 'false', '整条引用不打开执行过程')
  await render({ searchMatch: { messageId: 'a', source: 'quote', query: '开始', occurrence: 0, start: 0, end: 2 } })
  assert.equal(outer().getAttribute('aria-expanded'), 'true', '仅定位折叠过程内的正文时才展开')
  await copy(whole)
  await click(outer())
  await render({ searchMatch: undefined })
  await click(outer())
  assert.equal(outer().getAttribute('aria-expanded'), 'true')
  await copy(whole)
  await copy(answer, 'b')

  const detail = row().querySelector<HTMLButtonElement>('.execution-tool-trigger')!
  await click(detail)
  assert.equal(detail.getAttribute('aria-expanded'), 'true')
  await copy(whole)
  await click(outer())
  await copy(answer)
  await click(outer())
  assert.equal(detail.getAttribute('aria-expanded'), 'true', '收起外层不清空内层选择')
  await copy(whole)
  await click(detail)
  await copy(whole)
  await click(outer())

  await render({ searchMatch: { messageId: 'a', query: '开始', occurrence: 0, start: 0, end: 2 } })
  assert.equal(outer().getAttribute('aria-expanded'), 'true', '搜索展开也同步给复制按钮')
  await copy(whole)
  await click(outer())
  await copy(answer)
  await render({ searchMatch: undefined })
  await copy(answer)

  await click(outer())
  await render({ messages: messages.map(message => message.id === 'a' ? { ...message, endedAt: undefined } : message) })
  assert.equal(outer(), null, '未完成回复没有整轮折叠入口')
  await copy(whole)
  await render({ messages })
  assert.equal(outer().getAttribute('aria-expanded'), 'false', '折叠入口重挂时清除旧展开状态')
  await copy(answer)

  await click(outer())
  await render({ id: 'another-session' })
  assert.equal(outer().getAttribute('aria-expanded'), 'false', '切换会话后重新默认收起')
  await copy(answer)
})

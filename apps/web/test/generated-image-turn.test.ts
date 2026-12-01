/**
 * [INPUT]: 真实轮次、转录、助手消息和图片组，图片内容与宿主边界使用隔离替身。
 * [OUTPUT]: 验证单轮末尾唯一图片组、顺序去重、默认与手动选择在补早页、换锚点和分页卸载恢复后保留、折叠前后 DOM 身份及会话隔离。
 * [POS]: 汇总接线回归，不读取文件、不调用生图模型，不替代真实媒体浏览器验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { StoredMessage } from '@monkeyai/protocol'
import type { ToolCallView } from '../src/entities/tool-call/types.ts'
import type { SessionView } from '../src/features/sessions/types.ts'
import { turnImageGroups } from '../src/features/sessions/generated-image.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const image = (id: string): ToolCallView => ({ id, name: 'media_generate_image', title: '生成图片', status: 'completed' })
const assistant = (id: string, ids: string[], turnId?: string): StoredMessage => ({
  id, role: 'assistant', at: 1000, turnId,
  parts: [
    { type: 'text', text: id + ' 开始' },
    ...ids.flatMap(toolCallId => [{ type: 'tool_call' as const, toolCallId }, { type: 'text' as const, text: toolCallId + ' 之后的文字' }]),
    { type: 'text', text: id + ' 最终答复' },
  ],
})

test('真实同轮跨消息汇总，顺序去重并锚定本轮最后一条助手消息', () => {
  const toolCalls = { one: image('one'), two: image('two'), three: { ...image('three'), name: 'media_edit_image' }, other: image('other'), read: { ...image('read'), name: 'Read' } }
  const messages: StoredMessage[] = [
    assistant('intro', [], 'turn'),
    { id: 'user', role: 'user', at: 1, turnId: 'turn', parts: [{ type: 'tool_call', toolCallId: 'other' }] },
    assistant('first', ['one', 'read', 'two', 'one'], 'turn'),
    assistant('continued', ['three', 'two'], 'turn'),
    assistant('closing', [], 'turn'),
    { id: 'notice', role: 'assistant', at: 2, turnId: 'turn', parts: [{ type: 'error', reason: 'fixture' }] },
    assistant('next', ['other'], 'next-turn'),
  ]
  const groups = turnImageGroups(messages, toolCalls)
  assert.deepEqual(groups.map(group => [group.messageId, group.calls.map(call => call.id)]), [
    ['closing', ['one', 'two', 'three']],
    ['next', ['other']],
  ])
  assert.equal(groups[0]!.key, 'turn:turn')
  assert.equal(groups[0]!.messageId, 'closing', '系统信息行不抢占图片组锚点')
})

test('缺少真实轮次的旧消息仅汇总自身，不把相邻回复误合并', () => {
  const toolCalls = { one: image('one'), two: image('two') }
  const messages = [assistant('old-one', ['one', 'one']), assistant('old-two', ['two'])]
  const groups = turnImageGroups(messages, toolCalls)
  assert.deepEqual(groups.map(group => [group.messageId, group.calls.map(call => call.id)]), [['old-one', ['one']], ['old-two', ['two']]])
  assert.deepEqual(groups.map(group => group.key), ['message:old-one', 'message:old-two'])
})

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView> }))
  const Pass = ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children)
  const loader = createSourceLoader({
    './ChatForkButton': { ChatForkButton: () => null },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    'use-stick-to-bottom': {
      StickToBottom: Object.assign(Pass, { Content: Pass }),
      useStickToBottomContext: () => ({ scrollRef: { current: null }, isAtBottom: true, scrollToBottom: async () => {}, stopScroll() {} }),
    },
    './store': { useSessions },
    './useMessageFiles': { useMessageFiles: () => undefined },
    './ActivityViewport': { ActivityViewport: Pass },
    './ExecutionReveal': { ExecutionReveal: Pass },
    '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('p', null, text) },
    '@/shared/markdown/MarkdownFile': { MarkdownFileContext: React.createContext(null), FileReference: Pass },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: () => null },
    './SubagentStep': { SubagentStep: () => null },
    './GeneratedVideo': { GeneratedVideo: () => null, GeneratingVideo: () => null },
    './GeneratedImage': { GeneratedImage: ({ call, variant, selected, onSelect }: { call: ToolCallView; variant?: string; selected?: boolean; onSelect?: () => void }) => variant === 'thumbnail'
      ? React.createElement('button', { className: 'message-generated-image-thumbnail', 'data-image-call': call.id, 'aria-pressed': selected, onClick: onSelect }, call.id)
      : React.createElement('section', { className: 'message-generated-image', 'data-image-call': call.id }, call.id) },
  })
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts')) as typeof import('../src/features/sessions/transcript.ts')
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx')) as typeof import('../src/features/sessions/TranscriptView')
  const rootElement = document.createElement('div')
  document.body.append(rootElement)
  const root = createRoot(rootElement)
  t.after(async () => { await React.act(async () => root.unmount()); rootElement.remove(); dom.close() })
  let view: SessionView = { ...emptyView('s', '/w'), status: 'running', messages: [assistant('first', ['one', 'two', 'one'], 'turn')], toolCalls: { one: image('one'), two: image('two') } }
  const render = async (patch: Partial<SessionView> = {}) => {
    view = { ...view, ...patch }
    await React.act(async () => {
      useSessions.setState({ views: { [view.id]: view } })
      root.render(React.createElement(TranscriptView, { view, onOpenFile() {} }))
    })
  }
  const galleryIn = (id: string) => rootElement.querySelector<HTMLElement>('[data-message-id="' + id + '"] .message-generated-images')
  const buttonsIn = (id: string) => [...galleryIn(id)!.querySelectorAll<HTMLButtonElement>('.message-generated-image-thumbnail')]
  const selectedIn = (id: string) => galleryIn(id)?.querySelector('[data-image-call]')?.getAttribute('data-image-call')
  return { render, rootElement, galleryIn, buttonsIn, selectedIn, get view() { return view } }
}

test('真实转录把图片组放在本轮最后一条消息后，换锚点、追加与过程折叠不重置选择', async t => {
  const f = await fixture(t)
  const { render, rootElement, galleryIn, buttonsIn, selectedIn } = f
  await render()
  assert.equal(rootElement.querySelectorAll('.message-generated-images').length, 1)
  assert.ok(galleryIn('first'), '初始图片组跟在唯一一条消息后')
  assert.deepEqual(buttonsIn('first').map(button => button.dataset.imageCall), ['one', 'two'])
  await React.act(async () => buttonsIn('first')[1]!.click())
  assert.equal(selectedIn('first'), 'two')

  await render({
    messages: [...f.view.messages, assistant('continued', ['three', 'two'], 'turn')],
    toolCalls: { ...f.view.toolCalls, three: image('three') },
  })
  assert.equal(rootElement.querySelectorAll('.message-generated-images').length, 1)
  assert.equal(galleryIn('first'), null, '图片组移动到本轮新的末尾')
  assert.deepEqual(buttonsIn('continued').map(button => button.dataset.imageCall), ['one', 'two', 'three'])
  assert.equal(selectedIn('continued'), 'two', '换锚点重挂后保留选择')

  await render({
    messages: [...f.view.messages, assistant('closing', [], 'turn')],
  })
  assert.equal(galleryIn('continued'), null)
  assert.deepEqual(buttonsIn('closing').map(button => button.dataset.imageCall), ['one', 'two', 'three'])
  assert.equal(selectedIn('closing'), 'two', '末尾没有图也有图片组，选择仍保留')

  await render({ status: 'idle', messages: f.view.messages.map(message => ({ ...message, endedAt: 2000 })) })
  assert.equal(selectedIn('closing'), 'two')
  assert.equal(rootElement.querySelector('.completed-reply-history .message-generated-images'), null, '图片不收进折叠的执行过程')
  const toggle = rootElement.querySelector<HTMLButtonElement>('.completed-reply-history > .execution-summary')!
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  const closingGallery = galleryIn('closing')
  assert.ok(closingGallery)
  await React.act(async () => toggle.click())
  await React.act(async () => toggle.click())
  assert.equal(galleryIn('closing'), closingGallery, '折叠前后保留同一个图片组 DOM')
  assert.equal(selectedIn('closing'), 'two')

  await render({
    messages: [...f.view.messages, assistant('next', ['other', 'another'], 'next-turn')],
    toolCalls: { ...f.view.toolCalls, other: image('other'), another: image('another') },
  })
  assert.equal(rootElement.querySelectorAll('.message-generated-images').length, 2, '下一轮使用独立组件')
  assert.equal(selectedIn('closing'), 'two', '下一轮不改变上一轮选择')
  assert.deepEqual(buttonsIn('next').map(button => button.dataset.imageCall), ['other', 'another'])
})

test('未手动选择时，默认主图在单图补早页、换锚点及分页卸载恢复后不跳走', async t => {
  const f = await fixture(t)
  await f.render({ messages: [assistant('later', ['two'], 'turn')], toolCalls: { one: image('one'), two: image('two') } })
  assert.equal(f.selectedIn('later'), 'two', '单图也记住默认图片')
  const gallery = f.galleryIn('later')
  await f.render({ messages: [assistant('earlier', ['one'], 'turn'), ...f.view.messages] })
  assert.equal(f.galleryIn('later'), gallery, '补早页不改变末尾组件')
  assert.deepEqual(f.buttonsIn('later').map(button => button.dataset.imageCall), ['one', 'two'])
  assert.equal(f.selectedIn('later'), 'two', '新补入的第一张不抢走默认主图')

  await f.render({ messages: [...f.view.messages, assistant('closing', [], 'turn')] })
  assert.equal(gallery!.isConnected, false, '换锚点确实重挂了组件')
  assert.equal(f.selectedIn('closing'), 'two', '默认选择也上提到转录，重挂后不丢失')
  const saved = f.view
  await f.render({ messages: [], toolCalls: {} })
  assert.equal(f.rootElement.querySelector('.message-generated-images'), null)
  await f.render(saved)
  assert.equal(f.selectedIn('closing'), 'two', '整轮移出显示区间再补回时保留默认主图')
})

test('手动选择在所选图片或整轮暂时移出历史后恢复，切换会话不串用选择', async t => {
  const f = await fixture(t)
  await f.render()
  await React.act(async () => f.buttonsIn('first')[1]!.click())
  const saved = f.view
  await f.render({ messages: [assistant('first', ['one'], 'turn')], toolCalls: { one: image('one') } })
  assert.equal(f.selectedIn('first'), 'one', '所选图片未加载时允许临时回退')
  await f.render(saved)
  assert.equal(f.selectedIn('first'), 'two', '临时回退不能覆盖原选择')

  await f.render({ messages: [assistant('other', ['another'], 'other-turn')], toolCalls: { another: image('another') } })
  assert.equal(f.galleryIn('first'), null)
  await f.render(saved)
  assert.equal(f.selectedIn('first'), 'two', '分页卸载整个图片组后恢复手动选择')

  await f.render({ ...saved, id: 'other-session' })
  assert.equal(f.selectedIn('first'), 'one', '相同轮次与调用 ID 也不能跨会话复用选择')
})

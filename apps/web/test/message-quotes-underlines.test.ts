/**
 * [INPUT]: 真实正文节点、草稿订阅、引用范围与隔离的高亮注册表。
 * [OUTPUT]: 验证准确选段、多段去重、移除、队列与已发送保留、原文重建、会话隔离及跳转期间的目标范围让出与恢复，重叠引用不遮住闪烁。
 * [POS]: 原文引用下划线回归；不拆写正文，不占用用户选区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { MessageQuote, QueuedMessage, StoredMessage } from '@monkeyai/protocol'
import * as drafts from '../src/features/sessions/drafts.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('引用准确标记第二处重复文字，多段去重且移除不修改原文或选区', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const previous = ['CSS', 'Highlight'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  const highlights = new Map<string, Set<Range>>()
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { highlights } })
  Object.defineProperty(globalThis, 'Highlight', { configurable: true, value: class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges) } } })
  const loader = createSourceLoader({ './drafts': drafts })
  const { MessageQuoteUnderlines } = loader.load(loader.source('features/sessions/MessageQuoteUnderlines.tsx')) as typeof import('../src/features/sessions/MessageQuoteUnderlines')
  const container = document.createElement('div'), mount = document.createElement('div')
  document.body.append(container, mount)
  container.innerHTML = '<div data-message-id="source"><div class="conversation-search-text"><p>前缀 😀 <strong>同一句</strong>  同一句 尾巴</p></div></div>'
  const original = container.innerHTML, duplicate = container.querySelector('strong')!.nextSibling!
  const selected = document.createRange()
  selected.setStart(duplicate, 6); selected.setEnd(duplicate, 8)
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(selected)
  const root = createRoot(mount), ref = { current: container }
  const source: StoredMessage = { id: 'source', role: 'assistant', at: 1, parts: [{ type: 'text', text: '前缀 😀 **同一句** 同一句 尾巴' }] }
  const second: MessageQuote = { sessionId: 's', messageId: 'source', role: 'assistant', at: 1, text: '同一句', selection: { start: 10, end: 13 } }
  const first = { ...second, selection: { start: 6, end: 9 } }
  const render = (messages: StoredMessage[] = [source], queuedMessages: QueuedMessage[] = []) => React.act(async () => root.render(React.createElement(MessageQuoteUnderlines, { container: ref, sessionId: 's', draftKey: 'underline:s:s', messages, queuedMessages })))
  t.after(async () => {
    await React.act(async () => root.unmount())
    drafts.clearDrafts()
    for (const [name, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name) }
    dom.close()
  })
  await render()
  assert.equal(highlights.has('message-quotes'), false)
  await React.act(async () => drafts.saveDraft('underline:s:s', { text: '保留草稿', files: [], quote: second }))
  const ranges = () => [...(highlights.get('message-quotes') ?? [])]
  assert.equal(ranges().length, 1)
  assert.equal(ranges()[0].startContainer, duplicate, '只标记第二处，不按相同文字猜第一处')
  assert.equal(ranges()[0].toString(), '同一句')
  assert.equal(container.innerHTML, original)
  assert.equal(window.getSelection()!.toString(), '尾巴')
  await React.act(async () => drafts.saveDraft('underline:s:s', { text: '', files: [], quotes: [second, first, second] }))
  assert.equal(ranges().length, 2)
  await React.act(async () => drafts.saveDraft('underline:s:s', { text: '保留草稿', files: [], quote: first }))
  assert.equal(ranges().length, 1)
  assert.equal(ranges()[0].startContainer, container.querySelector('strong')!.firstChild)
  await React.act(async () => drafts.saveDraft('underline:s:s', { text: '保留草稿', files: [] }))
  assert.equal(highlights.has('message-quotes'), false)

  const queued = { id: 'queued', text: '排队消息', attachments: [], quote: second } as QueuedMessage
  await render([source], [queued])
  assert.equal(ranges().length, 1)
  await render([source, { id: 'sent', role: 'user', at: 2, parts: [{ type: 'text', text: '已发送' }], quote: second }])
  assert.equal(ranges().length, 1, '发送后沿消息引用保留标记')
  duplicate.textContent = '  已变化 尾巴'
  await dom.settle()
  assert.equal(highlights.has('message-quotes'), false, '原文变化后不能标错位置')
  container.innerHTML = original
  await dom.settle()
  assert.equal(ranges()[0].toString(), '同一句', '原文节点重建后重新映射')
  await render([source, { id: 'foreign', role: 'user', at: 3, parts: [], quote: { ...second, sessionId: 'other' } }])
  assert.equal(highlights.has('message-quotes'), false)
  assert.equal(drafts.peekDraft('underline:s:s')!.text, '保留草稿')
  container.innerHTML = '<div data-message-id="source"><div class="conversation-search-text">第一段<strong>正文</strong></div><button>工具控件不划线</button><div class="conversation-search-text">第二段正文</div></div>'
  const entire = { ...second, text: '第一段**正文**\n\n第二段正文', selection: undefined }
  await render([source, { id: 'whole', role: 'user', at: 4, parts: [], quote: entire }])
  assert.deepEqual(ranges().map(range => range.toString()), ['第一段', '正文', '第二段正文'], '整条引用只标正文节点，不连带中间控件')
  await render([source, { id: 'whole', role: 'user', at: 4, parts: [], quotes: [entire, { ...entire, text: '正文', selection: { start: 3, end: 5 } }] }])
  const row = container.querySelector<HTMLElement>('[data-message-id="source"]')!
  row.dataset.quoteNavigationStart = '3'
  row.dataset.quoteNavigationEnd = '5'
  await dom.settle()
  assert.deepEqual(ranges().map(range => range.toString()), ['第一段', '第二段正文'], '仅扣除目标选段，重叠的整条引用也不能遮住熄灭间隔，其他划线保留')
  row.querySelector('strong')!.innerHTML = '<em>正文</em>'
  await dom.settle()
  assert.deepEqual(ranges().map(range => range.toString()), ['第一段', '第二段正文'], '正文重建时仍保持目标范围让出')
  row.dataset.quoteNavigationStart = '0'
  row.dataset.quoteNavigationEnd = 'Infinity'
  await dom.settle()
  assert.equal(highlights.has('message-quotes'), false, '整条引用跳转时让出所有正文划线')
  delete row.dataset.quoteNavigationStart
  delete row.dataset.quoteNavigationEnd
  await dom.settle()
  assert.deepEqual(ranges().map(range => range.toString()), ['第一段', '正文', '第二段正文', '正文'], '结束或取消导航后恢复全部原有引用划线')
})

test('草稿订阅跟随恢复、删除和账号清理，并可解除订阅', () => {
  drafts.clearDrafts()
  let changes = 0
  const unsubscribe = drafts.subscribeDrafts(() => { changes++ })
  drafts.hydrateDrafts('account', { sessions: { s: { text: '恢复', files: [] } }, newSessions: {} })
  assert.equal(changes, 1)
  drafts.forgetSessionDrafts('s')
  assert.equal(changes, 2)
  drafts.saveDraft('account:s:s', { text: '输入', files: [] })
  assert.equal(changes, 3)
  drafts.clearDrafts()
  assert.equal(changes, 4)
  unsubscribe()
  drafts.saveDraft('account:s:s', { text: '不再通知', files: [] })
  assert.equal(changes, 4)
  drafts.clearDrafts()
})

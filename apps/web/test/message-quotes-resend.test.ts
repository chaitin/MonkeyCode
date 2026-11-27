/**
 * [INPUT]: 已发送消息的引用快照、真实输入框和可控的提交回调。
 * [OUTPUT]: 验证回填、修改正文、移除引用和再次发送，不覆盖已有草稿。
 * [POS]: 「编辑后重新发送」的输入框行为回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { messageQuotes, type MessageQuote } from '@monkeyai/protocol'
import { fixture, tick } from './helpers/composer.ts'

const first: MessageQuote = { sessionId: 's', messageId: 'source', role: 'assistant', at: 10, text: '第一段', selection: { start: 0, end: 3 } }
const second: MessageQuote = { ...first, text: '第二段', selection: { start: 8, end: 11 } }

test('编辑后重新发送显示原引用，修改正文或移除一段后只提交留下的快照', async () => {
  for (const original of [{ quote: first }, { quotes: [first, second] }]) {
    const before = structuredClone(original), quotes = messageQuotes(original), sent: unknown[][] = []
    const removals = new Map<MessageQuote, () => void>()
    const c = fixture().mount('resend', {
      sessionId: 's', quotesAvailable: true, multipleQuotesAvailable: true,
      quoteControl: (q: MessageQuote, remove: () => void) => { removals.set(q, remove); return null },
      onSubmit: async (...args: unknown[]) => { sent.push(args) },
    })
    c.input()
    c.props.ref.current.insertMessage('把这部分内容生成md文档', [], quotes)
    assert.equal(c.input().props.value, '把这部分内容生成md文档')
    assert.deepEqual([...removals.keys()], quotes)
    assert.deepEqual(sent, [])
    c.text('改成表格')
    if (quotes.length === 2) removals.get(first)!()
    c.key(); await tick()
    assert.deepEqual(sent, [['改成表格', [], { quote: quotes.at(-1) }]])
    assert.deepEqual(original, before)
  }
})

test('已有引用与原消息引用按顺序合并，重合选段不重复，不支持多段时整次回填不改草稿', async () => {
  for (const multiple of [true, false]) {
    const sent: unknown[][] = []
    const c = fixture().mount('resend-merge', { sessionId: 's', quotesAvailable: true, multipleQuotesAvailable: multiple,
      onSubmit: async (...args: unknown[]) => { sent.push(args) } })
    c.text('已有要求')
    await c.props.ref.current.quoteMessage(first)
    c.props.ref.current.insertMessage('原要求', [], [structuredClone(first), second])
    if (!multiple) assert.equal(c.error(), 'quote.multipleUnavailable')
    c.key(); await tick()
    assert.deepEqual(sent, multiple ? [['已有要求\n原要求', [], { quotes: [first, second] }]] : [['已有要求', [], { quote: first }]])
  }
})

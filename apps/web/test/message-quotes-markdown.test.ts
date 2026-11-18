/**
 * [INPUT]: 实际紧凑引用、共享正文解析器与保留原始内容的引用快照。
 * [OUTPUT]: 验证整条引用的可读预览、代码与选段字面内容，以及来源回调不改变快照。
 * [POS]: 引用排版标记的独立回归，不修改既有夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { MessageQuote } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const formatted = [
  '## **三档难度**', '',
  '选择[普通模式](https://example.com/play?q=1)与 `A_B`。', '',
  '- **简单**', '- 困难', '',
  '```text', '**保留字面** [路径](raw)', '```',
].join('\n')

for (const scenario of [
  { name: '整条助手引用去除格式标记，保留段落与代码', role: 'assistant' as const, text: formatted, selection: undefined },
  { name: '选段不二次解析代码中的字面标记', role: 'assistant' as const, text: '**字面内容** [路径](https://example.com)', selection: { start: 0, end: '**字面内容** [路径](https://example.com)'.length } },
  { name: '用户引用遵守受限排版规则，字面链接不被吞掉', role: 'user' as const, text: '# **我的要求**\n\n保留 `file_name` 与 [字面链接](https://example.com)', selection: undefined },
]) {
  test(scenario.name, async t => {
    const dom = createMarkdownDom()
    const { createRoot } = await import('react-dom/client')
    const quote: MessageQuote = { sessionId: 's', messageId: 'source', at: 1000, role: scenario.role, text: scenario.text, ...(scenario.selection ? { selection: scenario.selection } : {}) }
    const before = JSON.stringify(quote)
    const sources: MessageQuote[] = []
    const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), './store': {} })
    const { MessageQuoteCard } = loader.load(loader.source('features/sessions/MessageQuote.tsx')) as typeof import('../src/features/sessions/MessageQuote')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
    await React.act(async () => root.render(React.createElement(MessageQuoteCard, { compact: true, quote, onViewSource: value => sources.push(value) })))
    const label = host.querySelector('.message-quote-chip-label')!.textContent!
    await React.act(async () => host.querySelector<HTMLButtonElement>('.message-quote-chip-trigger')!.click())
    await dom.settle()
    const content = document.querySelector('.message-quote-full-text')!
    const text = content.textContent!
    if (scenario.selection) {
      assert.equal(label, quote.text)
      assert.equal(text, quote.text)
    } else if (scenario.role === 'assistant') {
      assert.ok(label.startsWith('三档难度 选择普通模式与 A_B。'))
      assert.ok(text.includes('三档难度\n\n'))
      assert.ok(text.includes('**保留字面** [路径](raw)'))
      assert.equal(text.includes('##'), false)
      assert.equal(text.includes('**三档难度**'), false)
      assert.equal(text.includes('https://example.com/play'), false)
      assert.equal(text.includes('```'), false)
      assert.equal(content.querySelector('a, img, script'), null)
    } else {
      assert.ok(text.startsWith('我的要求\n\n'))
      assert.ok(text.includes('file_name'))
      assert.equal(text.includes('**我的要求**'), false)
      assert.ok(text.includes('[字面链接](https://example.com)'))
    }
    await React.act(async () => document.querySelector<HTMLButtonElement>('.message-quote-hover-source')!.click())
    await dom.settle()
    assert.deepEqual(sources, [quote])
    assert.equal(JSON.stringify(quote), before)
  })
}

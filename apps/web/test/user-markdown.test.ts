/**
 * [INPUT]: 依赖用户消息 Markdown 解析、真实转录组件与隔离 DOM。
 * [OUTPUT]: 验证加粗和代码块排版，以及下划线、单个星号、标题、HTML 和代码里的文件引用保持原文。
 * [POS]: 用户气泡受限 Markdown 的回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { parseUserMarkdown } from '../src/features/sessions/user-markdown.ts'
import type { SessionView } from '../src/features/sessions/types.ts'
import { bundledLanguagesInfo } from 'shiki/langs'

test('用户围栏保留语法库的全部语言名和别名，包括文言', () => {
  for (const { id, aliases = [] } of bundledLanguagesInfo) for (const label of [id, ...aliases]) {
    const [block] = parseUserMarkdown('~~~' + label + '\n吾有一言。\n~~~')
    assert.deepEqual(block, { type: 'code', language: label, text: '吾有一言。' })
  }
})

test('simple user markdown formats headings, bold and code, and keeps prompt text literal', () => {
  assert.deepEqual(parseUserMarkdown('看 **重点** 和 `file_name`'), [{
    type: 'text',
    lines: [[{ type: 'text', text: '看 ' }, { type: 'strong', children: [{ type: 'text', text: '重点' }] }, { type: 'text', text: ' 和 ' }, { type: 'code', text: 'file_name' }]],
  }])
  assert.deepEqual(parseUserMarkdown('*你好*'), [{ type: 'text', lines: [[{ type: 'strong', children: [{ type: 'text', text: '你好' }] }]] }])
  assert.deepEqual(parseUserMarkdown('**你好**'), [{ type: 'text', lines: [[{ type: 'strong', children: [{ type: 'text', text: '你好' }] }]] }])
  assert.deepEqual(parseUserMarkdown('# 你好'), [{ type: 'heading', level: 1, children: [{ type: 'text', text: '你好' }] }])
  assert.deepEqual(parseUserMarkdown('## 二级'), [{ type: 'heading', level: 2, children: [{ type: 'text', text: '二级' }] }])
  assert.deepEqual(parseUserMarkdown('fix file_name and pass *args*\n# 注释\n__init__\n<script>alert(1)</script>\n不是 # 标题'), [
    { type: 'text', lines: [[{ type: 'text', text: 'fix file_name and pass ' }, { type: 'strong', children: [{ type: 'text', text: 'args' }] }]] },
    { type: 'heading', level: 1, children: [{ type: 'text', text: '注释' }] },
    { type: 'text', lines: [
      [{ type: 'text', text: '__init__' }],
      [{ type: 'text', text: '<script>alert(1)</script>' }],
      [{ type: 'text', text: '不是 # 标题' }],
    ] },
  ])
  assert.deepEqual(parseUserMarkdown('第一行\n第二行\n\n第四行'), [{
    type: 'text',
    lines: [
      [{ type: 'text', text: '第一行' }],
      [{ type: 'text', text: '第二行' }],
      [],
      [{ type: 'text', text: '第四行' }],
    ],
  }])
  assert.deepEqual(parseUserMarkdown('**a `b**` c**'), [{
    type: 'text',
    lines: [[{ type: 'strong', children: [{ type: 'text', text: 'a ' }, { type: 'code', text: 'b**' }, { type: 'text', text: ' c' }] }]],
  }])
  assert.deepEqual(parseUserMarkdown('****'), [{ type: 'text', lines: [[{ type: 'text', text: '****' }]] }])
  assert.deepEqual(parseUserMarkdown('行首\r\n第二行'), [{
    type: 'text',
    lines: [[{ type: 'text', text: '行首' }], [{ type: 'text', text: '第二行' }]],
  }])
  assert.deepEqual(parseUserMarkdown('```ts\nconst n = 1\n# 不是标题\n```\n之后'), [
    { type: 'code', text: 'const n = 1\n# 不是标题', language: 'ts' },
    { type: 'text', lines: [[{ type: 'text', text: '之后' }]] },
  ])
  assert.deepEqual(parseUserMarkdown('~~~~\nkeep\n```\n~~~~'), [{ type: 'code', text: 'keep\n```' }])
  assert.deepEqual(parseUserMarkdown('```\n未闭合'), [{ type: 'code', text: '未闭合' }])
  assert.deepEqual(parseUserMarkdown('see ```not a fence'), [{ type: 'text', lines: [[{ type: 'text', text: 'see ```not a fence' }]] }])
})

test('user bubbles format bold and code when the switch is on, and keep the source when it is off', async t => {
  const dom = createMarkdownDom()
  const { create } = createRequire(import.meta.url)('zustand')
  const { createRoot } = await import('react-dom/client')
  const useSessions = create(() => ({ views: {} as Record<string, SessionView> }))
  const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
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
    './MessageMetadata': { messageDay: () => undefined, MessageDateSeparator: () => null, MessageFooter: () => null, MessageActivity: () => null },
  })
  const { usePrefs } = loader.load(loader.source('shared/prefs/store.ts'))
  const { TranscriptView } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const text = '看 **重点** 和 `file_name`，还有 @src/app.ts\n# 注释\n```ts\nconst path = "@src/app.ts"\n```\n<script>alert(1)</script>'
  const view = { ...emptyView('s', '/w'), messages: [{ id: 'u1', role: 'user', at: 1, parts: [{ type: 'text', text }] }] } as SessionView
  useSessions.setState({ views: { s: view } })
  usePrefs.setState({ renderUserMarkdown: true })
  await React.act(async () => root.render(React.createElement(TranscriptView, { view, onOpenFile() {}, onOpenWorkspaceFile() {} })))
  const bubble = () => container.querySelector('[data-message-id="u1"] .bg-primary')!
  assert.equal(bubble().getAttribute('data-user-markdown'), 'true')
  assert.equal(bubble().querySelector('strong')?.textContent, '重点')
  assert.equal([...bubble().querySelectorAll('code')].find(node => node.parentElement?.tagName !== 'PRE')?.textContent, 'file_name')
  assert.equal(bubble().querySelector('[data-mention]')?.getAttribute('data-mention'), 'src/app.ts')
  assert.equal(bubble().querySelector('pre')?.getAttribute('data-language'), 'ts')
  assert.equal(bubble().querySelector('pre code')?.textContent, 'const path = "@src/app.ts"')
  assert.equal(bubble().querySelector('pre [data-mention]'), null, 'a path inside a code block stays code')
  assert.equal(bubble().querySelector('script'), null)
  assert.equal(bubble().querySelector('[data-heading="1"]')?.textContent, '注释')
  assert.equal(bubble().querySelector('[data-heading="1"]')?.textContent?.includes('#'), false)
  assert.equal(bubble().textContent?.includes('<script>alert(1)</script>'), true)
  await React.act(async () => { usePrefs.setState({ renderUserMarkdown: false }) })
  assert.equal(bubble().hasAttribute('data-user-markdown'), false)
  assert.equal(bubble().querySelector('strong'), null)
  assert.equal(bubble().querySelector('pre'), null)
  assert.equal(bubble().querySelector('[data-heading]'), null)
  assert.equal(bubble().textContent?.includes('# 注释'), true)
  assert.equal(bubble().textContent?.includes('**重点**'), true)
  assert.equal(bubble().querySelector('[data-mention]')?.getAttribute('data-mention'), 'src/app.ts')
})

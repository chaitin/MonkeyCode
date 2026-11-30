/**
 * [INPUT]: 依赖搜索文字提取、共享正文渲染、DOM 和桌面随包词表。
 * [OUTPUT]: 核对最终与部分匹配计数、工作区名切换，以及格式分隔、隐藏链接地址、动态文件入口、文字位置和用户排版偏好不造成计数或高亮偏差。
 * [POS]: 对话搜索可见文字的回归，不渲染全部历史。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { StoredMessage } from '@monkeyai/protocol'
import { initTestI18n, createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

test('visible Markdown search ignores hidden destinations and maps each match across inline nodes', async t => {
  const dom = createMarkdownDom()
  const markstream = await import('markstream-react')
  const loader = createSourceLoader({ 'markstream-react': { ...markstream, __esModule: true, CodeBlockNode: markstream.PreCodeNode }, 'react-i18next': fakeTranslation(), '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { Markdown } = loader.load(loader.source('shared/markdown/Markdown.tsx')) as typeof import('../src/shared/markdown/Markdown')
  const { searchText, searchRanges, ConversationSearchHistory } = loader.load(loader.source('features/sessions/conversation-search.ts')) as typeof import('../src/features/sessions/conversation-search')
  const { createRoot } = await import('react-dom/client')
  const container = document.createElement('div')
  container.className = 'conversation-search-text'
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const source = '# 标题\n\nİ前 这是**跨节点**关键词。[关键词](https://example.test/关键词) 另一个关键词，`关键词`。\n\n- 第一项\n- 第二项'
  const message: StoredMessage = { id: 'm', role: 'assistant', at: 1, parts: [{ type: 'text', text: source }] }
  await React.act(async () => root.render(React.createElement(Markdown, { text: source })))
  await dom.settle()
  assert.equal(searchText(message).includes('example.test'), false)
  const history = new ConversationSearchHistory()
  history.add({ session: { id: 's', cwd: '/w', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' }, messages: [message], toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 1 }, null)
  const row = document.createElement('div')
  row.append(container)
  const hits = history.hits('关键词')
  assert.equal(hits.length, 4)
  for (const hit of hits) assert.equal(searchRanges(row, { query: '关键词', ...hit })[0]?.toString(), '关键词')
  const across = history.hits('这是跨节点关键词')[0]!
  assert.equal(searchRanges(row, { query: '这是跨节点关键词', ...across })[0]?.toString(), '这是跨节点关键词')
  assert.equal(history.hits('example.test').length, 0)
  const item = history.hits('第二项')[0]!
  assert.equal(searchRanges(row, { query: '第二项', ...item })[0]?.toString(), '第二项')
  const split: StoredMessage = { ...message, parts: [{ type: 'text', text: '[引用][id]' }, { type: 'text', text: '[id]: https://example.test/隐藏地址' }] }
  assert.equal(searchText(split), '[引用][id]', 'separate displayed Markdown parts must not resolve each other’s references')
  const formula: StoredMessage = { ...message, parts: [{ type: 'text', text: '公式 $x^2 > y$ 后面的关键词' }] }
  assert.equal(searchText(formula), '公式 x2>y 后面的关键词', 'hidden TeX and MathML must not shift text after a formula')
})

test('resolved file rows index actual labels and map text after shortened paths', async t => {
  const dom = createMarkdownDom()
  const markstream = await import('markstream-react')
  const loader = createSourceLoader({ 'markstream-react': { ...markstream, __esModule: true, CodeBlockNode: markstream.PreCodeNode }, 'react-i18next': fakeTranslation(), '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@monkeyai/ui/components/button': { Button: 'button' } })
  const { Markdown } = loader.load(loader.source('shared/markdown/Markdown.tsx')) as typeof import('../src/shared/markdown/Markdown')
  const { ConversationSearchHistory, searchRanges } = loader.load(loader.source('features/sessions/conversation-search.ts')) as typeof import('../src/features/sessions/conversation-search')
  const { createRoot } = await import('react-dom/client')
  const row = document.createElement('div')
  document.body.append(row)
  const root = createRoot(row)
  t.after(async () => { await React.act(async () => root.unmount()); row.remove(); dom.close() })
  const source = ['前面的关键词', '', '```text', '/workspace/report.md:12', '', '  /workspace/sub/report.md', 'short.md', '/workspace/', '```', '', '后面的**关键词**，另一个关键词'].join('\n')
  const message: StoredMessage = { id: 'files', role: 'assistant', at: 1, parts: [{ type: 'text', text: source }] }
  const pending: (() => void)[] = []
  const files: import('../src/shared/markdown/Markdown').MarkdownFiles = {
    contextKey: 'file-search', root: '/workspace',
    resolve: input => new Promise(resolve => pending.push(() => resolve({ input, status: 'resolved', path: input === '/workspace/' ? '.' : input === 'short.md' ? 'nested/short.md' : input.replace('/workspace/', ''), kind: input === '/workspace/' ? 'directory' : 'file' }))),
    open() {},
  }
  let workspaceLabel = 'files.reference.workspace'
  const history = new ConversationSearchHistory(files, () => workspaceLabel)
  history.add({ session: { id: 's', cwd: '/workspace', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' }, messages: [message], toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 1 }, null)
  await React.act(async () => root.render(React.createElement(Markdown, { text: source, files, className: 'conversation-search-text' })))
  assert.equal(history.pendingFiles, 1)
  assert.equal(history.hits('关键词').length, 0, 'pending file validation must not publish misleading matches')
  await React.act(async () => { pending.splice(0).forEach(resolve => resolve()) })
  await dom.settle()
  assert.deepEqual([...row.querySelectorAll('.markdown-file-name')].map(name => name.textContent), ['report.md:12', 'sub/report.md', 'nested/short.md', 'files.reference.workspace'])
  const hits = history.hits('关键词')
  assert.equal(hits.length, 3)
  assert.equal(history.hits('/workspace').length, 0)
  const workspace = history.hits('files.reference.workspace')[0]!
  assert.ok(workspace)
  assert.equal(searchRanges(row, { query: 'files.reference.workspace', ...workspace })[0]?.toString(), 'files.reference.workspace')
  for (const hit of hits) assert.equal(searchRanges(row, { query: '关键词', ...hit })[0]?.toString(), '关键词', 'file validation must not shift later matches')
  for (const hit of history.hits('report.md')) assert.equal(searchRanges(row, { query: 'report.md', ...hit })[0]?.toString(), 'report.md')
  const verified = pending.length
  workspaceLabel = 'مساحة العمل'
  assert.equal(history.hits('files.reference.workspace').length, 0)
  assert.equal(history.hits(workspaceLabel)[0]?.match, workspaceLabel)
  assert.equal(pending.length, verified, '切换工作区显示名复用已核实的路径')
  workspaceLabel = 'files.reference.workspace'
  const short = history.hits('short.md')[0]!
  assert.equal(searchRanges(row, { query: 'short.md', ...short })[0]?.toString(), 'short.md', 'a resolved directory prefix must not shift the original file name')
})

test('a phrase crossing document and code roots maps to ordered highlight ranges', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const loader = createSourceLoader({})
  const { searchRanges } = loader.load(loader.source('features/sessions/conversation-search.ts')) as typeof import('../src/features/sessions/conversation-search')
  const row = document.createElement('div')
  row.innerHTML = '<div class="conversation-search-text"><p>前缀</p><div class="code-host"></div><p>后缀</p></div>'
  row.querySelector('.code-host')!.attachShadow({ mode: 'open' }).innerHTML = '<style>ignored</style><pre><code>const value</code></pre>'
  const query = '前缀 const value 后缀'
  const ranges = searchRanges(row, { query, start: 0, end: query.length })
  assert.deepEqual(ranges.map(range => range.toString()), ['前缀', 'const value', '后缀'])
  assert.equal(ranges[0]!.startContainer.getRootNode(), ranges[2]!.startContainer.getRootNode())
  assert.notEqual(ranges[0]!.startContainer.getRootNode(), ranges[1]!.startContainer.getRootNode())
})

test('file metadata failure keeps the whole source block searchable and incomplete streaming fences stay literal', async () => {
  const loader = createSourceLoader({})
  const { resolveSearchFileText } = loader.load(loader.source('features/sessions/conversation-search-text.ts')) as typeof import('../src/features/sessions/conversation-search-text')
  const source = ['```text', '/workspace/report.md', '/workspace/missing.md', '```'].join('\n')
  const files = { resolve: async (input: string) => input.endsWith('missing.md') ? { input, status: 'missing' as const } : { input, status: 'resolved' as const, path: 'report.md', kind: 'file' as const } }
  assert.equal(await resolveSearchFileText(source, files), '/workspace/report.md /workspace/missing.md')
  const unavailable = { resolve: async () => { throw new Error('runtime_unavailable') } }
  assert.equal(await resolveSearchFileText(source, unavailable), '/workspace/report.md /workspace/missing.md')
  assert.equal(resolveSearchFileText('```text\n/workspace/report.md', files, false), undefined)
})

test('late file verification cannot restore text from an older message snapshot', async () => {
  const loader = createSourceLoader({})
  const { ConversationSearchHistory } = loader.load(loader.source('features/sessions/conversation-search.ts')) as typeof import('../src/features/sessions/conversation-search')
  const complete = new Map<string, () => void>()
  let changed = () => {}
  const files: import('../src/shared/markdown/Markdown').MarkdownFiles = {
    resolve: input => new Promise(resolve => complete.set(input, () => resolve({ input, status: 'resolved', path: input.split('/').at(-1)!, kind: 'file' }))),
    open() {},
  }
  const history = new ConversationSearchHistory(files, '当前工作区', () => changed())
  const snapshot = (name: string, seq: number): import('@monkeyai/protocol').SessionHistoryPage => ({
    session: { id: 's', cwd: '/workspace', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' },
    messages: [{ id: 'm', role: 'assistant', at: 1, parts: [{ type: 'text', text: ['```text', '/workspace/' + name, '```'].join('\n') }] }],
    toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: seq,
  })
  history.add(snapshot('old.md', 1), null)
  history.merge(snapshot('new.md', 2), null)
  await new Promise<void>(resolve => { changed = resolve; complete.get('/workspace/new.md')!() })
  assert.equal(history.hits('new.md').length, 1)
  await new Promise<void>(resolve => { changed = resolve; complete.get('/workspace/old.md')!() })
  assert.equal(history.hits('new.md').length, 1)
  assert.equal(history.hits('old.md').length, 0)
  assert.equal(history.hits('/workspace').length, 0)
})

test('user search follows the existing restricted Markdown preference rather than assistant rules', () => {
  const loader = createSourceLoader({})
  const { searchText } = loader.load(loader.source('features/sessions/conversation-search.ts')) as typeof import('../src/features/sessions/conversation-search')
  const message: StoredMessage = { id: 'm', role: 'user', at: 1, parts: [{ type: 'text', text: '# 标题\n\n这是**关键词**，`原文`，[链接](target)' }] }
  assert.equal(searchText(message, true), '标题 这是关键词，原文，[链接](target)')
  assert.equal(searchText(message, false), '# 标题 这是**关键词**，`原文`，[链接](target)')
})

test('会话查找按命中次数区分最终数量和扫描进度', async () => {
  const i18n = await initTestI18n('en-US', 'ru-RU', 'ar')
  assert.equal(i18n.t('session.search.count', { count: 1 }), '1 match')
  assert.equal(i18n.t('session.search.partial', { count: 1 }), '1 match so far')
  await i18n.changeLanguage('ru-RU')
  for (const [count, phrase] of [[1, '1 совпадение'], [2, '2 совпадения'], [5, '5 совпадений']] as const) {
    assert.equal(i18n.t('session.search.count', { count }), phrase)
  }
  await i18n.changeLanguage('ar')
  assert.equal(i18n.t('session.search.count', { count: 0 }), 'لا توجد نتائج مطابقة')
  assert.equal(i18n.t('session.search.partial', { count: 2 }), 'نتيجتان حتى الآن')
})

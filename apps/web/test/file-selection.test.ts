import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { isSourceSelection, type SourceSelection } from '@monkeyai/protocol'
import { fixture, tick } from './helpers/composer.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

test('跨高亮节点反向选择只取正文，并保留原始换行与码点列号', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@monkeyai/ui/components/button': { Button: 'button' }, '@/shared/notify-error': { notifyError: assert.fail } })
  const { FileSelectionButton, FileSelectionAction } = loader.load(loader.source('features/workspace/FileSelectionAction.tsx')) as typeof import('../src/features/workspace/FileSelectionAction')
  const el = document.createElement('div'); document.body.append(el)
  const root = createRoot(el), ref = React.createRef<HTMLPreElement>(), added: SourceSelection[] = []
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  Object.defineProperty(Object.getPrototypeOf(document.createRange()), 'getBoundingClientRect', { value: () => ({ left: 20, top: 60, bottom: 75, width: 15 }) })
  await React.act(async () => root.render(React.createElement(FileSelectionAction.Provider, { value: s => { added.push(s); return true } },
    React.createElement('pre', { ref }, React.createElement('span', null, '😀首'), '\n', React.createElement('span', null, '尾字')),
    React.createElement(FileSelectionButton, { source: ref, path: 'src/x.txt', content: '😀首\r\n尾字' }))))
  await React.act(async () => {
    const s = document.getSelection()!, pre = ref.current!
    s.setBaseAndExtent(pre.lastChild!.firstChild!, 1, pre.firstChild!.firstChild!, 2)
    document.dispatchEvent(new window.Event('selectionchange'))
  })
  const toolbar = () => document.querySelector<HTMLElement>('.message-quote-selection')!
  const [copy, add] = toolbar().querySelectorAll('button')
  assert.deepEqual([copy.textContent, add.textContent], ['session.copy', 'quote.selection'])
  assert.ok(copy.querySelector('svg') && add.querySelector('svg') && toolbar().querySelector('.message-quote-selection-divider'))
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text) } } })
  await React.act(async () => copy.click())
  assert.deepEqual(copied, ['首\r\n尾'])
  assert.equal(copy.textContent, 'session.copied')
  assert.equal(added.length, 0)
  assert.equal(document.getSelection()!.isCollapsed, false)
  await React.act(async () => add.click())
  assert.equal(added.length, 1)
  assert.deepEqual(added[0], { path: 'src/x.txt', startLine: 1, startColumn: 2, endLine: 2, endColumn: 2, text: '首\r\n尾' })
  const long = '选'.repeat(4097), content = '😀' + long + '\r\n末'
  let received!: () => void
  const complete = new Promise<void>(resolve => { received = resolve })
  await React.act(async () => root.render(React.createElement(FileSelectionAction.Provider, { value: s => { added.push(s); received(); return true } },
    React.createElement('pre', { ref }, content.replace('\r\n', '\n')),
    React.createElement(FileSelectionButton, { source: ref, path: 'src/x.txt', content }))))
  await React.act(async () => {
    const node = ref.current!.firstChild!
    document.getSelection()!.setBaseAndExtent(node, 2, node, 2 + long.length)
    document.dispatchEvent(new window.Event('selectionchange'))
  })
  await React.act(async () => {
    toolbar().querySelectorAll('button')[1]!.click()
    await complete
  })
  const hash = (await import('node:crypto')).createHash('sha256').update(content).digest('hex')
  assert.deepEqual(added[1], { path: 'src/x.txt', startLine: 1, startColumn: 2, endLine: 1, endColumn: 4099, sha256: hash })
})

test('文件引用不改草稿正文；失败保留；明确发送后才交给队列', async () => {
  const f = fixture(), submissions: unknown[][] = []
  const s = { path: 'index.html', startLine: 10, startColumn: 4, endLine: 10, endColumn: 11, text: '#35432f' }
  assert.equal(isSourceSelection({ ...s, path: '../outside' }), false)
  let fail = true
  const c = f.mount('account:s:session', { fileSelectionsAvailable: true, onSubmit: async (...args: unknown[]) => { if (fail) throw Error('文件已变更'); submissions.push(args) } })
  c.text('调亮一点'); assert.ok(c.props.ref.current.addFileSelection(s)); assert.ok(c.props.ref.current.addFileSelection(s))
  assert.equal(c.input().props.value, '调亮一点'); assert.equal(submissions.length, 0)
  c.key(); await tick(); assert.equal(c.error(), '文件已变更'); assert.equal(c.input().props.value, '调亮一点')
  fail = false; c.key(); await tick(); assert.deepEqual(submissions, [['调亮一点', [], { fileSelections: [s] }]])
  assert.equal(c.input().props.value, '')
})

test('本地发送和历史都把文件选段放在气泡上方；展开保留代码原文', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const i18n = await initTestI18n('en-US', 'ar')
  const loader = createSourceLoader({
    './store': { useSessions: () => undefined },
    '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null },
    './AssistantMessage': {}, './MessageMetadata': {}, '@/shared/FileTypeIcon': { FileTypeIcon: () => null },
  })
  const { UserMessage } = loader.load(loader.source('features/sessions/TranscriptView.tsx'))
  const el = document.createElement('div'); document.body.append(el)
  const root = createRoot(el)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const text = '这一段是什么意思？', question = { type: 'text', text }
  const s = { path: '.gitlab-ci.yml', startLine: 9, startColumn: 1, endLine: 12, endColumn: 23, text: 'variables:\n  GO_VERSION: "1.26"\n  GOFLAGS: "-mod=mod"\n  SOME_FLAG: "enabled"' }
  const legacy = text + '\n\n文件选段 1 · .gitlab-ci.yml:9:1–12:23（不含结束位置）\n> ' + s.text.replaceAll('\n', '\n> ') + '\n（选段结束）'
  const part = { type: 'file', name: '选段1-.gitlab-ci.yml.txt', uri: 'snapshot.txt', fileSelection: s }
  for (const props of [{ parts: [question], fileSelections: [s] }, { parts: [question, part] }, { parts: [{ type: 'text', text: legacy }] }]) {
    await React.act(async () => root.render(React.createElement(UserMessage, { sessionId: 's', id: 'u', ...props })))
    const card = el.querySelector<HTMLButtonElement>('.message-attachments [data-attachment-kind="file-selection"]')!
    const bubble = el.querySelector('.user-message-bubble')!
    assert.match(card.textContent!, /gitlab-ci.*9–12/)
    assert.equal(bubble.textContent, text)
    assert.ok(card.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING)
  }
  await React.act(async () => { await i18n.changeLanguage('ar') })
  const numeral = new Intl.NumberFormat('ar')
  const card = el.querySelector('[data-attachment-kind="file-selection"]')!
  assert.equal(card.querySelector('bdi')?.textContent, s.path)
  assert.ok(card.textContent?.includes('من السطر ' + numeral.format(9) + ' إلى السطر ' + numeral.format(12)))
  const firstLine = { ...s, endLine: 10, endColumn: 1, text: 'variables:\n' }
  await React.act(async () => root.render(React.createElement(UserMessage, {
    sessionId: 's', id: 'u', parts: [question], fileSelections: [firstLine],
  })))
  assert.equal(el.querySelector('.attachment-card-title')?.textContent, s.path + ' · السطر ' + numeral.format(9))
  await React.act(async () => el.querySelector<HTMLButtonElement>('[data-attachment-kind="file-selection"]')!.click())
  assert.equal(document.querySelector('.message-quote-full-text')?.textContent, firstLine.text)
})

test('旧选段仅拆分完整尾块；长选段必须对应已有附件', () => {
  const loader = createSourceLoader({})
  const { splitLegacyFileSelections: split } = loader.load(loader.source('features/sessions/legacy-file-selections.ts'))
  const one = '问题\n\n文件选段 1 · a.ts:1:1–1:2（不含结束位置）\n> x\n（选段结束）'
  const name = '选段2-b.ts.txt', digest = 'a'.repeat(64)
  const two = one + '\n\n文件选段 2 · b.ts:1:1–500:2（不含结束位置）\n完整原文在附件 "' + name + '" 中，请分段读取。原文件 SHA-256：' + digest + '；修改前请核对版本，若已变化请用户重新选择。'
  const file = { type: 'file', name, uri: 'snapshot.txt' }
  const saved = split(two, [file])
  assert.equal(saved.body, '问题'); assert.equal(saved.entries.length, 2)
  assert.equal(saved.entries[1].file, file); assert.equal(saved.entries[1].selection.sha256, digest)
  for (const literal of [one + '\n这是正文', one.slice(0, -2), two]) assert.equal(split(literal, []), undefined)
})

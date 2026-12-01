/**
 * [INPUT]: 依赖真实 Tiptap 编辑器、知识库表单与隔离 DOM，账号写入使用内存替身。缺省图标客户端保持隔离且不读取图片。
 * [OUTPUT]: 验证 Markdown 往返、视图切换、焦点、草稿与离开保护，以及导入中的十语错误、精确用量、保存载荷和异步入队回执。编辑器读入文件保留文档来源，长 Markdown 在源码视图完整保存。文件和文件夹从更多菜单改名，文档提交打开时的版本。
 * [POS]: 知识库正文编辑回归；不连接真实账号或改写服务端文档。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { Editor } from '@tiptap/react'
import { createRequire } from 'node:module'
import * as protocol from '../../../packages/protocol/src/knowledge-bases.ts'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const { Editor: TiptapEditor } = createRequire(import.meta.url)('@tiptap/react')
const dom = createMarkdownDom()
Object.defineProperty(window.Range.prototype, 'getClientRects', { value: () => [] })
Object.defineProperty(window.Range.prototype, 'getBoundingClientRect', { value: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }) })
Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
const { createRoot } = await import('react-dom/client')
after(async () => { await new Promise(resolve => setTimeout(resolve, 20)); dom.close() })
const dependencies = {
  './shared': { RefreshResources: () => null },
  '@monkeyai/protocol': protocol, 'react-i18next': fakeTranslation(),
  '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('article', { 'data-preview': true }, text) },
  '@/services/knowledge-bases': {}, '@/features/settings/store': { useSettings: () => undefined },
  // 上游已用空图标组件隔离取图；这里不再提供客户端替身，避免重复覆盖真实组件。
  '@/features/settings/KnowledgeBaseIcon': { KnowledgeBaseIcon: () => null },
  '@/shared/notify-error': { notifyError() {} },
  '@/shared/errors': { errorMessage: String, friendlyError: String }, sonner: { toast: { success() {} } },
}
const loader = createSourceLoader(dependencies)
const { markdownEditorExtensions, prepareMarkdown } = loader.load(loader.source('shared/markdown/editor-extensions.ts'))
const { MarkdownEditor } = loader.load(loader.source('shared/markdown/MarkdownEditor.tsx'))
const { KnowledgeDocumentEditor } = loader.load(loader.source('pages/settings/sections/KnowledgeDocumentEditor.tsx'))
const source = '# 指南\n\n这是 **重要** 内容。\n\n- 条目\n- 条目二\n\n| 名称 | 描述 |\n| --- | --- |\n| 文档 | 正文 |\n\n[官网](https://example.com)\n\n![示意图](/static-file/example.png)\n\n- [x] 已完成\n- [ ] 待完成\n\n```js\nconst n = 1\n```\n'

async function click(name: string) {
  const button = [...document.querySelectorAll<HTMLElement>('button, [data-slot=dropdown-menu-content][data-open] [role=menuitemradio]')].find(node => node.textContent === name || node.getAttribute('aria-label') === name || node.getAttribute('title') === name)
  assert.ok(button, name)
  await React.act(async () => button.click())
}
function richEditor(): Editor { return (document.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor }

test('Markdown rich schema retains tables, images, tasks, code and links; unsupported syntax stays in source', () => {
  const editor = new TiptapEditor({ extensions: markdownEditorExtensions(), content: '' })
  try {
    for (const value of [source, '', '普通正文', '## 标题\n\n> 引用\n\n1. 第一项\n2. 第二项', '*斜体* 与 ~~删除~~', 'line one\nline two', 'A & B', 'Use * as a wildcard', 'a\\*b']) {
      assert.ok(prepareMarkdown(editor, value), value)
    }
    for (const value of ['<script>alert(1)</script>', '# 公式\n\n$x^2$', '脚注[^a]\n\n[^a]: 原始注释', '<!-- keep -->\n\n正文']) assert.equal(prepareMarkdown(editor, value), null)
  } finally { editor.destroy() }
})

test('visual editing keeps original Markdown until a real edit; source, preview and undo preserve draft', { timeout: UI_TEST_TIMEOUT }, async () => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const values: string[] = []
  function Harness() {
    const [value, setValue] = React.useState(source)
    return React.createElement(MarkdownEditor, { id: 'body', label: '正文', value, labels: (key: string) => key, onChange(next: string) { values.push(next); setValue(next) } })
  }
  try {
    await React.act(async () => root.render(React.createElement(Harness)))
    await dom.settle()
    assert.ok(document.querySelector('.tiptap h1'))
    assert.equal(document.querySelectorAll('.tiptap table').length, 1)
    assert.equal(document.querySelectorAll('.tiptap img[src]').length, 0, 'editing must not fetch remote or private images')
    assert.match(document.querySelector('.markdown-editor-image')!.textContent!, /示意图/)
    assert.deepEqual(values, [], 'opening does not normalize stored Markdown')
    await click('source'); await click('preview'); await click('rich')
    assert.deepEqual(values, [])
    await React.act(async () => { richEditor().chain().setTextSelection(2).insertContent('修改').run() })
    assert.match(values.at(-1)!, /修改/)
    assert.equal(document.querySelector('#body')?.getAttribute('aria-label'), '正文', 'controlled updates retain editor identity and accessible name')
    await click('source')
    assert.equal(document.querySelector<HTMLTextAreaElement>('textarea')!.value, values.at(-1))
    await click('rich'); await click('undo')
    assert.equal(values.at(-1), source, 'undo restores exact initial Markdown bytes')
    await React.act(async () => { richEditor().commands.setTextSelection({ from: 1, to: 3 }) })
    await click('bold')
    assert.match(values.at(-1)!, /^# \*\*指南\*\*/)
    await click('undo')
    await click('preview')
    assert.equal(document.querySelector('[data-preview]')!.textContent, source)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('unsupported Markdown stays untouched in source and can return to visual editing after correction', { timeout: UI_TEST_TIMEOUT }, async () => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const unsupported = '<!-- 原始注释 -->\n\n$x^2$'
  const changes: string[] = []
  function Harness() {
    const [value, setValue] = React.useState(unsupported)
    return React.createElement(MarkdownEditor, { id: 'body', label: '正文', value, labels: (key: string) => key, onChange(next: string) { changes.push(next); setValue(next) } })
  }
  try {
    await React.act(async () => root.render(React.createElement(Harness)))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    assert.equal(input.value, unsupported)
    assert.deepEqual(changes, [])
    await click('preview')
    assert.equal(document.querySelector('[data-preview]')!.textContent, unsupported)
    await click('source')
    await React.act(async () => {
      const textarea = document.querySelector<HTMLTextAreaElement>('textarea')!
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '# 修订\n\n正常正文')
      textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await click('rich')
    assert.equal(document.querySelector('.tiptap h1')!.textContent, '修订')
    assert.deepEqual(changes, ['# 修订\n\n正常正文'])
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('文件先读入草稿，切换十语后仍按原版本保存并显示当前语言的入队回执', { timeout: UI_TEST_TIMEOUT }, async t => {
  const i18n = await initTestI18n(...DESKTOP_LOCALES.map(item => item.value))
  const services = createSourceLoader({ '@monkeyai/protocol': protocol, './account': {} })
  const messages: string[] = []
  const local = createSourceLoader({
    ...dependencies, 'react-i18next': createRequire(import.meta.url)('react-i18next'),
    '@/services/knowledge-bases': services.load(services.source('services/knowledge-bases.ts')),
    sonner: { toast: { success: (message: string) => messages.push(message) } },
  })
  const Editor = local.load(local.source('pages/settings/sections/KnowledgeDocumentEditor.tsx')).KnowledgeDocumentEditor
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const writes: Array<{ id: string; doc: string; input: protocol.KnowledgeDocumentInput }> = []
  let finishSave!: (result: { id: string; status: string }) => void
  const client = {
    document: async () => ({ revision: 7, title: '旧标题', content: '原文', source_type: 'file', file_name: 'previous.txt' }),
    saveDocument(id: string, input: protocol.KnowledgeDocumentInput, doc: string) {
      writes.push({ id, doc, input })
      return new Promise(resolve => { finishSave = resolve })
    },
  }
  await React.act(async () => root.render(React.createElement(Editor, { client, id: 'kb', documentId: 'doc', versioned: true, onSaved() {}, onClose() {} })))
  await dom.settle()
  async function selectFile(file: File) {
    const control = container.querySelector<HTMLInputElement>('input[type=file]')!
    Object.defineProperty(control, 'files', { configurable: true, value: [file] })
    await React.act(async () => { control.dispatchEvent(new window.Event('change', { bubbles: true })) })
  }
  const title = container.querySelector<HTMLTextAreaElement>('#kb-doc-title')!
  const body = container.querySelector<HTMLTextAreaElement>('#kb-doc-content')!
  const name = 'أرشيف — café.TXT', text = '索引 / فهرس\n'.repeat(150)
  await selectFile(new File([text], name))
  await selectFile(new File([new Uint8Array([0xff])], 'broken.md'))
  for (const { value: language } of DESKTOP_LOCALES) {
    await React.act(async () => { await i18n.changeLanguage(language) })
    assert.equal(title.value, name)
    assert.equal(body.value, text)
    assert.equal(container.querySelector('[role=alert]')?.textContent, i18n.t('settings.knowledgeBases.fileErrors.text'))
    const usage = container.querySelector('#kb-doc-usage')!.textContent!
    assert.ok(usage.includes(new TextEncoder().encode(text).length.toLocaleString(language)), language)
    assert.ok(usage.includes(protocol.KNOWLEDGE_DOCUMENT_MAX_BYTES.toLocaleString(language)), language)
  }
  assert.equal(writes.length, 0)
  await selectFile(new File([text], name))
  assert.equal(container.querySelector('[role=alert]'), null)
  await React.act(async () => { container.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
  await React.act(async () => { await i18n.changeLanguage('fr-FR'); finishSave({ id: 'doc', status: 'pending' }) })
  assert.deepEqual(writes, [{ id: 'kb', doc: 'doc', input: { title: name, content: text, source_type: 'file',
    file_name: name, mime_type: 'text/plain', size_bytes: new TextEncoder().encode(text).length, expected_revision: 7 } }])
  assert.deepEqual(messages, ['Document enregistré et en attente d’indexation'])
  await selectFile(new File([text], 'renamed.txt'))
  await React.act(async () => { container.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
  await React.act(async () => finishSave({ id: 'doc', status: 'pending' }))
  assert.equal(writes[1].input.content, text)
  assert.equal(writes[1].input.file_name, 'renamed.txt')
  assert.equal(messages[1], 'Document enregistré')
  await React.act(async () => root.render(React.createElement(Editor, { key: 'new', client, id: 'kb', onSaved() {}, onClose() {} })))
  await selectFile(new File([text], 'notes.txt'))
  await React.act(async () => { container.querySelector('form')!.requestSubmit() })
  assert.equal(writes[2].input.source_type, 'text')
  assert.equal(writes[2].input.content, text)
  await React.act(async () => finishSave({ id: 'new', status: 'pending' }))
})

test('knowledge editing freezes content while saving, preserves failed draft and confirms discard', { timeout: UI_TEST_TIMEOUT }, async () => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  let rejectSave!: (error: Error) => void
  let closed = 0
  const writes: Record<string, unknown>[] = []
  const client = { document: async () => ({ title: '指南', content: source, source_type: 'text', revision: 7 }), saveDocument: (_id: string, input: Record<string, unknown>) => { writes.push(input); return new Promise((_resolve, reject) => { rejectSave = reject }) } }
  try {
    await React.act(async () => root.render(React.createElement(KnowledgeDocumentEditor, { client, id: 'kb', documentId: 'doc', versioned: true, onSaved() {}, onClose() { closed++ } })))
    await dom.settle()
    await React.act(async () => { richEditor().commands.insertContent('新增') })
    await React.act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
    assert.equal(document.querySelector('.tiptap')!.getAttribute('contenteditable'), 'false')
    assert.equal(writes[0].expected_revision, 7)
    assert.match(String(writes[0].content), /新增/)
    await React.act(async () => rejectSave(new Error('document_revision_conflict')))
    assert.equal(document.querySelector('.tiptap')!.getAttribute('contenteditable'), 'true')
    assert.match(document.querySelector('.tiptap')!.textContent!, /新增/)
    await click('settings.common.cancel')
    assert.equal(closed, 0)
    assert.ok(document.querySelector('[role=alertdialog]'))
    await click('settings.knowledgeBases.keepEditing')
    assert.equal(closed, 0)
    await click('settings.common.cancel'); await click('settings.knowledgeBases.discard')
    assert.equal(closed, 1)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('TXT remains plain text and title-only Markdown edits submit exact original content', { timeout: UI_TEST_TIMEOUT }, async () => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const writes: Record<string, unknown>[] = []
  const client = { document: async () => ({ title: '指南', content: source, source_type: 'file', file_name: 'guide.md', mime_type: 'text/plain' }), saveDocument: async (_id: string, input: Record<string, unknown>) => { writes.push(input); return { id: 'doc' } } }
  try {
    await React.act(async () => root.render(React.createElement(KnowledgeDocumentEditor, { client, id: 'kb', documentId: 'doc', onSaved() {}, onClose() {} })))
    await dom.settle()
    assert.equal(document.querySelector('.markdown-editor-topbar'), null, 'document views live in the options menu')
    await click('settings.knowledgeBases.documentOptions'); await click('settings.knowledgeBases.editor.source')
    assert.equal(document.querySelector<HTMLTextAreaElement>('#kb-doc-content')!.value, source)
    await click('settings.knowledgeBases.documentOptions'); await click('settings.knowledgeBases.editor.preview')
    assert.equal(document.querySelector('[data-preview]')!.textContent, source)
    await click('settings.knowledgeBases.documentOptions'); await click('settings.knowledgeBases.editor.rich')
    await React.act(async () => {
      const title = document.querySelector<HTMLTextAreaElement>('#kb-doc-title')!
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(title, '仅修改标题')
      title.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await React.act(async () => { document.querySelector('#kb-doc-title')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    assert.equal(document.activeElement?.id, 'kb-doc-content', 'Enter in title moves to the content')
    await React.act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
    assert.equal(writes[0].content, source)
    assert.equal(writes[0].title, '仅修改标题')
    const plain = { ...client, document: async () => ({ title: '文本', content: '# 纯文本', source_type: 'file', file_name: 'guide.txt' }) }
    await React.act(async () => root.render(React.createElement(KnowledgeDocumentEditor, { key: 'txt', client: plain, id: 'kb', documentId: 'txt', onSaved() {}, onClose() {} })))
    assert.equal(document.querySelector('.tiptap'), null)
    assert.equal(document.querySelector<HTMLTextAreaElement>('#kb-doc-content')!.value, '# 纯文本')
  } finally { await React.act(async () => root.unmount()); container.remove() }
})


test('inline editing fills the document pane, guards directory and route changes, and retains draft in focus mode', { timeout: UI_TEST_TIMEOUT }, async () => {
  const require = createRequire(import.meta.url)
  const { createMemoryRouter, RouterProvider } = require('react-router')
  const doc = { id: 'doc', title: '指南', content: source, source_type: 'text', revision: 7, status: 'learned' }
  const other = { ...doc, id: 'other', title: '另一份文档', content: '另一份正文' }
  const kb = { id: 'kb', name: '资料库', ownership_type: 'user', user: { id: 'me' }, enabled: true }
  let resource: typeof kb & { permissions?: Record<string, boolean> } = kb
  const client = { get: async () => ({ resource }), directory: async () => [doc, other], document: async (_kb: string, id: string) => id === 'doc' ? doc : other }
  const pages = createSourceLoader({ ...dependencies,
    '@/entities/account/store': { useAuth: () => ({ user: { id: 'me' }, server: { url: 'https://example.test' } }) },
    '@/features/settings/useKnowledgeClient': { useKnowledgeClient: () => client },
    '@/services/host': { host: { kind: 'browser' } },
  })
  const { KnowledgeBasePage } = pages.load(pages.source('pages/KnowledgeBasePage.tsx'))
  const router = createMemoryRouter([
    { path: '/', element: React.createElement('main', { 'data-list': true }, '资料库列表') },
    { path: '/knowledge-bases/:id', element: React.createElement(KnowledgeBasePage) },
  ], { initialEntries: ['/', '/knowledge-bases/kb'] })
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => root.render(React.createElement(RouterProvider, { router })))
    await click('指南'); await click('settings.common.edit'); await dom.settle()
    assert.ok(document.querySelector('.knowledge-detail-main > .knowledge-document-editor'))
    assert.ok(document.querySelector('.markdown-editor[data-fill]'))
    assert.equal(document.querySelector('[role=dialog]'), null)
    await React.act(async () => { richEditor().commands.insertContent('保留的草稿') })
    const beforeunload = new window.Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeunload)
    assert.equal(beforeunload.defaultPrevented, true)
    await click('settings.knowledgeBases.focusMode')
    assert.ok(document.querySelector('.knowledge-detail[data-focus]'))
    assert.match(document.querySelector('.tiptap')!.textContent!, /保留的草稿/)
    await click('settings.knowledgeBases.exitFocus')
    resource = { ...kb, permissions: { can_read: false, can_write_content: false } }
    await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
    assert.equal(document.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled, true)
    assert.match(document.querySelector('.tiptap')!.textContent!, /保留的草稿/, 'revoking access must not unmount the draft')
    resource = kb
    await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
    await click('另一份文档'); await click('settings.knowledgeBases.keepEditing')
    assert.equal(document.querySelector<HTMLTextAreaElement>('#kb-doc-title')!.value, '指南')
    await click('另一份文档'); await click('settings.knowledgeBases.discard')
    assert.equal(document.querySelector('.knowledge-document-editor'), null)
    assert.match(document.querySelector('.knowledge-reader')!.textContent!, /另一份正文/)
    await click('指南'); await click('settings.common.edit'); await dom.settle()
    await React.act(async () => { richEditor().commands.insertContent('返回前的草稿') })
    await React.act(async () => { await router.navigate(-1) })
    assert.equal(router.state.location.pathname, '/knowledge-bases/kb')
    await click('settings.knowledgeBases.keepEditing')
    assert.match(document.querySelector('.tiptap')!.textContent!, /返回前的草稿/)
    await React.act(async () => { await router.navigate(-1) })
    await click('settings.knowledgeBases.discard')
    assert.ok(document.querySelector('[data-list]'))
    const clean = new window.Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    assert.equal(clean.defaultPrevented, false, 'unmounted editor removes its close guard')
  } finally { await React.act(async () => root.unmount()); router.dispose(); container.remove() }
})

test('document save and keyboard shortcuts focus missing text in editable views', async () => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  let writes = 0
  const client = { saveDocument: async () => { writes++; return { id: 'new' } } }
  const fill = async (id: string, value: string) => React.act(async () => {
    const input = document.getElementById(id)!
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  try {
    await React.act(async () => root.render(React.createElement(KnowledgeDocumentEditor, { client, id: 'kb', onSaved() {}, onClose() {} })))
    await dom.settle()
    assert.equal(document.querySelector('[aria-invalid=true]'), null)
    await click('settings.common.save')
    assert.equal(document.activeElement?.id, 'kb-doc-title')
    await fill('kb-doc-title', 'Notes')
    await click('settings.common.save')
    assert.equal(document.activeElement, document.querySelector('.tiptap'))
    assert.equal(document.activeElement?.getAttribute('aria-invalid'), 'true')
    await click('settings.knowledgeBases.documentOptions'); await click('settings.knowledgeBases.editor.preview')
    const shortcut = (metaKey: boolean) => React.act(async () => {
      document.querySelector('form')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', metaKey, ctrlKey: !metaKey, bubbles: true, cancelable: true }))
    })
    await shortcut(true)
    const source = document.querySelector('textarea#kb-doc-content')
    assert.ok(source)
    assert.equal(document.activeElement, source)
    assert.match(source.getAttribute('aria-describedby')!, /kb-doc-content-error/)
    assert.equal(writes, 0)
    await fill('kb-doc-content', 'Document text')
    assert.equal(document.getElementById('kb-doc-content-error'), null)
    await shortcut(false)
    assert.equal(writes, 1)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('empty folder names focus the title and cannot create a node', async () => {
  const { KnowledgeNodeNameDialog } = loader.load(loader.source('pages/settings/sections/KnowledgeBaseDialogs.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const titles: string[] = []
  const client = { saveDocument: async (_id: string, input: { title: string }) => { titles.push(input.title); return { id: 'folder' } } }
  try {
    await React.act(async () => root.render(React.createElement(KnowledgeNodeNameDialog, { client, id: 'kb', onSaved() {}, onClose() {} })))
    await click('settings.common.save')
    assert.equal(document.activeElement?.id, 'kb-folder-name')
    assert.equal(titles.length, 0)
    await React.act(async () => {
      const input = document.getElementById('kb-folder-name')!
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Folder')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await click('settings.common.save')
    assert.deepEqual(titles, ['Folder'])
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('文件和文件夹从更多菜单改名，PDF 只提交标题和打开时的版本', async t => {
  const pages = createSourceLoader({ ...dependencies, '@/services/host': { host: { kind: 'browser' } } })
  const { KnowledgeBaseDetails } = pages.load(pages.source('pages/settings/sections/KnowledgeBaseDetails.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const calls: unknown[][] = []
  const kb = { id: 'kb', name: '知识库', permissions: { can_read: true, can_write_content: true } }
  let node = { id: 'doc', kb_id: 'kb', title: '标包1.pdf', revision: 7, status: 'learned', file_type: 'pdf', content_editable: false }
  const folder = { id: 'folder', kb_id: 'kb', node_type: 'folder', title: '归档', revision: 3 }
  const client = {
    directory: async () => [node, folder], document: async () => ({ ...node, content: '正文' }),
    renameDocument: async (id: string, doc: string, title: string, revision: number) => {
      calls.push([id, doc, title, revision])
      node = { ...node, title, revision: revision + 1 }
      return node
    },
  }
  await React.act(async () => root.render(React.createElement(KnowledgeBaseDetails, { client, kb, userId: 'me' })))
  async function openRename(title: string) {
    await click(title)
    const buttons = document.querySelectorAll<HTMLButtonElement>('.knowledge-document-actions button')
    assert.equal(buttons.length, 1)
    await click('settings.resources.actions name=' + title)
    const items = document.querySelectorAll<HTMLElement>('[role=menu] [role=menuitem]')
    assert.equal(items[0]?.textContent, 'settings.knowledgeBases.rename')
    assert.equal(items[1]?.textContent, 'settings.knowledgeBases.move')
    await React.act(async () => items[0]!.click())
  }
  await openRename(node.title)
  const name = document.querySelector<HTMLInputElement>('#kb-document-name')!
  assert.equal(name.value, node.title)
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(name, '  招标文件  ')
    name.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await click('settings.common.save')
  assert.deepEqual(calls, [['kb', 'doc', '招标文件', 7]])
  assert.equal(document.querySelector('.knowledge-original h2')?.textContent, '招标文件')
  assert.equal(document.querySelector('[role=dialog]'), null)
  await openRename(folder.title)
  assert.equal(document.querySelector<HTMLInputElement>('#kb-folder-name')?.value, folder.title)
})

test('large saved Markdown opens in source and submits its full UTF-8 content with the original revision', { timeout: UI_TEST_TIMEOUT }, async t => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const content = '长文\n'.repeat(160_000)
  const doc = { title: '长文', content, file_type: 'md', source_type: 'file', revision: 9, content_editable: true }
  const writes: Record<string, unknown>[] = []
  const client = {
    document: async () => doc,
    saveDocument: async (_id: string, input: Record<string, unknown>) => { writes.push(input); return { id: 'd' } },
  }
  await React.act(async () => root.render(React.createElement(KnowledgeDocumentEditor, {
    client, id: 'kb', documentId: 'd', versioned: true, onSaved() {}, onClose() {},
  })))
  await dom.settle()
  assert.equal(container.querySelector<HTMLTextAreaElement>('textarea#kb-doc-content')?.value, content)
  await React.act(async () => container.querySelector('form')!.requestSubmit())
  assert.equal(writes.length, 1)
  assert.equal(writes[0].content, content)
  assert.equal(writes[0].size_bytes, Buffer.byteLength(content))
  assert.equal(writes[0].expected_revision, 9)
})

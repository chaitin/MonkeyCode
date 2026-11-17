/**
 * [INPUT]: 依赖真实 Markdown、Tiptap 与知识库页面，账号传输使用可控替身。
 * [OUTPUT]: 验证正文图片展示、路径与账号隔离、失败重试，以及编辑不改写图片地址。
 * [POS]: 图片上传后的阅读闭环回归；不读取本机文件或访问真实知识库。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { Editor } from '@tiptap/react'
import * as protocol from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const dom = createMarkdownDom()
Object.defineProperty(window.Range.prototype, 'getClientRects', { value: () => [] })
Object.defineProperty(window.Range.prototype, 'getBoundingClientRect', { value: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }) })
const { createRoot } = await import('react-dom/client')
const markstream = await import('markstream-react')
after(async () => { await new Promise(resolve => setTimeout(resolve, 20)); dom.close() })
const kbId = '10000000-0000-4000-8000-000000000001'
const name = 'a'.repeat(64) + '.png', path = `/api/kb/${kbId}/assets/${name}`
const source = `# 首页\n\n![知识结构](${path})\n\n正在学。`
const image = { path, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }

function fixture(t: TestContext, asset: () => Promise<typeof image> = async () => image, content = source) {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  let current = true
  const document = { id: 'doc', kb_id: kbId, title: '首页', content, revision: 1, source_type: 'text', status: 'learned' }
  const loader = createSourceLoader({
    'markstream-react': { ...markstream, __esModule: true, CodeBlockNode: markstream.PreCodeNode },
    './MermaidBlock': { MermaidBlock: markstream.MermaidBlockNode },
    '@monkeyai/protocol': protocol,
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/shared/theme/ThemeProvider': { useIsDark: () => false },
    '@/services/host': { host: { openExternal: async () => { throw new Error('unexpected external image request') } } },
    '@/shared/errors': { errorMessage: String, friendlyError: String },
    sonner: { toast: { success() {}, error() {} } },
    './account': { requestAccount: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      assert.equal(params.userId, 'me')
      assert.equal(params.serverUrl, 'https://server.test')
      if (method === '_monkeyai/kb/documents/get') return document
      if (method === '_monkeyai/kb/assets/get') {
        assert.equal(params.id, kbId)
        assert.equal(params.name, name)
        return asset()
      }
      if (method === '_monkeyai/kb/documents/save') return document
      throw new Error(method)
    } },
  })
  const { knowledgeClient } = loader.load(loader.source('services/knowledge-bases.ts'))
  const client = knowledgeClient({ userId: 'me', serverUrl: 'https://server.test' }, () => current)
  const container = globalThis.document.body.appendChild(globalThis.document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.clear() })
  return { client, calls, loader, document, container, root, changeAccount() { current = false } }
}

test('knowledge reader resolves uploaded assets through the account and ignores unrelated paths', { timeout: UI_TEST_TIMEOUT }, async t => {
  const invalid = ['file:///tmp/private.png', '/tmp/private.png', `/api/kb/another/assets/${name}`, path + '?outside=1', 'https://foreign.test' + path]
  const f = fixture(t, undefined, source + '\n\n' + invalid.map(src => `![不可读](${src})`).join('\n\n'))
  const { KnowledgeDocumentPreview } = f.loader.load(f.loader.source('pages/settings/sections/KnowledgeDocumentPreview.tsx'))
  await React.act(async () => f.root.render(React.createElement(KnowledgeDocumentPreview, { client: f.client, kbId, doc: f.document })))
  await dom.settle(); await dom.runIdle()
  assert.equal(f.container.querySelector('img')?.getAttribute('src'), image.dataUrl)
  assert.equal(f.container.querySelector('img')?.getAttribute('alt'), '知识结构')
  assert.equal(f.calls.filter(call => call.method === '_monkeyai/kb/assets/get').length, 1)
  assert.equal(f.container.querySelectorAll('img').length, 1)
})

test('knowledge image failure can retry; a late image from a changed account is discarded', { timeout: UI_TEST_TIMEOUT }, async t => {
  let attempts = 0
  let complete!: (result: typeof image) => void
  const f = fixture(t, async () => {
    if (++attempts === 1) throw new Error('forbidden')
    return new Promise(resolve => { complete = resolve })
  })
  const { KnowledgeDocumentPreview } = f.loader.load(f.loader.source('pages/settings/sections/KnowledgeDocumentPreview.tsx'))
  await React.act(async () => f.root.render(React.createElement(KnowledgeDocumentPreview, { client: f.client, kbId, doc: f.document })))
  await dom.settle(); await dom.runIdle()
  assert.equal(f.container.querySelector('img'), null)
  const retry = [...f.container.querySelectorAll('button')].find(button => button.textContent?.includes('settings.resources.retry'))
  assert.ok(retry)
  await React.act(async () => retry.click())
  f.changeAccount()
  await React.act(async () => complete(image))
  await dom.settle()
  assert.equal(f.container.querySelector('img'), null, 'old account bytes must not be displayed')
  const before = f.calls.length
  await assert.rejects(f.client.asset(kbId, name), /account_changed/)
  assert.equal(f.calls.length, before)
})

test('knowledge rich editor displays assets without changing stored Markdown; preview and save retain original URLs', { timeout: UI_TEST_TIMEOUT }, async t => {
  const f = fixture(t)
  const { KnowledgeDocumentEditor } = f.loader.load(f.loader.source('pages/settings/sections/KnowledgeDocumentEditor.tsx'))
  await React.act(async () => f.root.render(React.createElement(KnowledgeDocumentEditor, { client: f.client, id: kbId, documentId: 'doc', onClose() {}, onSaved() {}, versioned: true })))
  await dom.settle(); await dom.runIdle()
  assert.equal(f.container.querySelector('.tiptap img[src]')?.getAttribute('src'), image.dataUrl)
  assert.equal(f.container.querySelector('[data-dirty]'), null, 'loading an image must not dirty the document')
  async function view(mode: string) {
    const options = f.container.querySelector<HTMLButtonElement>('button[aria-label="settings.knowledgeBases.documentOptions"]')!
    await React.act(async () => options.click())
    const choice = [...globalThis.document.querySelectorAll<HTMLElement>('[role=menuitemradio]')].find(item => item.textContent?.includes('settings.knowledgeBases.editor.' + mode))
    assert.ok(choice, mode)
    await React.act(async () => choice.click())
    await dom.settle(); await dom.runIdle()
  }
  await view('preview')
  assert.equal(f.container.querySelector('.markdown-editor-preview img[src]')?.getAttribute('src'), image.dataUrl)
  await view('source')
  assert.equal(f.container.querySelector<HTMLTextAreaElement>('#kb-doc-content')?.value, source)
  await view('rich')
  const editor = (f.container.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
  assert.match(editor.getMarkdown(), new RegExp(name.replace('.', '\\.')))
  assert.ok(editor.getMarkdown().includes(path))
  assert.ok(!editor.getMarkdown().includes('data:image'))
  await React.act(async () => editor.chain().setTextSelection(2).insertContent('修改').run())
  const form = f.container.querySelector('form')!
  await React.act(async () => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  const saved = f.calls.find(call => call.method === '_monkeyai/kb/documents/save')?.params.input as { content: string; expected_revision: number }
  assert.ok(saved?.content.includes(path))
  assert.ok(!saved.content.includes('data:image'))
  assert.equal(saved.expected_revision, 1)
})

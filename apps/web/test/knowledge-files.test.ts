/**
 * [INPUT]: 依赖真实阅读页和导入弹窗、隔离 DOM、可观察的账号与宿主调用。
 * [OUTPUT]: 验证原件按需读取、操作归位、专注切换复用视口，以及上传进度、全局视觉模型、旧版选模续传与 WebP 原图。核对封面学习失败详情、HTML 脚本开关、SVG 图片和源码切换。
 * [POS]: 聊天取图验证按需读取和回执归属。多格式知识库的交互回归，覆盖 HTML 页面与源码、目录图标、长文本分块、Markdown 按需排版、原件下载与导入重试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as protocol from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

function button(label: string) {
  const match = [...document.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(match, label)
  return match
}
const kb = 'settings.knowledgeBases.'

test('每种导入格式有独立字形，旧资料识别扩展名与 MIME，改名保留服务端格式', async () => {
  const loader = createSourceLoader({
    '@monkeyai/protocol': protocol,
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
  })
  const { KnowledgeNodeIcon } = loader.load(loader.source('pages/settings/sections/KnowledgeFileMark.tsx'))
  const { knowledgeDocumentFormat, isPlainKnowledgeDocument } = loader.load(loader.source('features/settings/knowledge-document-format.ts'))
  const shape = (node: object) => {
    const root = document.createElement('div')
    root.innerHTML = renderToStaticMarkup(React.createElement(KnowledgeNodeIcon, { node, size: 18 }))
    return root.querySelector('svg')!.innerHTML
  }
  const formats = new Set<string>()
  for (const ext of protocol.KNOWLEDGE_IMPORT_ACCEPT.split(',')) {
    const format = knowledgeDocumentFormat({ file_name: 'File' + ext.toUpperCase(), source_type: 'file' })
    formats.add(format)
    assert.equal(shape({ file_type: format, title: '新标题', file_name: '资料.md' }), shape({ file_name: 'File' + ext }))
  }
  assert.equal(formats.size, 13)
  const icons = [...formats].map(file_type => shape({ file_type }))
  assert.equal(new Set([...icons, shape({ file_type: 'unknown' }), shape({ node_type: 'folder', file_type: 'pdf' })]).size, 15)
  assert.equal(knowledgeDocumentFormat({ source_type: 'text', title: '会议记录.pdf', mime_type: 'text/plain' }), 'md')
  assert.equal(knowledgeDocumentFormat({ source_type: 'file', title: '封面.JPEG' }), 'jpg')
  assert.equal(knowledgeDocumentFormat({ mime_type: 'application/pdf' }), 'pdf')
  assert.equal(knowledgeDocumentFormat({ mime_type: 'image/webp' }), 'webp')
  assert.equal(isPlainKnowledgeDocument({ file_type: 'pdf', file_name: '导出.txt' }), false)
  for (const mime_type of ['text/html', 'image/svg+xml', 'text/csv; charset=utf-8']) {
    assert.equal(isPlainKnowledgeDocument({ source_type: 'file', mime_type }), true)
  }
})

test('长 Markdown 与转换正文先读源码，显式预览完整内容，切换资料恢复默认视图', async t => {
  const rendered: string[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/features/settings/KnowledgeDocumentImage': { useKnowledgeImages: () => ({}) },
    '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => { rendered.push(text); return React.createElement('p', {}, text) } },
    './KnowledgeOriginal': { KnowledgeOriginal: () => null },
    './KnowledgeBaseListControls': { KnowledgeLoading: () => null, KnowledgeError: () => null },
  })
  const { KnowledgeDocumentPreview } = loader.load(loader.source('pages/settings/sections/KnowledgeDocumentPreview.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const content = '# 指南\n\n'.repeat(32_000)
  let doc = { id: 'handbook', file_type: 'md', revision: 1, status: 'learned', content }
  const client = { document: async () => doc }
  const render = () => React.act(async () => root.render(React.createElement(KnowledgeDocumentPreview, { client, kbId: 'kb', doc })))
  await render()
  assert.equal(container.querySelector('.knowledge-plain-text')?.textContent, content)
  assert.deepEqual(rendered, [])
  await React.act(async () => button(kb + 'editor.preview').click())
  assert.deepEqual(rendered, [content])
  doc = { ...doc, id: 'converted', file_type: 'pdf' }
  await render()
  assert.equal(container.querySelector('.knowledge-plain-text')?.textContent, content)
  assert.equal(rendered.length, 1)
  doc = { ...doc, revision: 2, content: '# 短正文' }
  await render()
  assert.equal(rendered.at(-1), doc.content)
  assert.equal(container.querySelector('.knowledge-reader-modes'), null)
})

test('HTML 默认静态，显式启停脚本，旧 HTM 与大文件共用阅读入口，SVG 可以看图或读源码', async t => {
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), '@/services/host': { host: { kind: 'browser' } },
    '@/shared/markdown/Markdown': { Markdown: () => { throw new Error('HTML 应使用独立阅读器') } },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/features/settings/KnowledgeDocumentImage': { useKnowledgeImages: () => ({}) },
    './KnowledgeBaseListControls': { KnowledgeLoading: () => null, KnowledgeError: () => null },
  })
  const { KnowledgeDocumentPreview } = loader.load(loader.source('pages/settings/sections/KnowledgeDocumentPreview.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const content = '<!doctype html><html lang="zh-CN"><style>p{color:green}</style><p>团队报价</p><script>document.title="报价"</script></html>'
  let doc = { id: 'price', title: '报价.HTM', source_type: 'file', status: 'learned', error_message: '', revision: 1, content, has_original: false }
  const client = { document: async () => doc }
  const render = () => React.act(async () => root.render(React.createElement(KnowledgeDocumentPreview, { client, kbId: 'kb', doc })))
  await render()
  const frame = container.querySelector('iframe')!
  assert.equal(frame.title, '报价.HTM')
  assert.doesNotMatch(container.textContent!, /originalUnavailable/)
  doc = { ...doc, has_original: true, revision: 2 }
  await render()
  assert.match(container.textContent!, /originalUnavailable/)
  assert.equal(container.querySelector(`button[aria-label="${kb}downloadOriginal"]`), null)
  doc = { ...doc, has_original: false, revision: 3 }
  await render()
  const policyFor = (outer: HTMLIFrameElement) => {
    const wrapper = document.createElement('template')
    wrapper.innerHTML = outer.srcdoc
    const inner = wrapper.content.querySelector('iframe')!
    assert.equal(inner.getAttribute('srcdoc'), doc.content)
    assert.equal(inner.getAttribute('sandbox'), outer.getAttribute('sandbox'))
    return wrapper.content.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!
  }
  assert.equal(frame.getAttribute('sandbox'), '')
  assert.match(policyFor(frame), /script-src 'none'/)
  await React.act(async () => button(kb + 'runScripts').click())
  const active = container.querySelector('iframe')!
  assert.notEqual(active, frame)
  assert.equal(active.getAttribute('sandbox'), 'allow-scripts')
  assert.match(policyFor(active), /frame-src 'none'/)
  await React.act(async () => button(kb + 'stopScripts').click())
  assert.equal(container.querySelector('iframe')?.getAttribute('sandbox'), '')
  assert.equal(container.querySelector('.knowledge-reader-header'), null)
  await React.act(async () => button(kb + 'runScripts').click())
  doc = { ...doc, revision: 2 }
  await render()
  assert.equal(container.querySelector('iframe')?.getAttribute('sandbox'), '')
  await React.act(async () => button(kb + 'editor.source').click())
  assert.equal(container.querySelector('iframe'), null)
  assert.equal(container.querySelector('.knowledge-plain-text')?.textContent, content)
  const reason = '上游返回 HTTP 402，请检查模型、地址和密钥'
  doc = { ...doc, id: 'large', status: 'failed', error_message: reason, content: content + ' '.repeat(131072) }
  await render()
  assert.equal(container.querySelector('iframe'), null)
  assert.equal(container.querySelector('.knowledge-plain-text'), null)
  const cover = container.querySelector('.knowledge-original-cover')!
  assert.ok(cover.querySelector('.knowledge-paper-stack [data-format="html"]'))
  assert.equal(cover.querySelector('h2')?.textContent, doc.title)
  assert.ok(!document.body.textContent?.includes(reason))
  const failure = cover.querySelector<HTMLButtonElement>('button[data-status=failed]')!
  await React.act(async () => failure.click())
  assert.equal(document.querySelector('[data-slot=popover-description]')?.textContent, reason)
  assert.equal(container.querySelector('iframe'), null)
  doc = { ...doc, status: 'pending' }
  await render()
  assert.ok(!document.body.textContent?.includes(reason))
  assert.ok(cover.querySelector('span[data-status=pending]'))
  assert.equal(button(kb + 'editor.preview').getAttribute('aria-expanded'), 'false')
  await React.act(async () => button(kb + 'editor.preview').click())
  assert.match(policyFor(container.querySelector('iframe')!), /script-src 'none'/)
  await React.act(async () => button(kb + 'closePreview').click())
  assert.equal(container.querySelector('iframe'), null)
  assert.ok(container.querySelector('.knowledge-paper-stack'))
  await React.act(async () => button(kb + 'editor.source').click())
  assert.equal(container.querySelector('.knowledge-plain-text')?.textContent, doc.content)
  let imageRead!: () => void
  const loaded = new Promise<void>(resolve => { imageRead = resolve })
  const read = window.FileReader.prototype.readAsDataURL
  t.mock.method(window.FileReader.prototype, 'readAsDataURL', function (this: FileReader, blob: Blob) {
    this.addEventListener('loadend', imageRead, { once: true })
    read.call(this, blob)
  })
  doc = { ...doc, id: 'drawing', title: '插图.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><text>示意图</text></svg>' }
  await render()
  await React.act(async () => { await loaded })
  const graphic = container.querySelector<HTMLImageElement>('.knowledge-svg-image img')!
  assert.equal(graphic.alt, doc.title)
  assert.equal(Buffer.from(graphic.src.split(',')[1], 'base64').toString(), doc.content)
  assert.equal(container.querySelector('iframe, object, .knowledge-svg-image svg'), null)
  await React.act(async () => { graphic.dispatchEvent(new window.Event('error')) })
  assert.ok(container.querySelector('.knowledge-svg-image [role=alert]'))
  await React.act(async () => button(kb + 'editor.source').click())
  assert.equal(container.querySelector('.knowledge-plain-text')?.textContent, doc.content)
  assert.equal(container.querySelector('.knowledge-plain-text svg, iframe, object'), null)
  doc = { ...doc, revision: 3, content: doc.content + ' '.repeat(131072) }
  await render()
  assert.ok(container.querySelector('.knowledge-paper-stack [data-format="svg"]'))
  assert.equal(container.querySelector('.knowledge-svg-image, .knowledge-plain-text'), null)
  await React.act(async () => button(kb + 'editor.source').click())
  assert.equal(container.querySelector('.knowledge-plain-text')?.textContent, doc.content)
})

test('阅读 PDF、可编辑源码与旧资料，只在明确选择时读取和保存原件', async t => {
  const calls: string[] = []
  const host = {
    kind: 'electron',
    officePreview: { createOriginal: async () => { calls.push('preview'); return { url: 'local-preview' } }, revoke: async () => { calls.push('revoke') } },
    saveFile: async (_bytes: Uint8Array, name: string) => { assert.equal(name, 'A.pdf'); calls.push('save'); return { saved: false } },
  }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), '@/services/host': { host },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/features/workspace/OfficePreviewViewport': { OfficePreviewViewport: () => React.createElement('div', {}, 'PDF viewer') },
    '@/features/settings/KnowledgeDocumentImage': { useKnowledgeImages: () => ({}) },
    '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('p', {}, text) },
    './KnowledgeBaseListControls': { KnowledgeLoading: () => null, KnowledgeError: () => null },
  })
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const { KnowledgeDocumentPreview } = loader.load(loader.source('pages/settings/sections/KnowledgeDocumentPreview.tsx'))
  const { canEditKnowledgeDocument, knowledgeOriginalName } = loader.load(loader.source('features/settings/knowledge-document-format.ts'))
  const toolbar = document.body.appendChild(document.createElement('div'))
  t.after(() => toolbar.remove())
  let doc = { id: 'a', kb_id: 'kb', file_type: 'pdf', content_editable: false, has_original: true, url: 'https://example.test/a.pdf', title: 'A', file_name: 'A.md', content: '', size_bytes: 123, revision: 1, status: 'learned' }
  let resolve!: (value: Uint8Array) => void
  const client = {
    document: async () => doc,
    original: async (): Promise<Uint8Array> => { calls.push('read'); return new Uint8Array([1]) },
  }
  const render = () => React.act(async () => root.render(React.createElement(KnowledgeDocumentPreview, { key: doc.id, client, kbId: 'kb', doc, toolbar })))
  await render()
  assert.deepEqual(calls, [])
  assert.equal(toolbar.childElementCount, 0)
  assert.doesNotMatch(container.textContent!, /A\.md|123/)
  assert.equal(canEditKnowledgeDocument(doc), false)
  assert.equal(knowledgeOriginalName({ ...doc, title: '新标题', file_name: '原题.md' }), '原题.pdf')
  assert.equal(knowledgeOriginalName({ ...doc, title: '新标题.pdf', file_name: '原题.md' }), '原题.pdf')
  assert.equal(knowledgeOriginalName({ ...doc, file_type: 'jpg', file_name: '照片.md', title: '照片.JPEG' }), '照片.JPEG')
  await React.act(async () => button(kb + 'editor.preview').click())
  assert.deepEqual(calls, ['read', 'preview'])
  assert.match(container.textContent!, /PDF viewer/)
  const viewport = container.querySelector('.knowledge-original-stage')!.firstElementChild
  await React.act(async () => button(kb + 'focusMode').click())
  assert.equal(button(kb + 'exitFocus').getAttribute('aria-pressed'), 'true')
  await React.act(async () => button(kb + 'exitFocus').click())
  assert.equal(container.querySelector('.knowledge-original-stage')!.firstElementChild, viewport)
  assert.deepEqual(calls, ['read', 'preview'])
  assert.equal(container.querySelector('.knowledge-original-bar'), null)
  assert.ok(toolbar.contains(button(kb + 'closePreview')))
  assert.ok(toolbar.contains(button(kb + 'downloadOriginal')))
  assert.match(toolbar.textContent!, /learned/)
  await React.act(async () => button(kb + 'downloadOriginal').click())
  assert.deepEqual(calls, ['read', 'preview', 'read', 'save'])
  await React.act(async () => button(kb + 'closePreview').click())
  assert.equal(calls.at(-1), 'revoke')
  assert.equal(toolbar.childElementCount, 0)
  assert.ok(container.contains(button(kb + 'editor.preview')))
  await React.act(async () => button(kb + 'editor.preview').click())
  assert.equal(button(kb + 'focusMode').getAttribute('aria-pressed'), 'false')
  await React.act(async () => button(kb + 'focusMode').click())
  client.original = () => new Promise(done => { resolve = done })
  await React.act(async () => button(kb + 'downloadOriginal').click())
  doc = { ...doc, id: 'b', file_type: 'svg', content_editable: true, url: '', content: '<svg><script>example</script></svg>' }
  await render()
  assert.ok(toolbar.querySelector('.knowledge-preview-tools'))
  assert.ok(toolbar.contains(button(kb + 'focusMode')))
  assert.equal(button(kb + 'focusMode').getAttribute('aria-pressed'), 'false')
  assert.equal(calls.filter(call => call === 'revoke').length, 2)
  await React.act(async () => resolve(new Uint8Array([2])))
  assert.equal(calls.filter(call => call === 'save').length, 1)
  await React.act(async () => button(kb + 'editor.source').click())
  assert.match(container.textContent!, /<svg><script>example<\/script><\/svg>/)
  assert.equal(container.querySelector('script'), null)
  assert.equal(container.textContent!.includes(kb + 'downloadOriginal'), false)
  assert.equal(canEditKnowledgeDocument({}), true)
  assert.equal(canEditKnowledgeDocument({ file_type: null, content_editable: false }), false)

  let reads = 0
  client.original = async () => { reads++; return new Uint8Array([1]) }
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => { assert.equal(blob.type, 'image/webp'); return 'blob:cover' })
  t.mock.method(URL, 'revokeObjectURL', () => {})
  const save = t.mock.method(host, 'saveFile', async () => ({ saved: true }))
  doc = { ...doc, id: 'w', file_type: 'webp', content_editable: false, title: '封面', file_name: '原图.md', content: '', url: 'https://example.test/w.webp' }
  await render()
  assert.equal(reads, 0)
  await React.act(async () => button(kb + 'editor.preview').click())
  assert.equal(container.querySelector('.knowledge-original-stage img')?.getAttribute('src'), 'blob:cover')
  assert.equal(save.mock.callCount(), 0)
  await React.act(async () => button(kb + 'downloadOriginal').click())
  assert.equal(save.mock.calls[0].arguments[1], '原图.webp')
})

test('长 TXT 分块保留原文，学习状态更新复用正文，切换修订后显示新内容', async t => {
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), '@/services/host': { host: { kind: 'browser' } },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/features/settings/KnowledgeDocumentImage': { useKnowledgeImages: () => ({}) },
    '@/shared/markdown/Markdown': { Markdown: () => { throw new Error('TXT 进入了 Markdown 渲染器') } },
    './KnowledgeBaseListControls': { KnowledgeLoading: () => null, KnowledgeError: () => null },
  })
  const { KnowledgeDocumentPreview } = loader.load(loader.source('pages/settings/sections/KnowledgeDocumentPreview.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  let doc = { id: 'txt', kb_id: 'kb', file_type: 'txt', title: 'sample.txt', status: 'learning', revision: 1 }
  let content = 'A'.repeat(4095) + '🙂' + 'B'.repeat(4095) + '\r\n' + '长行'.repeat(100_000) + '\n\n<svg>\t末尾\r\n'
  let reads = 0
  const client = { document: async () => { reads++; return { ...doc, content } } }
  const render = () => React.act(async () => root.render(React.createElement(KnowledgeDocumentPreview, { client, kbId: 'kb', doc })))
  await render()
  const chunks = [...container.querySelectorAll('.knowledge-text-chunk')]
  assert.ok(chunks.length > 1)
  assert.equal(chunks.map(chunk => chunk.textContent).join(''), content)
  for (const chunk of chunks) {
    const text = chunk.textContent!
    assert.ok(text.length <= 4097)
    assert.doesNotMatch(text, /[\uD800-\uDFFF]/u)
    assert.ok(!text.endsWith('\r'))
  }
  assert.ok(chunks.at(-1)?.lastElementChild?.matches('br'))
  assert.equal(container.querySelector('svg'), null)
  doc = { ...doc, status: 'learned' }
  await render()
  assert.equal(reads, 1)
  assert.equal(container.querySelector('.knowledge-text-chunk'), chunks[0])
  doc = { ...doc, revision: 2 }
  content = '新正文'
  await render()
  assert.equal(reads, 2)
  assert.equal(container.querySelector('.knowledge-plain-text')?.textContent, content)
  assert.equal(container.querySelector('.knowledge-text-chunk'), null)
})

test('图片默认使用全局模型，未知回执复用原键，旧版要求选模后仅按原上下文继续', async t => {
  const inputs: protocol.KnowledgeImportInput[] = []
  const saved: string[] = []
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@monkeyai/protocol': protocol, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { KnowledgeImportDialog } = loader.load(loader.source('pages/settings/sections/KnowledgeImportDialog.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const client = {
    importModels: async () => ({ items: [{ id: 'model', display_name: 'Vision' }] }),
    importFile: async (_kb: string, input: protocol.KnowledgeImportInput) => {
      inputs.push(input)
      if (inputs.length === 1) throw new Error('offline')
      if (inputs.length === 2) return { status: 'failed', error: '图片解析需要 JPG/PNG 原件和 model_id', retryable: false, import_context: 'original' }
      return { status: 'completed', document_id: 'saved' }
    },
    importResult: async (_kb: string, context: string) => { assert.equal(context, 'original'); return { exists: false } },
  }
  await React.act(async () => root.render(React.createElement(KnowledgeImportDialog, { client, kbId: 'kb', parentId: 'folder', onClose() {}, onSaved: (id: string) => saved.push(id) })))
  const fileInput = document.querySelector('#kb-import-file')!
  Object.defineProperty(fileInput, 'files', { value: [new window.File(['image bytes'], 'a.jpeg')] })
  await React.act(async () => fileInput.dispatchEvent(new window.Event('change', { bubbles: true })))
  const name = document.querySelector<HTMLInputElement>('#kb-import-title')!
  assert.equal(name.value, 'a.jpeg')
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(name, '  封面  ')
    name.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.equal(document.querySelector('#kb-import-model'), null)
  async function click(label: string) {
    await React.act(async () => { button(label).click(); await new Promise(resolve => setTimeout(resolve, 25)) })
  }
  await click(kb + 'importOriginal')
  await click('settings.resources.retry')
  assert.equal(button('settings.resources.retry').disabled, true)
  const select = document.querySelector<HTMLSelectElement>('#kb-import-model')!
  select.value = 'model'
  await React.act(async () => select.dispatchEvent(new window.Event('change', { bubbles: true })))
  await click('settings.resources.retry')
  assert.equal(inputs.length, 3)
  assert.match(inputs[0].upload_key!, /^[a-f0-9]{32}$/)
  assert.equal(name.disabled, true)
  assert.equal('model_id' in inputs[0], false)
  assert.equal(inputs[0].file_name, 'a.jpeg')
  assert.equal(inputs[0].title, '封面')
  assert.deepEqual(inputs[1], inputs[0])
  assert.equal(atob(inputs[0].data_base64!), 'image bytes')
  assert.deepEqual(inputs[2], { import_context: 'original', title: '封面', parent_id: 'folder', model_id: 'model' })
  assert.deepEqual(saved, ['saved'])
})

test('PDF 显示已发送百分比，转换期间只查询原任务，关闭后停止轮询', async t => {
  const queries: string[] = [], saved: string[] = []
  let upload!: (result: protocol.KnowledgeImportResult) => void
  let sent = 0
  let key = ''
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@monkeyai/protocol': protocol, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { KnowledgeImportDialog } = loader.load(loader.source('pages/settings/sections/KnowledgeImportDialog.tsx'))
  const client = {
    importFile: (_kb: string, input: protocol.KnowledgeImportInput) => {
      assert.equal(input.title, undefined)
      key = input.upload_key!
      return new Promise<protocol.KnowledgeImportResult>(resolve => { upload = resolve })
    },
    importProgress: async (_kb: string, requestKey: string) => {
      assert.equal(requestKey, key)
      return { sent, total: 1200 }
    },
    importStatus: async (_kb: string, context: string) => { queries.push(context); return { status: 'completed', document_id: 'doc' } },
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  async function start(key: string) {
    await React.act(async () => root.render(React.createElement(KnowledgeImportDialog, { key, client, kbId: 'kb', parentId: null, onClose() {}, onSaved: (id: string) => saved.push(id) })))
    const input = document.querySelector('#kb-import-file')!
    Object.defineProperty(input, 'files', { value: [new window.File(['pdf'], 'report.pdf')] })
    await React.act(async () => input.dispatchEvent(new window.Event('change', { bubbles: true })))
    sent = 300
    await React.act(async () => { button(kb + 'importOriginal').click(); await new Promise(resolve => setTimeout(resolve, 30)) })
    assert.equal(document.querySelector('progress')?.value, 25)
    assert.match(document.body.textContent!, /25%/)
    sent = 1200
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
    assert.ok(document.body.textContent?.includes(kb + 'processingOriginal'))
    await React.act(async () => upload({ status: 'pending', task_context: 'task', poll_after_seconds: 1 }))
    assert.ok(document.body.textContent?.includes(kb + 'converting'))
    assert.equal(document.querySelector('progress')?.hasAttribute('value'), false)
  }
  await start('closed')
  await React.act(async () => root.render(null))
  await start('active')
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)) })
  assert.deepEqual(queries, ['task'])
  assert.deepEqual(saved, ['doc'])
})

test('WebP 按全局模型导入，配置错误显示服务端原因，只有用户重试才再次提交', async t => {
  const inputs: protocol.KnowledgeImportInput[] = [], saved: string[] = []
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@monkeyai/protocol': protocol, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { KnowledgeImportDialog } = loader.load(loader.source('pages/settings/sections/KnowledgeImportDialog.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const client = {
    importFile: async (_kb: string, input: protocol.KnowledgeImportInput) => {
      inputs.push(input)
      return inputs.length === 1 ? { status: 'failed', error: '知识库视觉模型未配置', import_context: 'original' } : { status: 'completed', document_id: 'doc' }
    },
    importResult: async () => ({ exists: false }),
  }
  await React.act(async () => root.render(React.createElement(KnowledgeImportDialog, { client, kbId: 'kb', parentId: null, onClose() {}, onSaved: (id: string) => saved.push(id) })))
  const input = document.querySelector('#kb-import-file')!
  Object.defineProperty(input, 'files', { value: [new window.File(['webp'], 'cover.webp')] })
  await React.act(async () => input.dispatchEvent(new window.Event('change', { bubbles: true })))
  await React.act(async () => { button(kb + 'importOriginal').click(); await new Promise(resolve => setTimeout(resolve, 25)) })
  assert.equal(inputs.length, 1)
  assert.equal('model_id' in inputs[0], false)
  assert.equal(document.querySelector('[role=alert]')?.textContent, '知识库视觉模型未配置')
  assert.equal(document.querySelector('#kb-import-model'), null)
  await React.act(async () => button('settings.resources.retry').click())
  assert.deepEqual(inputs[1], { import_context: 'original' })
  assert.deepEqual(saved, ['doc'])
})

test('旧宿主拒绝 PNG 模型查询、旧 runtime 拒绝 PDF 上传时提示重启并停止重试', async t => {
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@monkeyai/protocol': protocol, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { KnowledgeImportDialog } = loader.load(loader.source('pages/settings/sections/KnowledgeImportDialog.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const client = {
    importModels: async () => { throw new Error("Error invoking remote method 'account:request': Error: invalid_request") },
    importFile: async (_kb: string, input: protocol.KnowledgeImportInput) => {
      if (input.file_name?.endsWith('.png')) return { status: 'failed', error: '图片解析需要 JPG/PNG 原件和 model_id', import_context: 'original' }
      throw Object.assign(new Error('Method not found'), { code: -32601 })
    },
  }
  await React.act(async () => root.render(React.createElement(KnowledgeImportDialog, { client, kbId: 'kb', parentId: null, onClose() {}, onSaved() {} })))
  const input = document.querySelector<HTMLInputElement>('#kb-import-file')!
  assert.equal(input.hidden, true)
  assert.ok(button(kb + 'chooseFile'))
  assert.match(document.querySelector('#kb-import-formats')!.textContent!, /PDF · JPEG · PNG · WEBP/)
  const dropped = new window.Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(dropped, 'dataTransfer', { value: { files: [new window.File(['pdf'], '拖入文件.pdf')] } })
  await React.act(async () => document.querySelector('.knowledge-file-picker')!.dispatchEvent(dropped))
  assert.equal(document.querySelector('#kb-import-name')?.textContent, '拖入文件.pdf')
  assert.ok(button(kb + 'changeFile'))
  for (const name of ['image.png', 'file.pdf']) {
    Object.defineProperty(input, 'files', { configurable: true, value: [new window.File(['file bytes'], name)] })
    await React.act(async () => input.dispatchEvent(new window.Event('change', { bubbles: true })))
    assert.equal(document.querySelector('#kb-import-name')?.textContent, name)
    assert.equal(button(kb + 'importOriginal').disabled, false)
    await React.act(async () => { button(kb + 'importOriginal').click(); await new Promise(resolve => setTimeout(resolve, 30)) })
    assert.equal(document.querySelector('[role=alert]')?.textContent, kb + 'fileClientUnavailable')
    assert.equal(button(kb + 'importOriginal').disabled, true)
    assert.doesNotMatch(document.body.textContent!, /invalid_request|settings\.resources\.retry/)
  }
  const { isMissingAccountMethod } = loader.load(loader.source('shared/errors.ts'))
  assert.equal(isMissingAccountMethod(Object.assign(new Error('invalid_request'), { code: -32602 })), false)
})

test('聊天取图按需重验账号原件，收起后释放，错库回执无法取图', async t => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const requests: string[] = [], released: string[] = []
  const account = { user: { id: 'user' }, server: { url: 'https://test.invalid' } }
  const info = { kb_id: 'kb', document_id: 'doc', read_tool: 'kb_get_document_image', file_type: 'webp', preview_url: 'https://ignored.invalid' }
  const call = { id: 'i', status: 'completed', name: 'mcp__c123__kb_get_document_image', input: { kb_id: 'kb', document_id: 'doc' }, output: JSON.stringify(info) }
  const client = {
    async document(id: string, doc: string) {
      requests.push(id, doc)
      return { kb_id: id, id: doc, has_original: true, url: 'account-original', file_type: 'webp', title: '实拍图' }
    },
    async original(_id: string, _doc: string, url: string) { requests.push(url); return new Uint8Array([1]) },
  }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), '@/entities/account/store': { useAuth: (get: (state: { account: typeof account }) => unknown) => get({ account }) },
    '@/entities/account/useKnowledgeClient': { useKnowledgeClient: () => client },
    '@/entities/tool-call/output': { fetchToolDetail: async () => { requests.push('detail'); return call } },
  })
  const { KnowledgeResultImage, isKnowledgeImageCall } = loader.load(loader.source('features/sessions/KnowledgeResultImage.tsx'))
  assert.ok(isKnowledgeImageCall(call))
  assert.equal(isKnowledgeImageCall({ ...call, status: 'failed' }), false)
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => { assert.equal(blob.type, 'image/webp'); return 'blob:account-image' })
  t.mock.method(URL, 'revokeObjectURL', (url: string) => released.push(url))
  const render = (current: object) => React.act(async () => root.render(React.createElement(KnowledgeResultImage, { call: current, sessionId: 's' })))
  await render(call)
  assert.equal(requests.length, 0)
  await React.act(async () => button('image.open').click())
  assert.deepEqual(requests, ['kb', 'doc', 'account-original'])
  assert.equal(container.querySelector('img')?.alt, '实拍图')
  await React.act(async () => button(kb + 'closePreview').click())
  assert.deepEqual(released, ['blob:account-image'])
  await render({ ...call, id: 'bad', output: JSON.stringify({ ...info, kb_id: 'other' }) })
  await React.act(async () => button('image.open').click())
  assert.equal(container.querySelector('img'), null)
  assert.deepEqual(requests, ['kb', 'doc', 'account-original'])
  await render({ ...call, id: 'deferred', deferredDetail: true, input: undefined, output: undefined })
  await React.act(async () => button('image.open').click())
  assert.deepEqual(requests.slice(3), ['detail', 'kb', 'doc', 'account-original'])
  await render({ ...call, id: 'slow' })
  let finish!: (doc: Awaited<ReturnType<typeof client.document>>) => void
  t.mock.method(client, 'document', () => new Promise(resolve => { finish = resolve }))
  await React.act(async () => button('image.open').click())
  account.user.id = 'other-user'
  await render({ ...call, id: 'slow' })
  await React.act(async () => finish({ kb_id: 'kb', id: 'doc', has_original: true, url: 'old-account', file_type: 'webp', title: '旧账号' }))
  assert.equal(container.querySelector('img'), null)
  assert.equal(requests.includes('old-account'), false)
})

/**
 * [INPUT]: 工作区 Markdown 预览、图片路径、Marp 渲染器和隔离 DOM。
 * [OUTPUT]: 验证正文图片的会话读取、刷新与去重，以及元数据分离和幻灯片隔离。
 * [POS]: 文件预览回归，从文档入口核对实际渲染结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { markdownFrontmatter } from '../src/features/workspace/markdown-frontmatter.ts'
import { marpPreviewDocument } from '../src/features/workspace/marp-preview.ts'
import { workspaceDocumentImagePath } from '../src/shared/workspace-path.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const deck = `---
marp: true
theme: gaia
paginate: true
size: 16:9
footer: MonkeyCode · 长亭科技
style: |
  section { font-family: "PingFang SC", sans-serif; }
  strong { color: #1a7f4b; }
---
<!-- _class: lead -->
# MonkeyCode

给工程团队的 **AI 开发平台**

---

# 第二页
`

test('frontmatter handles multiline YAML, BOM, CRLF and end-of-document delimiters', () => {
  const parsed = markdownFrontmatter(deck)
  assert.equal(parsed.marp, true)
  assert.match(parsed.frontmatter!, /strong \{ color: #1a7f4b; \}/)
  assert.ok(parsed.body.startsWith('<!-- _class: lead -->'))
  assert.match(parsed.body, /\n---\n/)
  assert.equal(markdownFrontmatter('\uFEFF' + deck.replaceAll('\n', '\r\n')).marp, true)
  assert.deepEqual(markdownFrontmatter('---\ntitle: Test\n...'), { body: '', frontmatter: 'title: Test', marp: false })
  assert.equal(markdownFrontmatter('---\n"marp": true # slides\n---\n# Title').marp, true)
  for (const yaml of ['marp: false', 'marp: "true"', 'title: marp: true', 'title: Test\noptions:\n  marp: true']) {
    assert.equal(markdownFrontmatter(`---\n${yaml}\n---\n# Title`).marp, false)
  }
})

test('ordinary separators, headings, fenced examples and incomplete frontmatter remain intact', () => {
  for (const text of [
    '---\n\nParagraph\n\n---\n# Title',
    'Title\n---\nBody',
    '# Title\n\n---\nmarp: true\n---',
    '```yaml\n---\nmarp: true\n---\n```',
    '---\nmarp: true\ntheme: gaia',
  ]) assert.deepEqual(markdownFrontmatter(text), { body: text, marp: false })
  assert.deepEqual(markdownFrontmatter('---\ntitle: [invalid\n---\n# Body'), {
    body: '# Body', frontmatter: 'title: [invalid', marp: false,
  })
})

test('Marp applies the screenshot theme, slide size, footer, styles and pagination', () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(marpPreviewDocument(deck))
  try {
    const document = dom.window.document
    const slides = [...document.querySelectorAll('section')]
    assert.equal(slides.length, 2)
    assert.equal(slides[0].className, 'lead')
    assert.deepEqual(slides.map(slide => slide.querySelector('h1')?.textContent), ['MonkeyCode', '第二页'])
    assert.deepEqual(slides.map(slide => slide.getAttribute('data-marpit-pagination')), ['1', '2'])
    assert.ok(slides.every(slide => slide.querySelector('footer')?.textContent === 'MonkeyCode · 长亭科技'))
    assert.ok([...document.querySelectorAll('.marpit > svg')].every(svg => svg.getAttribute('viewBox') === '0 0 1280 720'))
    assert.match(document.head.textContent!, /#1a7f4b/)
    assert.match(document.head.textContent!, /gaia/)
    assert.doesNotMatch(document.body.textContent!, /marp: true|theme: gaia|_class: lead/)
    assert.equal(document.querySelector('h2'), null, 'frontmatter must not become a Setext heading')
  } finally { dom.window.close() }
})

test('Marp keeps user HTML inert and cannot break out of the generated style element', () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(marpPreviewDocument(`---
marp: true
style: |
  section::before { content: "</style><script id='injected'>alert(1)</script>"; }
---
# Title
<script id="raw-script">alert(2)</script>
<img src="x" onerror="alert(3)">
`))
  try {
    assert.equal(dom.window.document.querySelector('#injected, #raw-script, [onerror]'), null)
    assert.equal(dom.window.document.querySelectorAll('section').length, 1)
  } finally { dom.window.close() }
})

test('workspace Markdown preview separates metadata and switches to isolated Marp preview', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const rendered: string[] = []
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: () => null },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => {
      rendered.push(text)
      return React.createElement('article', null, text)
    } },
    './HtmlPreview': { HtmlPreview: ({ content }: { content: string }) => React.createElement('iframe', { srcDoc: content }) },
  })
  const { MarkdownPreview } = loader.load(loader.source('features/workspace/MarkdownPreview.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (content: string, active = true) => {
    await React.act(async () => root.render(React.createElement(MarkdownPreview, {
      scope: { accountId: 'account', sessionId: 'session' }, path: '/project/example.md', content, active, revision: 0,
    })))
  }
  await render('---\ntitle: Example\nauthors: [Alice, Bob]\n---\n# Body')
  assert.equal(container.querySelector('pre[data-language="yaml"]')?.textContent, 'title: Example\nauthors: [Alice, Bob]')
  assert.equal(container.querySelector('[data-number]')?.getAttribute('data-number'), '2')
  assert.equal(rendered.at(-1), '# Body')
  await render(deck)
  assert.ok(container.querySelector('iframe')?.srcdoc.includes('data-marpit-pagination="2"'))
  assert.equal(container.querySelector('pre[data-language="yaml"]'), null)
  await render(deck, false)
  assert.equal(container.querySelector('iframe'), null, 'hidden files must release their preview')
  await render('# Plain Markdown')
  assert.equal(container.querySelector('pre[data-language="yaml"]'), null)
  assert.equal(rendered.at(-1), '# Plain Markdown')
})

test('文档图片定位保留执行设备路径与临时目录边界', () => {
  const temporary = '@temporary/%2Fprivate%2Ftmp/'
  const cases = [
    ['docs/guides/report.md', '../assets/图.png', 'docs/assets/图.png'],
    ['README.md', './photo.png', 'photo.png'],
    ['file:///project/%E6%96%87%E6%A1%A3/report.md', 'photo.png', '/project/文档/photo.png'],
    ['C:\\project\\docs\\report.md', 'assets\\图.png', 'C:/project/docs/assets/图.png'],
    ['/report.md', 'assets/a.png', '/assets/a.png'],
    ['docs/a.md', '/project/图.png', '/project/图.png'],
    ['docs/a.md', 'file:///D:/assets/%23图.png', 'file:///D:/assets/%23图.png'],
    [temporary + 'report/a.md', '../assets/a.png', temporary + 'assets/a.png'],
    [temporary + 'report/a.md', '../../escape.png', null],
    ['docs/a.md', '../../escape.png', null],
    ['docs/a.md', '//example.com/image.png', null],
    ['docs/a.md', 'custom:image.png', null],
  ] as const
  for (const [document, image, expected] of cases) assert.equal(workspaceDocumentImagePath(document, image), expected)
})

test('文件预览按来源会话读取配图，刷新时重读同名文件', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const reads: { sessionId: string; path: string }[] = []
  const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC'
  const content = '![官网首页](assets/%E9%A6%96%E9%A1%B5%20%231.png?v=2#detail)\n\n![重复引用](assets/首页%20%231.png)\n\n![外链](https://example.com/image.png)'
  let missing = false
  let failDocumentRead = false
  const loader = createSourceLoader({
    'markstream-react': { ...await import('markstream-react'), __esModule: true },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/host': { host: {}, windowTarget: () => null },
    '@/shared/theme/ThemeProvider': { useIsDark: () => false },
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/files': { clientFiles: {
      scopeKey: () => '',
      preview: async (_agent: unknown, { sessionId, path }: { sessionId: string; path: string }) => {
        if (path.endsWith('.md')) {
          if (failDocumentRead) throw new Error('offline')
          return { kind: 'markdown', path, content }
        }
        reads.push({ sessionId, path })
        return missing ? { kind: 'unavailable', reason: 'missing' } : { kind: 'image', imageUrl }
      },
    } },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    './HtmlPreview': { HtmlPreview: () => null },
    './OfficePreview': { OfficePreview: () => null },
    './FileChanges': { FileChanges: () => null },
    './VideoFilePreview': { VideoFilePreview: () => null },
  })
  const { FileViewer } = loader.load(loader.source('features/workspace/FileViewer.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (sessionId: string, path: string) => {
    await React.act(async () => root.render(React.createElement(FileViewer, {
      scope: { accountId: 'account', sessionId: 'viewer' }, cwd: '/project', active: true,
      file: { source: 'workspace', path, mode: 'preview', origin: { cwd: '/project', sessionId } },
    })))
    await dom.reveal()
    assert.equal(container.querySelector('img[alt="官网首页"]')?.getAttribute('src'), imageUrl)
    assert.ok(container.querySelector('.markdown-image-remote'))
  }
  const refresh = async () => {
    await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="files.refresh"]')!.click())
    await dom.reveal()
  }
  await render('source', '/project/outputs/article/report.md')
  missing = true
  failDocumentRead = true
  await refresh()
  assert.equal(container.querySelector('img[alt="官网首页"]')?.getAttribute('src'), imageUrl, '正文刷新失败时保留已读图片')
  failDocumentRead = false
  await refresh()
  assert.ok(!container.querySelector('img[alt="官网首页"]'), '删除后刷新应去掉旧图')
  missing = false
  await refresh()
  assert.equal(container.querySelector('img[alt="官网首页"]')?.getAttribute('src'), imageUrl, '补回同名图片后应恢复')
  await render('other', 'archive/report.md')
  assert.deepEqual(reads, [
    { sessionId: 'source', path: 'outputs/article/assets/首页 #1.png' },
    { sessionId: 'source', path: 'outputs/article/assets/首页 #1.png' },
    { sessionId: 'source', path: 'outputs/article/assets/首页 #1.png' },
    { sessionId: 'other', path: 'archive/assets/首页 #1.png' },
  ])
})

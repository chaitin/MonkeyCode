import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { markdownFrontmatter } from '../src/features/workspace/markdown-frontmatter.ts'
import { marpPreviewDocument } from '../src/features/workspace/marp-preview.ts'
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
      scope: { accountId: 'account', sessionId: 'session' }, path: '/project/example.md', content, active,
    })))
  }
  await render('---\ntitle: Example\nauthors: [Alice, Bob]\n---\n# Body')
  assert.equal(container.querySelector('.workspace-markdown-frontmatter')?.textContent, 'title: Example\nauthors: [Alice, Bob]')
  assert.equal(rendered.at(-1), '# Body')
  await render(deck)
  assert.ok(container.querySelector('iframe')?.srcdoc.includes('data-marpit-pagination="2"'))
  assert.equal(container.querySelector('.workspace-markdown-frontmatter'), null)
  await render(deck, false)
  assert.equal(container.querySelector('iframe'), null, 'hidden files must release their preview')
  await render('# Plain Markdown')
  assert.equal(container.querySelector('.workspace-markdown-frontmatter'), null)
  assert.equal(rendered.at(-1), '# Plain Markdown')
})

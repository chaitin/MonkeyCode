import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const entry = '.monkeyai/design/1/artifacts/slide/index.html'
const asset = '.monkeyai/design/1/artifacts/slide/assets/large.png'
const protectedUrl = 'http://127.0.0.1:3210/files/session.signature/assets/large.png'
const slide = { id: 'slide', type: 'html', entry: 'artifacts/slide/index.html', slideIndex: 1, draft: false }

for (const mode of ['image', 'editable'] as const) test(`PPTX ${mode} export resolves oversized images through the protected file channel`, async t => {
  const dom = createMarkdownDom()
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const children: Array<{ window: { close(): void } }> = []
  const calls: Array<[string, { sessionId: string; path: string }]> = []
  const rendered: string[] = [], packaged: string[] = []
  const nativeRender: Array<{ scope: unknown; path: string; width: number; height: number }> = []
  let downloads = 0
  const createElement = document.createElement.bind(document)
  const append = document.body.append.bind(document.body)
  document.createElement = ((tagName: string, options?: ElementCreationOptions) => {
    const element = createElement(tagName, options)
    if (tagName === 'a') element.click = () => { downloads++ }
    return element
  }) as typeof document.createElement
  document.body.append = (...nodes) => {
    append(...nodes)
    for (const node of nodes) {
      if (!(node instanceof window.HTMLIFrameElement)) continue
      rendered.push(node.srcdoc)
      const child = new JSDOM(node.srcdoc)
      children.push(child)
      const doc = child.window.document
      child.window.HTMLElement.prototype.getBoundingClientRect = () => new child.window.DOMRect(0, 0, 1920, 1080)
      child.window.CSSStyleDeclaration.prototype[Symbol.iterator] = function* (this: CSSStyleDeclaration) {
        for (let index = 0; index < this.length; index++) yield this.item(index)
      }
      Object.defineProperty(doc, 'fonts', { value: { ready: Promise.resolve() } })
      for (const image of doc.images) {
        Object.defineProperty(image, 'complete', { value: true })
        Object.defineProperty(image, 'naturalWidth', { value: 1920 })
      }
      doc.createRange = () => ({ selectNodeContents() {}, getClientRects: () => [], detach() {} })
      Object.defineProperty(node, 'contentDocument', { value: doc, configurable: true })
      Object.defineProperty(node, 'contentWindow', { value: child.window, configurable: true })
      child.window.domToPptx = { exportToPptx: async (slides: Element[]) => {
        packaged.push(...slides.map(slide => slide.outerHTML))
        return new Blob(['x'.repeat(1024)], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })
      } }
      const appendHead = doc.head.append.bind(doc.head)
      doc.head.append = (script: HTMLScriptElement) => {
        appendHead(script)
        assert.equal(script.getAttribute('src'), '/pptx-export/dom-to-pptx.bundle.js')
        queueMicrotask(() => script.dispatchEvent(new child.window.Event('load')))
      }
      queueMicrotask(() => node.dispatchEvent(new window.Event('load')))
    }
  }
  t.after(() => { for (const child of children) child.window.close(); dom.close() })
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: { sessionId: string; path: string }) => {
      calls.push([method, params])
      if (method === '_monkeyai/workspace/link') return { url: protectedUrl }
      if (params.path === asset) return { path: asset, kind: 'unavailable', reason: 'too_large' }
      assert.equal(params.path, entry)
      return { path: entry, kind: 'html', content: '<html><body><!-- <img src="assets/example.png"> --><section class="slide"><h1>Title</h1><img src="assets/large.png"></section></body></html>' }
    } }) },
    '@/entities/account/store': { useAuth: { getState: () => ({ account: { id: 'account' } }) } },
    '@/services/host': { host: { kind: 'electron', htmlPreview: { render: async (scope: unknown, path: string, content: string, width: number, height: number) => {
      nativeRender.push({ scope, path, width, height })
      assert.ok(content.includes(protectedUrl))
      return 'data:image/png;base64,AA=='
    } } } },
  })
  const { exportSlideDeckInBrowser } = loader.load(loader.source('features/design-canvas/browser-export-pptx.ts'))
  const result = await exportSlideDeckInBrowser({ sessionId: 'session', designPath: '.monkeyai/design/1', nodes: [slide], fileName: 'presentation.pptx', mode })
  assert.deepEqual(result, { saved: true, slideCount: 1 })
  assert.deepEqual(calls, [
    ['_monkeyai/workspace/read', { sessionId: 'session', path: entry }],
    ['_monkeyai/workspace/read', { sessionId: 'session', path: asset }],
    ['_monkeyai/workspace/link', { sessionId: 'session', path: asset }],
  ])
  assert.equal(packaged.length, 1)
  assert.equal(downloads, 1)
  if (mode === 'image') {
    assert.deepEqual(nativeRender, [{ scope: { accountId: 'account', sessionId: 'session' }, path: entry, width: 1920, height: 1080 }])
    assert.match(packaged[0]!, /data:image\/png;base64,AA==/)
  } else {
    assert.equal(nativeRender.length, 0)
    assert.ok(rendered[0]!.includes(protectedUrl))
    assert.ok(packaged[0]!.includes(protectedUrl))
    assert.match(packaged[0]!, /Title/)
  }
})

for (const mode of ['image', 'editable'] as const) test(`PPTX ${mode} export does not silently ignore a failed large-image link`, async () => {
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (method: string, { path }: { path: string }) => {
      if (method === '_monkeyai/workspace/link') throw new Error('asset_link_failed')
      return path === entry ? { path, kind: 'html', content: '<main>Title<img src="assets/large.png"></main>' } : { path, kind: 'unavailable', reason: 'too_large' }
    } }) },
    '@/entities/account/store': { useAuth: { getState: () => ({ account: { id: 'account' } }) } },
    '@/services/host': { host: { kind: 'electron', htmlPreview: { render: async () => assert.fail('a failed image must not render') } } },
  })
  const { exportSlideDeckInBrowser } = loader.load(loader.source('features/design-canvas/browser-export-pptx.ts'))
  await assert.rejects(exportSlideDeckInBrowser({ sessionId: 'session', designPath: '.monkeyai/design/1', nodes: [slide], fileName: 'presentation.pptx', mode }), /asset_link_failed/)
})

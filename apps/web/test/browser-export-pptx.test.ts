/**
 * [INPUT]: 依赖真实设计界面模块与隔离的本机宿主夹具。
 * [OUTPUT]: 验证已有文件另存、本机与远程导出报告语言、素材读取及本地化错误恢复。
 * [POS]: 设计界面回归；远程路径另有独立用例。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import type { SlideDeckValidation } from '@monkeyai/host-bridge'

const locale = await initTestI18n('zh-CN', 'de-DE', 'ar')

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
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'electron', htmlPreview: { render: async (scope: unknown, path: string, content: string, width: number, height: number) => {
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
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'electron', htmlPreview: { render: async () => assert.fail('a failed image must not render') } } },
  })
  const { exportSlideDeckInBrowser } = loader.load(loader.source('features/design-canvas/browser-export-pptx.ts'))
  await assert.rejects(exportSlideDeckInBrowser({ sessionId: 'session', designPath: '.monkeyai/design/1', nodes: [slide], fileName: 'presentation.pptx', mode }), /asset_link_failed/)
})

test('a failed export releases image proxies that finish creating after another asset fails', async () => {
  const released: string[] = []
  let finish!: (url: string) => void
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/files': { clientFiles: {
      preview: async (_agent: unknown, { path }: { path: string }) => path === entry ? { kind: 'html', content: '<main><img src="failed.png"><img src="late.png"></main>' } : { kind: 'unavailable', reason: 'too_large' },
      resourceUrl: async (_agent: unknown, { path }: { path: string }) => {
        if (path.endsWith('failed.png')) throw new Error('asset_link_failed')
        return new Promise<string>(resolve => { finish = resolve })
      },
      releaseResource: (url: string) => { released.push(url) },
    } },
    '@/entities/account/store': { useAuth: { getState: () => ({ account: { id: 'account' } }) } },
    '@/services/host': { windowTarget: () => null, host: { kind: 'browser' } },
  })
  const { exportSlideDeckInBrowser } = loader.load(loader.source('features/design-canvas/browser-export-pptx.ts'))
  await assert.rejects(exportSlideDeckInBrowser({ sessionId: 'session', designPath: '.monkeyai/design/1', nodes: [slide], fileName: 'presentation.pptx', mode: 'editable' }), /asset_link_failed/)
  finish('http://127.0.0.1/files/late/image')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(released, ['http://127.0.0.1/files/late/image'])
})

function deliveryFixture(options: { kind?: string; language?: string; validation?: SlideDeckValidation | null } = {}) {
  const calls = { prepared: 0, native: 0, browser: 0 }
  const nativeRequests: Record<string, unknown>[] = []
  const validation = options.validation === null ? undefined : options.validation ?? { version: 1, status: 'passed', checkedSlides: 1, totalSlides: 1, outputDigest: 'a'.repeat(64), reportPath: '.monkeyai/design/1/report.html', issues: [] }
  const loader = createSourceLoader({
    i18next: { __esModule: true, default: { language: options.language } },
    '@/services/host': { windowTarget: () => undefined, host: { kind: options.kind ?? 'electron', exportSlideDeck: async (_scope: unknown, request: Record<string, unknown>) => { calls.native++; nativeRequests.push(request); return { saved: request.acceptedWarningDigest !== undefined && request.acceptedWarningDigest === validation?.outputDigest, slideCount: 1, workspacePath: '/workspace/presentation.pptx', validation, validationAccepted: validation?.status === 'passed' || (request.acceptedWarningDigest !== undefined && request.acceptedWarningDigest === validation?.outputDigest) } } } },
    '@/services/design': { designCall: async (method: string) => { assert.equal(method, 'canvas_prepare_pptx'); calls.prepared++; return { manifestPath: '.monkeyai/design/1/slide-manifest.json', outputPath: 'presentation.pptx', slideCount: 1 } } },
    '@/entities/account/store': { useAuth: { getState: () => ({ account: { id: 'account' } }) } },
    './browser-export-pptx': { exportSlideDeckInBrowser: async () => { calls.browser++; return { saved: true, slideCount: 1 } } },
  })
  return { ...loader.load(loader.source('features/design-canvas/export-pptx.ts')), calls, nativeRequests }
}
const deliveryInput = { sessionId: 'session', designPath: '.monkeyai/design/1', nodes: [slide], mode: 'editable', saveDialog: false }

test('新报告使用发起窗口的语言，本机与远程请求指向各自的执行设备', async () => {
  const local = deliveryFixture({ language: 'ja-JP' })
  await local.exportSlideDeck(deliveryInput)
  assert.equal(local.nativeRequests[0]?.language, 'ja-JP')
  const loader = createSourceLoader({
    i18next: { __esModule: true, default: { language: 'ar' } },
    '@/services/host': { windowTarget: () => ({ transport: 'relay' }) },
    '@/services/design': { designCall: async (name: string, args: object) => {
      assert.equal(name, 'canvas_export_pptx')
      assert.deepEqual(args, { sessionId: 'session', reuseExisting: false, language: 'ar' })
      return { workspacePath: 'presentation.pptx', validation: { status: 'passed' } }
    } },
    './browser-export-pptx': {}, '@/entities/account/store': {}, '@/services/acp': {}, '@/services/acp/files': {},
  })
  const remote = loader.load(loader.source('features/design-canvas/export-pptx.ts'))
  assert.equal((await remote.exportSlideDeck(deliveryInput)).validation.status, 'passed')
})

for (const status of ['passed', 'warning', 'failed', 'unavailable'] as const) test(`editable delivery preserves complete ${status} validation instead of falling back to an unchecked export`, async () => {
  const validation: SlideDeckValidation = { version: 1, status, checkedSlides: status === 'unavailable' ? 0 : 1, totalSlides: 1, outputDigest: 'b'.repeat(64), reportPath: '.monkeyai/design/1/report.html', issues: [] }
  const f = deliveryFixture({ validation })
  const result = await f.exportSlideDeck(deliveryInput)
  assert.deepEqual(result.validation, validation)
  assert.equal(result.validationAccepted, status === 'passed')
  assert.equal(result.workspacePath, 'presentation.pptx')
  assert.deepEqual(f.calls, { prepared: 1, native: 1, browser: 0 })
})

test('preview requests existing delivery without claiming that cached files are being exported or checked', async () => {
  const f = deliveryFixture()
  const phases: string[] = []
  await f.exportSlideDeck({ ...deliveryInput, reuseExisting: true, onProgress: (progress: { phase: string }) => phases.push(progress.phase) })
  assert.deepEqual(phases, ['preparing'])
  assert.equal(f.nativeRequests[0]!.reuseExisting, true)
  assert.equal(f.nativeRequests[0]!.saveDialog, false)
  phases.length = 0
  await f.exportSlideDeck({ ...deliveryInput, onProgress: (progress: { phase: string }) => phases.push(progress.phase) })
  assert.deepEqual(phases, ['validating'], '主动校对仍走整稿复检')
  assert.equal(f.nativeRequests[1]!.reuseExisting, undefined)
})

for (const saved of [true, false]) test(`download copies an existing PPTX through the save endpoint: saved=${saved}`, async () => {
  const requests: unknown[][] = []
  const loader = createSourceLoader({
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'electron', saveSlideDeck: async (...args: unknown[]) => { requests.push(args); return { saved } }, exportSlideDeck: () => assert.fail('下载不能导出或复检') } },
    '@/services/design': { designCall: () => assert.fail('下载不能准备生成清单') },
    '@/entities/account/store': { useAuth: { getState: () => ({ account: { id: 'account' } }) } },
    './browser-export-pptx': { exportSlideDeckInBrowser: () => assert.fail('下载不能退化成图片重新生成') },
  })
  const { downloadSlideDeck } = loader.load(loader.source('features/design-canvas/export-pptx.ts'))
  assert.deepEqual(await downloadSlideDeck({ sessionId: 'session', title: '测试/文件' }), { saved })
  assert.deepEqual(requests, [[{ accountId: 'account', sessionId: 'session' }, '测试 文件.pptx']])
})

test('missing delivery is reported without generating a new file', async () => {
  const loader = createSourceLoader({
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'electron', saveSlideDeck: async () => { throw new Error('file_unavailable') }, exportSlideDeck: () => assert.fail('缺失文件不能自动导出') } },
    '@/services/design': { designCall: () => assert.fail('不能触发生成') },
    '@/entities/account/store': { useAuth: { getState: () => ({ account: { id: 'account' } }) } },
  })
  const { downloadSlideDeck, pptxDownloadError } = loader.load(loader.source('features/design-canvas/export-pptx.ts'))
  await assert.rejects(downloadSlideDeck({ sessionId: 'session' }), /file_unavailable/)
  assert.match(pptxDownloadError(new Error("Error invoking remote method 'workspace:save-pptx': Error: file_unavailable"), locale), /尚未生成.*先打开预览/)
})

test('a legacy host response cannot masquerade as a checked editable PPTX', async () => {
  const f = deliveryFixture({ validation: null })
  await assert.rejects(f.exportSlideDeck(deliveryInput), /pptx_layout_validation_unavailable/)
  assert.deepEqual(f.calls, { prepared: 1, native: 1, browser: 0 })
})

test('an environment without native layout validation never silently exports unchecked editable slides', async () => {
  const f = deliveryFixture({ kind: 'browser' })
  await assert.rejects(f.exportSlideDeck(deliveryInput), /pptx_layout_validation_unavailable/)
  assert.deepEqual(f.calls, { prepared: 0, native: 0, browser: 0 })
})

test('PPTX export translates slide validation codes, including wrapped host errors, into actionable messages', () => {
  const { pptxExportError } = deliveryFixture()
  for (const message of [
    'slide_3_text_outside_canvas',
    '导出 PPT 失败：slide_3_text_outside_canvas',
    "Error invoking remote method 'workspace:export-pptx': Error: slide_3_text_outside_canvas",
  ]) {
    assert.equal(pptxExportError(new Error(message), locale), '第 3 页有文字超出页面边界，暂时无法生成可编辑 PPT。请在任务结束后点击“校对排版”，或调整该页后重试。')
  }
  assert.match(pptxExportError(new Error('slide_12_unsafe_text_fit'), locale), /第 12 页.*校对排版/)
  assert.match(pptxExportError(new Error('slide_2_lost_editable_text'), locale), /第 2 页.*检查该页内容/)
  assert.match(pptxExportError(new Error('pptx_slide_not_committed'), locale), /还有页面尚未完成.*画布中查看/)
})

test('only an explicit image-mode request uses the separate noneditable browser path', async () => {
  const f = deliveryFixture({ kind: 'browser' })
  await f.exportSlideDeck({ ...deliveryInput, mode: 'image' })
  assert.deepEqual(f.calls, { prepared: 0, native: 0, browser: 1 })
})

test('本地化导出失败按实际页码恢复，未知设备诊断保留原文', async () => {
  const { pptxExportError, pptxDownloadError } = deliveryFixture()
  const windowLocale = await initTestI18n('de-DE', 'ar')
  for (const language of ['de-DE', 'ar']) {
    await windowLocale.changeLanguage(language)
    for (const [code, key] of [
      ['slide_12_has_unavailable_image', 'unavailable_slide_image'],
      ['slide_12_unavailable_slide_image', 'unavailable_slide_image'],
      ['slide_12_has_no_editable_text', 'has_no_editable_text'],
      ['pptx_slide_render_failed: 12', 'renderPage'],
      ['pptx_slide_preview_unavailable: 12', 'previewPage'],
    ]) {
      assert.equal(pptxExportError(new Error(code), windowLocale), windowLocale.t('pptx.errors.' + key, { page: 12 }))
    }
    const diagnostic = 'custom_backend: 京都 — ملاحظة'
    assert.equal(pptxExportError(new Error(diagnostic), windowLocale), diagnostic)
    assert.equal(pptxDownloadError(new Error('file_unavailable'), windowLocale), windowLocale.t('pptx.errors.file_unavailable'))
    assert.notEqual(pptxExportError(new Error('file_unavailable'), windowLocale), windowLocale.t('pptx.errors.file_unavailable'))
  }
})

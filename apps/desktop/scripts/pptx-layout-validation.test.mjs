/**
 * [INPUT]: 排版判断源码、Office/PDF 替身与临时真实报告文件。
 * [OUTPUT]: 验证十语 HTML 与原始 JSON 诊断、逐页文字/视觉检测、全稿问题汇总、失败不通过、本机渲染边界与导出回执自动推进后的三轮修复上限。
 * [POS]: PPTX 导出校验回归；真实渲染另由 pptx-export-smoke.mjs 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { renderCapability } from '../src/main/capabilities/render.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const sharp = require('sharp')
const root = new URL('../src/main/', import.meta.url)
function load(name, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(new URL(name, root), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}
const checker = load('pptx-layout-check.ts')
const reports = load('pptx-layout-report.ts', { './pptx-report-copy': load('pptx-report-copy.ts') })
const imageOperations = load('../image-worker/operations.ts', { '../main/preview-image': load('preview-image.ts'), './protocol': load('../image-worker/protocol.ts') }).createImageOperations(async () => sharp)
const text = (value = 'Editable title', x = 100, y = 100) => ({ text: value, x, y, width: 400, height: 60, lines: 1 })
const layout = (texts = [text()], masks = []) => ({ width: 1920, height: 1080, texts, masks })

test('identical layouts pass despite whitespace normalization and minor baseline differences', () => {
  assert.deepEqual(checker.compareSlideLayout(1, layout(), layout([text('Editable  title', 102, 103)]), 0.01), [])
})
test('missing text, page aspect changes and out-of-page text are blocking errors', () => {
  const missing = checker.compareSlideLayout(2, layout(), layout([]), 0)
  assert.ok(missing.some(issue => issue.code === 'editable_text_missing' && issue.severity === 'error' && issue.slide === 2))
  const outside = checker.compareSlideLayout(3, layout(), layout([text('Editable title', -100, 100)]), 0)
  assert.ok(outside.some(issue => issue.code === 'text_outside_page' && issue.severity === 'error'))
  assert.ok(checker.compareSlideLayout(1, layout(), { ...layout(), height: 1400 }, 0).some(issue => issue.code === 'page_aspect_ratio'))
})
test('position shifts, changed line breaks and raster differences require review rather than claiming corruption', () => {
  const moved = checker.compareSlideLayout(1, layout(), layout([text('Editable title', 1000, 100)]), 0.1)
  assert.deepEqual(moved.map(issue => issue.code), ['text_layout_changed', 'visual_difference'])
  assert.ok(moved.every(issue => issue.severity === 'warning'))
  const wrapped = checker.compareSlideLayout(1, layout(), layout([text('Editable', 100, 100), text('title', 100, 150)]), 0)
  assert.ok(wrapped.some(issue => issue.code === 'text_reflowed'))
})
test('native charts do not falsely report their different labels or raster rendering as missing content', () => {
  const mask = { x: 0, y: 0, width: 800, height: 500 }
  assert.deepEqual(checker.compareSlideLayout(1, layout([text('Preview chart')], [mask]), layout([]), 0), [])
  const a = new Uint8Array(12).fill(255), b = new Uint8Array(12)
  assert.equal(checker.visualDifference(a, b, 2, 2, []), 1)
  assert.equal(checker.visualDifference(a, b, 2, 2, [{ x: 0, y: 0, width: 1, height: 1 }]), 0)
  assert.throws(() => checker.visualDifference(a, b, 3, 3, []), /matching RGB bitmap sizes/)
})

async function fixture(t, options = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'pptx-validation-test-')))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const metadata = join(cwd, '.monkeyai/design/deck')
  await mkdir(metadata, { recursive: true })
  const slides = []
  for (let i = 1; i <= 3; i++) {
    const artifact = join(cwd, `slide-${i}`)
    await mkdir(artifact)
    await writeFile(join(artifact, 'index.html'), `<html><head></head><body><main>Page ${i}</main><script>throw 1</script></body></html>`)
    slides.push({ slide_index: i, artifact_path: artifact })
  }
  const manifestFile = join(metadata, 'slide-manifest.json'), outputFile = join(cwd, 'presentation.pptx')
  await writeFile(manifestFile, JSON.stringify({ workspace: cwd, slides }))
  await writeFile(outputFile, 'actual editable pptx bytes')
  const image = await sharp({ create: { width: 960, height: 540, channels: 3, background: '#ffffff' } }).png().toBuffer()
  const rendered = [], uploads = [], sources = [], blocked = [], windows = []
  class BrowserWindow {
    constructor(config) { windows.push(config) }
    webContents = {
      setWindowOpenHandler() {}, on() {},
      async executeJavaScript(code) {
        if (code.includes('EventSource')) return options.pageCount ?? 3
        const index = Number(code.match(/\)\((\d+)\)$/)?.[1])
        rendered.push(index)
        const texts = options.missing?.includes(index) ? [] : [text(`Page ${index}`)]
        return { ...layout(texts), image: image.toString('base64') }
      },
    }
    async loadURL() {}
    isDestroyed() { return false }
    destroy() {}
  }
  const dependencies = {
    './image-worker': { desktopImages: () => ({ ensure: async () => { if (options.imageError) throw options.imageError }, request: imageOperations }) },
    './prefs': { readPrefs: () => ({ locale: options.deviceLanguage ?? 'zh-CN' }) },
    './locale': load('locale.ts'),
    './pptx-layout-report': reports,
    electron: { app: { getLocale: () => 'en-US' }, BrowserWindow, session: { fromPartition: () => ({ setPermissionRequestHandler() {}, webRequest: { onBeforeRequest(callback) { blocked.push(callback) } } }) } },
    './office-preview-server': { ensureOfficePreview: async () => {
      if (options.unavailable) throw new Error('unavailable')
      return { baseUrl: options.endpoint ?? 'http://127.0.0.1:32145', token: 'private-token' }
    } },
    './pptx-layout-check': checker,
    'node:http': { request: (url, config, callback) => {
      const req = new EventEmitter()
      req.setTimeout = () => req
      req.end = bytes => {
        uploads.push({ url, method: config.method, bytes })
        queueMicrotask(() => {
          const response = new EventEmitter()
          response.statusCode = config.method === 'POST' ? 202 : 200
          response.resume = () => queueMicrotask(() => response.emit('end'))
          callback(response)
        })
      }
      return req
    } },
  }
  const { validatePptxLayout } = load('pptx-layout-validation.ts', dependencies)
  const run = language => validatePptxLayout({
    language,
    cwd, manifestFile, outputFile, neutralize: html => html.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ''),
    openSourcePage: async safeFile => {
      const index = Number(safeFile.match(/source-(\d+)\.html$/)?.[1])
      sources.push(index)
      assert.doesNotMatch(await readFile(safeFile, 'utf8'), /throw 1/)
      return { async goto() {}, async evaluate() { return { ...layout([text(`Page ${index}`)]), bounds: { x: 0, y: 0, width: 1920, height: 1080 } } }, async capture() {
        if (options.sourceFailure === index) throw new Error('capture failed')
        return image
      }, async close() {} }
    },
  })
  return { cwd, manifestFile, outputFile, run, rendered, sources, uploads, blocked, windows }
}

test('one pass scans the entire deck and reports ALL problem pages rather than stopping at the first', async t => {
  const f = await fixture(t, { missing: [1, 3] })
  const report = await f.run()
  assert.equal(report.status, 'failed')
  assert.equal(report.checkedSlides, 3)
  assert.deepEqual(f.rendered, [1, 2, 3])
  assert.deepEqual(f.sources, [1, 2, 3])
  assert.deepEqual([...new Set(report.issues.map(issue => issue.slide))], [1, 3])
  assert.equal(f.uploads.filter(call => call.method === 'POST').length, 1, '整稿 PPTX 只上传和转换一次')
  assert.equal(f.uploads[0].bytes.toString(), 'actual editable pptx bytes', '必须转换真实 PPTX 字节，不能拿 HTML 冒充')
  assert.equal(f.uploads.at(-1).method, 'DELETE', '结束后回收本轮预览会话')
  assert.ok(f.windows.every(config => !config.show && config.webPreferences.sandbox && !config.webPreferences.nodeIntegration))
  const html = await readFile(join(f.cwd, report.reportPath), 'utf8')
  assert.match(html, /第 1 页/)
  assert.match(html, /第 3 页/)
  assert.match(html, /实际可编辑 PPTX 渲染/)
  assert.match(html, /全部问题页/)
  assert.match(html, /最多 3 轮（首次检查不计入）/)
  assert.doesNotMatch(html, /private-token|throw 1/)
  assert.ok((await readdir(dirname(join(f.cwd, report.reportPath)))).every(name => !/^source-\d+\.html$/.test(name)), '安全临时副本不能留作缓存依赖')
  let denied
  f.blocked[0]({ url: 'https://outside.example/font' }, result => { denied = result.cancel })
  assert.equal(denied, true, '校验不能把产物传到外部网站')
})
test('unchanged pages pass, with an output fingerprint and a real comparison report', async t => {
  const f = await fixture(t)
  const report = await f.run()
  assert.equal(report.status, 'passed')
  assert.equal(report.checkedSlides, 3)
  assert.deepEqual(report.issues, [])
  assert.match(report.outputDigest, /^[a-f0-9]{64}$/)
  assert.ok((await readFile(join(f.cwd, report.reportPath), 'utf8')).includes('3/3'))
})
test('十语静态报告保留同一 PPTX 摘要、原始诊断和两张对照图的归属', async t => {
  const f = await fixture(t, { pageCount: 2, missing: [2], deviceLanguage: 'ja-JP' })
  const titles = new Set()
  const canonical = await f.run()
  const baseline = await readFile(join(f.cwd, canonical.reportPath), 'utf8')
  assert.match(baseline, /<html lang="ja-JP" dir="ltr">/)
  for (const { value: lang } of require('@monkeyai/protocol/desktop-locale').DESKTOP_LOCALES) {
    const current = await f.run(lang)
    const file = join(f.cwd, current.reportPath)
    const html = await readFile(file, 'utf8')
    const data = JSON.parse(await readFile(join(dirname(file), 'report.json'), 'utf8'))
    assert.deepEqual(data, { ...canonical, reportPath: current.reportPath })
    assert.match(data.issues[0].message, /原稿 3 页，实际 PPTX 渲染 2 页/)
    assert.ok(html.includes('<html lang="' + lang + '" dir="' + (lang === 'ar' ? 'rtl' : 'ltr') + '">'))
    assert.ok(html.includes('<bdi dir="ltr">SHA-256: ' + data.outputDigest + '</bdi>'))
    assert.equal((html.match(/<figure>/g) ?? []).length, 4)
    for (const name of ['1-source.png', '1-pptx.png', '2-source.png', '2-pptx.png']) {
      assert.ok(html.includes('src="' + name + '"'))
      assert.ok((await readFile(join(dirname(file), name))).length > 0)
    }
    assert.doesNotMatch(html, /<script|undefined|\{(?:expected|actual|done|total|n|percent)\}/)
    if (lang !== 'zh-CN') assert.ok(!html.includes(data.issues[0].message))
    titles.add(html.match(/<title>([^<]+)<\/title>/)[1])
  }
  assert.equal(titles.size, 10)
  assert.equal(await readFile(join(f.cwd, canonical.reportPath), 'utf8'), baseline)
})

test('执行设备的渲染服务只转发有效的报告语言，旧请求由宿主匹配设备偏好', async t => {
  const requests = []
  const service = renderCapability({
    version: 'test', accountId: () => 'account', render: () => assert.fail(),
    exportPptx: async (sessionId, request) => { requests.push({ sessionId, ...request }); return { workspacePath: 'presentation.pptx' } },
  })
  await service.start()
  t.after(() => service.close())
  const server = service.manifest().provides.mcp[0]
  const client = new Client({ name: 'pptx-report-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }))
  t.after(() => client.close())
  for (const language of ['ar', 'xx', undefined]) {
    const result = await client.callTool({ name: 'export_pptx', arguments: {
      session_id: 'session', outputPath: 'presentation.pptx', manifestPath: 'slides.json', ...(language ? { language } : {}),
    } })
    assert.notEqual(result.isError, true)
  }
  assert.deepEqual(requests.map(request => request.language), ['ar', undefined, undefined])
  assert.ok(requests.every(request => request.sessionId === 'session' && request.saveDialog === false))
})

test('报告按当地习惯显示缺字数和差异面积，修复请求保留原始数值', () => {
  const findings = [{ slide: 1, severity: 'warning', code: 'visual_difference', value: 0.125 }, { slide: 1, severity: 'error', code: 'text_missing', value: 12345 }]
  const issues = findings.map(reports.validationIssue)
  assert.match(issues[0].message, /12\.5%/)
  assert.match(issues[1].message, /12345 个文字字符/)
  const report = { status: 'failed', checkedSlides: 1, totalSlides: 1, outputDigest: 'a'.repeat(64), issues }
  for (const locale of ['ar', 'de-DE', 'fr-FR', 'ru-RU']) {
    const html = reports.layoutReportHtml(locale, report, findings, [1])
    assert.ok(html.includes(new Intl.NumberFormat(locale).format(12345)))
    assert.ok(html.includes(new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 1 }).format(0.125)))
  }
})

test('a failed page does not prevent checking later pages or produce a false pass', async t => {
  const f = await fixture(t, { sourceFailure: 1, missing: [3] })
  const report = await f.run()
  assert.equal(report.status, 'unavailable')
  assert.equal(report.checkedSlides, 2)
  assert.ok(report.issues.some(issue => issue.slide === 1 && issue.code === 'page_validation_unavailable'))
  assert.ok(report.issues.some(issue => issue.slide === 3 && issue.code === 'editable_text_missing'))
  assert.deepEqual(f.rendered, [1, 2, 3])
})
test('missing rendered pages are reported while all available pages are still checked', async t => {
  const f = await fixture(t, { pageCount: 2 })
  const report = await f.run()
  assert.equal(report.status, 'failed')
  assert.equal(report.checkedSlides, 2)
  assert.ok(report.issues.some(issue => issue.slide === 3 && issue.code === 'page_missing'))
  assert.deepEqual(f.rendered, [1, 2])
})
for (const options of [{ unavailable: true }, { endpoint: 'https://external.example' }]) test(`unavailable or external render service cannot be labeled checked: ${JSON.stringify(options)}`, async t => {
  const f = await fixture(t, options)
  const report = await f.run()
  assert.equal(report.status, 'unavailable')
  assert.equal(report.checkedSlides, 0)
  assert.equal(f.uploads.length, 0)
})

const deliveryWorkflow = JSON.parse(readFileSync(new URL('../../../packages/design-expert/skills/ppt-designer/workflow.json', import.meta.url), 'utf8')).routes.find(route => route.id === 'create-deck')
const steps = new Map(deliveryWorkflow.steps.map(step => [step.id, step]))
function deliveryPath(passingRound) {
  let current = 'export'
  const path = []
  while (!['deliver', 'deliver-with-issues', 'deliver-blocker'].includes(current)) {
    assert.ok(path.length < 20, '导出修复流程必须有限，不能无限回环')
    path.push(current)
    const round = Number(current.match(/-(\d)$/)?.[1] ?? 0)
    const transitions = steps.get(current).transitions
    if (current === 'export' || current.startsWith('reexport-')) {
      current = transitions.tools.find(transition => transition.tool === 'mcp__monkeyai-canvas__canvas_export_pptx' && transition.field === 'exported' && transition.equals === 'true')?.target
    } else {
      const outcome = current.startsWith('batch-repair-') ? 'all_fixed' : current.startsWith('prepare-') ? 'ready' : round === passingRound ? 'passed' : 'revise'
      current = transitions.manual[outcome]
    }
    assert.ok(current, '流程必须有明确的下一步')
  }
  return { path, current }
}
test('workflow stops after exactly three complete repair batches and never starts a fourth', () => {
  const { path, current } = deliveryPath(-1)
  assert.equal(current, 'deliver-with-issues')
  assert.deepEqual(path.filter(step => step.startsWith('batch-repair-')), ['batch-repair-1', 'batch-repair-2', 'batch-repair-3'])
  assert.deepEqual(path.filter(step => step === 'export' || step.startsWith('reexport-')), ['export', 'reexport-1', 'reexport-2', 'reexport-3'])
  for (let round = 1; round <= 3; round++) {
    assert.deepEqual(steps.get(`batch-repair-${round}`).transitions.manual, { all_fixed: `prepare-reexport-${round}`, blocked: 'deliver-with-issues', cancelled: 'cancelled' })
    assert.equal(steps.get(`prepare-reexport-${round}`).transitions.manual.ready, `reexport-${round}`)
    assert.equal(steps.get(`verify-repair-${round}`).write_policy, 'observe')
  }
})
for (let round = 0; round <= 3; round++) test(`workflow stops immediately when complete validation passes at repair round ${round}`, () => {
  const { path, current } = deliveryPath(round)
  assert.equal(current, 'deliver')
  assert.equal(path.filter(step => step.startsWith('batch-repair-')).length, round)
  assert.equal(path.filter(step => step === 'export' || step.startsWith('reexport-')).length, round + 1)
})

test('quality-check failures finish with a previewable generated deck, not a generation blocker', () => {
  for (const id of ['verify-export', 'verify-repair-1', 'verify-repair-2', 'verify-repair-3']) assert.equal(steps.get(id).transitions.manual.blocked, 'deliver-with-issues')
  assert.equal(steps.get('verify-repair-3').transitions.manual.revise, 'deliver-with-issues')
  assert.deepEqual(steps.get('deliver-with-issues').transitions.manual, { completed: 'completed' })
  for (const id of ['export', 'reexport-1', 'reexport-2', 'reexport-3']) assert.equal(steps.get(id).transitions.manual.blocked, 'deliver-blocker', '真实文件生成失败仍须如实报告')
})

test('unavailable image processing is checked before Office rendering and workspace changes', async t => {
  const { imageUnavailable } = require('@monkeyai/protocol')
  const f = await fixture(t, { imageError: imageUnavailable('desktop_image', 'unsupported_cpu') })
  await assert.rejects(f.run(), error => error.failure?.reason === 'unsupported_cpu')
  assert.deepEqual(f.uploads, [])
  assert.deepEqual(f.sources, [])
  assert.deepEqual(f.rendered, [])
  assert.equal(f.windows.length, 0)
})

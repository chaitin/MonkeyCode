/**
 * [INPUT]: 依赖 PPTX 导出宿主源码和用 vm 执行脚本的 Electron 替身。
 * [OUTPUT]: 验证小屏宿主显式设置原稿视口、页面求值、报告独立失效与完整产物依赖；疑似差异由客户端接受同一摘要，交付门禁及保存时产物替换防护。
 * [POS]: 桌面可编辑 PPTX 导出的脚本执行边界回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile, utimes, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { ErrorCode, imageCapabilityFailure, imageUnavailable } from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const path = new URL('../src/main/pptx-export.ts', import.meta.url)
const cacheModule = { exports: {} }
const cacheCode = ts.transpileModule(readFileSync(new URL('../src/main/pptx-delivery-cache.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
new Function('require', 'exports', 'module', cacheCode)(id => id === '@monkeyai/protocol' ? { ErrorCode: { invalidPath: 'invalid_path' } } : require(id), cacheModule.exports, cacheModule)
const { PptxDeliveryCache } = cacheModule.exports

function fixture(options = {}) {
  const scripts = [], viewports = []
  class BrowserWindow {
    constructor(config) { this.config = config }
    setContentSize(width, height) { viewports.push({ width, height, allowOversize: this.config.enableLargerThanScreen }) }
    webContents = {
      setWindowOpenHandler() {},
      on() {},
      async executeJavaScript(source) {
        scripts.push(source)
        return runInNewContext(source)
      },
    }
    isDestroyed() { return false }
    destroy() {}
  }
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  const dependencies = {
    electron: { BrowserWindow, app: { getPath: () => tmpdir(), getAppPath: () => fileURLToPath(new URL('../', import.meta.url)), getVersion: () => 'test' }, dialog: options.dialog, shell: { showItemInFolder() {} }, session: { fromPartition: () => ({ webRequest: { onBeforeRequest() {} } }) } },
    '@monkeyai/protocol': { ErrorCode, imageCapabilityFailure },
    './ipc': { trustedWindow: () => ({}) },
    './pptx-delivery-cache': cacheModule.exports,
    './pptx-layout-validation': { validatePptxLayout: options.validatePptxLayout },
  }
  new Function('require', 'exports', 'module', `${code}\nmodule.exports.createPage = createPage; module.exports.saveExported = saveExported; module.exports.checkExportedPptx = checkExportedPptx`)(
    id => id in dependencies ? dependencies[id] : options.core && id.startsWith('file:') ? options.core : require(id), module.exports, module,
  )
  return { page: module.exports.createPage([], true), viewports, scripts, exportSlideDeck: module.exports.exportSlideDeck, saveExported: module.exports.saveExported, checkExportedPptx: module.exports.checkExportedPptx }
}

test('窗口管理器缩小初始尺寸时，仍为校验设置完整的幻灯片视口', () => {
  const { viewports } = fixture()
  assert.deepEqual(viewports, [{ width: 1920, height: 1080, allowOversize: true }])
})

test('PPTX page evaluates callbacks as a script, not a function body', async () => {
  const { page, scripts } = fixture()
  assert.equal(await page.evaluate(() => 42), 42)
  assert.doesNotThrow(() => new Function(scripts[0]))
})

test('PPTX page awaits asynchronous callbacks and serializes arguments', async () => {
  const { page } = fixture()
  const text = '"quoted"\n</script>\\path'
  assert.equal(await page.evaluate(async (input, count) => {
    await Promise.resolve()
    return `${input.text}:${count}`
  }, { text }, 3), `${text}:3`)
  assert.equal(await page.evaluate(async () => { await Promise.resolve() }), undefined)
})

test('PPTX page preserves the error from an asynchronous export callback', async () => {
  const { page } = fixture()
  await assert.rejects(page.evaluate(async () => {
    await Promise.resolve()
    throw new Error('unavailable_slide_image')
  }), /unavailable_slide_image/)
})

async function deliveryFixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pptx-delivery-test-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const workspace = join(dir, 'workspace'), skill = join(dir, 'skill')
  const artifact = join(workspace, '.monkeyai/design/deck/artifacts/page')
  await mkdir(artifact, { recursive: true })
  await mkdir(skill)
  const manifest = join(workspace, '.monkeyai/design/deck/slide-manifest.json')
  const output = join(workspace, 'presentation.pptx')
  const html = join(artifact, 'index.html'), css = join(artifact, 'style.css'), image = join(workspace, 'photo.png'), font = join(artifact, 'font.woff2')
  const exporter = join(skill, 'export.mjs')
  const manifestText = JSON.stringify({ workspace, slides: [{ slide_index: 1, artifact_path: artifact }] })
  await Promise.all([
    writeFile(manifest, manifestText), writeFile(html, '<h1>Content</h1>'), writeFile(css, 'h1{color:red}'),
    writeFile(image, 'image content'), writeFile(font, 'font content'), writeFile(exporter, 'exporter v1'), writeFile(output, 'editable pptx'),
  ])
  const create = async (runtime = 'electron-v1') => {
    const cache = new PptxDeliveryCache([workspace, skill], manifest, output, runtime)
    await cache.prepare([exporter])
    return cache
  }
  const generate = async () => {
    const cache = await create()
    for (const file of [css, image, font]) await cache.capture(file)
    await cache.commit(1)
  }
  return { dir, workspace, artifact, manifest, manifestText, output, html, css, image, font, exporter, create, generate }
}

test('unchanged delivery survives a new cache instance, manifest rewrite and unrelated preview updates', async t => {
  const f = await deliveryFixture(t)
  assert.equal(await (await f.create()).current(), null)
  await f.generate()
  await writeFile(f.manifest, f.manifestText)
  await utimes(f.html, new Date(), new Date())
  await writeFile(join(f.artifact, 'preview.png'), 'new thumbnail')
  await writeFile(join(f.workspace, 'canvas.json'), '{"updatedAt":123456,"x":50}')
  assert.equal(await (await f.create()).current(), 1)
})

for (const field of ['html', 'css', 'image', 'font', 'exporter', 'output']) {
  test(`changing ${field} invalidates the delivery even if its modification time is unchanged`, async t => {
    const f = await deliveryFixture(t)
    await f.generate()
    const file = f[field]
    const { stat } = await import('node:fs/promises')
    const before = await stat(file)
    await writeFile(file, 'changed bytes')
    await utimes(file, before.atime, before.mtime)
    assert.equal(await (await f.create()).current(), null)
  })
}

test('changing page order, runtime or removing the output never reuses a stale delivery', async t => {
  const f = await deliveryFixture(t)
  await f.generate()
  assert.equal(await (await f.create('electron-v2')).current(), null)
  const manifest = JSON.parse(f.manifestText)
  manifest.slides.push({ ...manifest.slides[0], slide_index: 2 })
  await writeFile(f.manifest, JSON.stringify(manifest))
  assert.equal(await (await f.create()).current(), null)
  await writeFile(f.manifest, f.manifestText)
  await rm(f.output)
  assert.equal(await (await f.create()).current(), null)
})

test('export failures and inputs changed during export cannot be recorded as a current delivery', async t => {
  const f = await deliveryFixture(t)
  const cache = await f.create()
  assert.equal(await (await f.create()).current(), null, '未完成的导出没有成功记录')
  await writeFile(f.html, '<h1>Changed during export</h1>')
  assert.equal(await cache.commit(1), false)
  assert.equal(await (await f.create()).current(), null)
  await assert.rejects(readFile(join(f.artifact, '../../pptx-delivery.json')), /ENOENT/)
})

test('a replaced input symlink cannot read outside the export roots', async t => {
  const f = await deliveryFixture(t)
  await f.generate()
  const external = join(f.dir, 'outside.txt')
  await writeFile(external, 'image content')
  await rm(f.image)
  try { await symlink(external, f.image) } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') { t.skip('当前用户没有创建符号链接的权限'); return }
    throw error
  }
  assert.equal(await (await f.create()).current(), null)
  await assert.rejects((await f.create()).capture(f.image), /invalid_path/)
})

test('a malformed persisted cache is a miss, not a broken preview', async t => {
  const f = await deliveryFixture(t)
  await f.generate()
  await writeFile(join(f.workspace, '.monkeyai/design/deck/pptx-delivery.json'), '{incomplete')
  assert.equal(await (await f.create()).current(), null)
  await f.generate()
  assert.equal(await (await f.create()).current(), 1)
})

async function validationFor(output, status = 'passed') {
  return { version: 1, status, checkedSlides: 1, totalSlides: 1, outputDigest: createHash('sha256').update(await readFile(output)).digest('hex'), reportPath: '.monkeyai/design/deck/report.html', issues: status === 'passed' ? [] : [{ slide: 1, severity: status === 'warning' ? 'warning' : 'error', code: 'test_issue', message: '检查问题' }] }
}

test('report changes invalidate only validation, not the generated PPTX', async t => {
  const f = await deliveryFixture(t)
  const validation = await validationFor(f.output)
  const report = join(f.workspace, validation.reportPath)
  await writeFile(report, 'real comparison report')
  const cache = await f.create()
  await cache.capture(report)
  assert.equal(await cache.commit(1, validation), true)
  const restored = await f.create()
  assert.equal(await restored.current(), 1)
  assert.deepEqual(await restored.validation(), validation)
  await writeFile(report, 'changed report')
  const changed = await f.create()
  assert.equal(await changed.current(), 1)
  assert.equal(await changed.validation(), null)
  await rm(report)
  const missing = await f.create()
  assert.equal(await missing.current(), 1)
  assert.equal(await missing.validation(), null)
})

async function nativeDeliveryCache(f) {
  const skillRoot = fileURLToPath(new URL('../../../packages/design-expert/skills/ppt-designer', import.meta.url))
  const cache = new PptxDeliveryCache([f.workspace, skillRoot], f.manifest, f.output, `test:${process.versions.electron}:layout-check-v1`)
  await cache.prepare([join(skillRoot, 'scripts/editable_export_core.mjs'), join(skillRoot, 'scripts/native_chart.mjs'), join(skillRoot, 'assets/dom-to-pptx.bundle.js.gz')])
  return cache
}

for (const field of ['css', 'image', 'font']) test(`failed cached recheck retains ${field} dependency after report loss and cannot preview stale bytes`, async t => {
  const f = await deliveryFixture(t), initial = await nativeDeliveryCache(f)
  const validation = await validationFor(f.output), report = join(f.workspace, validation.reportPath)
  await writeFile(report, 'passed report')
  for (const file of [f.css, f.image, f.font, report]) await initial.capture(file)
  assert.equal(await initial.commit(1, validation), true)
  await rm(report)
  let checks = 0, exports = 0
  const { exportSlideDeck } = fixture({
    core: { neutralizeSlideHtml: html => html, exportEditablePptx: async () => { exports++; throw new Error('reexport_required') } },
    validatePptxLayout: async () => { checks++; throw new Error('Office unavailable before source resources are read') },
  })
  const request = { manifestPath: '.monkeyai/design/deck/slide-manifest.json', outputPath: 'presentation.pptx', fileName: 'deck.pptx', saveDialog: false }
  const before = await readFile(f.output)
  const rechecked = await exportSlideDeck({}, f.workspace, request)
  assert.equal(rechecked.reused, true)
  assert.equal(rechecked.validation.status, 'unavailable')
  assert.equal(rechecked.validationAccepted, false)
  assert.equal(checks, 1)
  assert.equal(exports, 0)
  const record = JSON.parse(await readFile(join(f.workspace, '.monkeyai/design/deck/pptx-delivery.json'), 'utf8'))
  for (const path of [f.css, f.image, f.font]) assert.ok(record.inputs.some(input => input.path === path), '复检提前失败也不能丢失已有产物的资源依赖')
  assert.ok(!record.inputs.some(input => input.path === report), '失效的旧报告不能污染后续提交')
  assert.equal((await exportSlideDeck({}, f.workspace, { ...request, reuseExisting: true })).reused, true)
  assert.equal(checks, 1, '未改资源时预览仍不重复校验')
  assert.deepEqual(await readFile(f.output), before)
  await writeFile(f[field], 'changed after failed recheck')
  assert.equal(await (await nativeDeliveryCache(f)).current(), null)
  await assert.rejects(exportSlideDeck({}, f.workspace, { ...request, reuseExisting: true }), /reexport_required/)
  assert.equal(exports, 1, '资源修改后预览必须走重新生成路径')
})

test('a source dependency changed during cached recheck cannot be committed as current', async t => {
  const f = await deliveryFixture(t)
  await f.generate()
  const recheck = await f.create()
  assert.equal(await recheck.current(), 1)
  await writeFile(f.css, 'changed during recheck')
  assert.equal(await recheck.commit(1, { ...await validationFor(f.output, 'unavailable'), reportPath: '' }), false)
  assert.equal(await (await f.create()).current(), null)
})

for (const field of ['css', 'output']) test(`a cache miss from ${field} does not inherit stale source digests into a fresh export`, async t => {
  const f = await deliveryFixture(t)
  await f.generate()
  await writeFile(f[field], 'invalidated before export')
  const regenerated = await f.create()
  assert.equal(await regenerated.current(), null)
  await writeFile(f.css, 'new CSS read by fresh exporter')
  for (const file of [f.css, f.image, f.font]) await regenerated.capture(file)
  await writeFile(f.output, 'new editable PPTX')
  assert.equal(await regenerated.commit(1), true)
  assert.equal(await (await f.create()).current(), 1)
})

for (const state of ['passed', 'warning', 'failed', 'unavailable', 'report-changed', 'report-missing']) test(`preview after repair reuses unchanged PPTX with ${state} without exporting or rechecking`, async t => {
  const f = await deliveryFixture(t)
  const cache = await nativeDeliveryCache(f)
  await cache.capture(f.css)
  const validation = await validationFor(f.output, state.startsWith('report-') ? 'passed' : state)
  const report = join(f.workspace, validation.reportPath)
  await writeFile(report, 'verified report')
  await cache.capture(report)
  assert.equal(await cache.commit(1, validation), true)
  if (state === 'report-changed') await writeFile(report, 'changed internal report')
  if (state === 'report-missing') await rm(report)
  const before = await readFile(f.output)
  const { exportSlideDeck } = fixture({ validatePptxLayout: () => assert.fail('预览不应重复排版校验'), dialog: { showMessageBox: () => assert.fail('预览不应弹窗'), showSaveDialog: () => assert.fail('预览不应另存') } })
  const result = await exportSlideDeck({}, f.workspace, { manifestPath: '.monkeyai/design/deck/slide-manifest.json', outputPath: 'presentation.pptx', fileName: 'deck.pptx', saveDialog: false, reuseExisting: true })
  assert.equal(result.reused, true)
  assert.equal(result.validation.status, state.startsWith('report-') ? 'unavailable' : state)
  assert.deepEqual(await readFile(f.output), before)
  await writeFile(f.css, 'h1{color:blue}')
  const updated = await nativeDeliveryCache(f)
  assert.equal(await updated.current(), null, '原稿资源确实修改时不能盲目复用旧文件')
})

for (const status of ['passed', 'warning']) test(`download after repair saves the checked ${status} version without regenerating`, async t => {
  const f = await deliveryFixture(t), destination = join(f.dir, 'download.pptx')
  await writeFile(f.output, 'proofread editable pptx')
  const validation = await validationFor(f.output, status), report = join(f.workspace, validation.reportPath)
  await writeFile(report, 'final proofread report')
  const cache = await nativeDeliveryCache(f)
  await cache.capture(report)
  assert.equal(await cache.commit(1, validation), true)
  let saves = 0
  const { exportSlideDeck } = fixture({
    core: { exportEditablePptx: () => assert.fail('下载不应重新生成') },
    validatePptxLayout: () => assert.fail('下载不应重复复检'),
    dialog: { showMessageBox: () => assert.fail('不使用原生差异弹窗'), showSaveDialog: async () => { saves++; return { canceled: false, filePath: destination } } },
  })
  const request = { manifestPath: '.monkeyai/design/deck/slide-manifest.json', outputPath: 'presentation.pptx', fileName: 'deck.pptx', reuseExisting: true }
  let result = await exportSlideDeck({}, f.workspace, request)
  assert.equal(result.reused, true)
  if (status === 'warning') {
    assert.equal(saves, 0)
    assert.equal(result.validationAccepted, false)
    result = await exportSlideDeck({}, f.workspace, { ...request, acceptedWarningDigest: result.validation.outputDigest })
  }
  assert.equal(saves, 1)
  assert.equal(result.saved, true)
  assert.equal(result.validationAccepted, true)
  assert.equal(await readFile(destination, 'utf8'), 'proofread editable pptx')
})

test('an output changed after checking cannot commit a successful validation', async t => {
  const f = await deliveryFixture(t)
  const cache = await f.create(), validation = await validationFor(f.output)
  await writeFile(f.output, 'different output')
  assert.equal(await cache.commit(1, validation), false)
  assert.equal(await (await f.create()).current(), null)
})

test('validation metadata with a mismatched fingerprint cannot be reused', async t => {
  const f = await deliveryFixture(t)
  const cache = await f.create(), validation = await validationFor(f.output)
  await cache.commit(1, validation)
  const file = join(f.workspace, '.monkeyai/design/deck/pptx-delivery.json')
  const record = JSON.parse(await readFile(file, 'utf8'))
  record.validation.outputDigest = 'wrong output digest'
  await writeFile(file, JSON.stringify(record))
  assert.equal(await (await f.create()).validation(), null)
})

for (const status of ['failed', 'unavailable']) test(`${status} validation blocks saving without showing an acceptance dialog`, async t => {
  const f = await deliveryFixture(t)
  let calls = 0
  const { saveExported } = fixture({ dialog: { async showMessageBox() { calls++; return { response: 1 } }, async showSaveDialog() { calls++; return { canceled: false, filePath: join(f.dir, 'download.pptx') } } } })
  const result = await saveExported({}, f.output, 'deck.pptx', 1, true, await validationFor(f.output, status))
  assert.equal(result.saved, false)
  assert.equal(result.validationAccepted, false)
  assert.equal(calls, 0)
})

test('suspected differences default to not saving, not silently accepting', async t => {
  const f = await deliveryFixture(t)
  let saves = 0
  const { saveExported } = fixture({ dialog: { async showMessageBox() { assert.fail('差异确认不使用原生弹窗') }, async showSaveDialog() { saves++; return { canceled: true } } } })
  const result = await saveExported({}, f.output, 'deck.pptx', 1, true, await validationFor(f.output, 'warning'))
  assert.equal(result.saved, false)
  assert.equal(result.validationAccepted, false)
  assert.equal(saves, 0)
})

for (const status of ['passed', 'warning', 'failed', 'unavailable']) test(`preview with ${status} validation never opens any native dialog`, async t => {
  const f = await deliveryFixture(t)
  const { saveExported } = fixture({ dialog: { async showMessageBox() { assert.fail('preview must not show a message box') }, async showSaveDialog() { assert.fail('preview must not show a save dialog') } } })
  const result = await saveExported({}, f.output, 'deck.pptx', 1, false, await validationFor(f.output, status))
  assert.equal(result.saved, false)
  assert.equal(result.validation.status, status)
})

test('only explicit acceptance can save the identical checked bytes despite suspected differences', async t => {
  const f = await deliveryFixture(t), destination = join(f.dir, 'download.pptx')
  const { saveExported } = fixture({ dialog: { async showMessageBox() { assert.fail('差异确认不使用原生弹窗') }, async showSaveDialog() { return { canceled: false, filePath: destination } } } })
  const validation = await validationFor(f.output, 'warning')
  const result = await saveExported({}, f.output, 'deck.pptx', 1, true, validation, validation.outputDigest)
  assert.equal(result.saved, true)
  assert.equal(result.validationAccepted, true)
  assert.deepEqual(await readFile(destination), await readFile(f.output))
})

test('replacing the output while the save dialog is open cannot deliver unchecked bytes', async t => {
  const f = await deliveryFixture(t), destination = join(f.dir, 'download.pptx')
  const validation = await validationFor(f.output)
  const { saveExported } = fixture({ dialog: { async showSaveDialog() { await writeFile(f.output, 'replaced during save'); return { canceled: false, filePath: destination } } } })
  await assert.rejects(saveExported({}, f.output, 'deck.pptx', 1, true, validation), /pptx_validation_stale/)
  await assert.rejects(readFile(destination), /ENOENT/)
})

for (const status of ['passed', 'warning']) test(`accepting an old digest cannot save a newer ${status} file`, async t => {
  const f = await deliveryFixture(t)
  const { saveExported } = fixture({ dialog: { async showSaveDialog() { assert.fail('旧版本接受不能打开保存框') } } })
  await assert.rejects(saveExported({}, f.output, 'deck.pptx', 1, true, await validationFor(f.output, status), '0'.repeat(64)), /pptx_validation_stale/)
})

for (const status of ['failed', 'unavailable']) test(`accepting a digest cannot bypass ${status} validation`, async t => {
  const f = await deliveryFixture(t)
  const validation = await validationFor(f.output, status)
  const { saveExported } = fixture({ dialog: { async showSaveDialog() { assert.fail('不能绕过校验门禁') } } })
  const result = await saveExported({}, f.output, 'deck.pptx', 1, true, validation, validation.outputDigest)
  assert.equal(result.saved, false)
  assert.equal(result.validationAccepted, false)
})

for (const status of ['warning', 'failed', 'unavailable']) test(`preview remains available with ${status} quality results and never prompts for acceptance`, async t => {
  const f = await deliveryFixture(t)
  const validation = await validationFor(f.output, status)
  const { saveExported } = fixture()
  const result = await saveExported({}, f.output, 'deck.pptx', 1, false, validation)
  assert.equal(result.saved, false)
  assert.equal(result.validationAccepted, false)
  assert.deepEqual(result.validation, validation)
})

test('a thrown layout check or report-writing failure cannot turn generated PPTX into a generation failure', async t => {
  const f = await deliveryFixture(t)
  const { checkExportedPptx, saveExported } = fixture({ validatePptxLayout: async () => { throw new Error('report disk full') } })
  const original = await readFile(f.output)
  const validation = await checkExportedPptx({ outputFile: f.output }, 1)
  assert.equal(validation.status, 'unavailable')
  assert.equal(validation.checkedSlides, 0)
  assert.equal(validation.reportPath, '')
  assert.match(validation.issues[0].message, /PPTX 已生成，可继续预览/)
  const result = await saveExported({}, f.output, 'deck.pptx', 1, false, validation)
  assert.equal(result.workspacePath, f.output)
  assert.deepEqual(await readFile(result.workspacePath), original)
})

test('image failure remains structured in an unavailable validation while preserving generated PPTX', async t => {
  const f = await deliveryFixture(t)
  const failure = imageUnavailable('desktop_image', 'unsupported_cpu')
  const { checkExportedPptx, saveExported } = fixture({ validatePptxLayout: async () => { throw failure } })
  const original = await readFile(f.output)
  const validation = await checkExportedPptx({ outputFile: f.output }, 1)
  assert.equal(validation.status, 'unavailable')
  assert.equal(validation.issues[0].code, 'image_processing_unavailable')
  assert.deepEqual(validation.issues[0].imageFailure, failure.failure)
  assert.match(validation.issues[0].message, /图片组件不可用/)
  const result = await saveExported({}, f.output, 'deck.pptx', 1, false, validation)
  assert.deepEqual(await readFile(result.workspacePath), original)
})

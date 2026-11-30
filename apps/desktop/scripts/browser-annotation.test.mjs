/**
 * [INPUT]: 生产批注按键判定和会话编排，注入网页、系统主题与可信视图替身。
 * [OUTPUT]: 验证组合输入、完整按键周期、属性草稿恢复、迟到属性回执和目标消失重选，独立编号的显示与收起，以及截图反馈的动态高度和迟到隐藏；非截图路径拒绝写入剪贴板。
 * [POS]: 不改既有宿主测试；真实命中和预览由 browser-annotation-smoke.mjs 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url), ts = require('typescript')
function load(name, dependencies = {}) {
  const path = fileURLToPath(new URL('../src/main/browser/' + name + '.ts', import.meta.url))
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}
const copy = load('annotation-copy')
const properties = load('annotation-properties', { './annotation-copy': copy })
const { annotationSpaceState, AnnotationRuntime } = load('annotation-runtime', { './annotation-properties': properties, './debugger-session': { browserDebugger: () => () => {} } })
const key = { type: 'keydown', key: ' ', code: 'Space' }
test('独立空格启动暂停，组合键和输入法组合态不启动', () => {
  assert.equal(annotationSpaceState(key, false), true)
  for (const flag of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'isComposing']) assert.equal(annotationSpaceState({ ...key, [flag]: true }, false), undefined, flag)
  assert.equal(annotationSpaceState({ ...key, key: 'a', code: 'KeyA' }, false), undefined)
  assert.equal(annotationSpaceState({ ...key, type: 'keyup' }, false), undefined)
})
test('空格开始后，即使修饰键变化也必须完成按键周期', () => {
  for (const flag of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'isComposing']) {
    assert.equal(annotationSpaceState({ ...key, [flag]: true }, true), true)
    assert.equal(annotationSpaceState({ ...key, type: 'keyup', [flag]: true }, true), false)
  }
})
test('原生按键使用同一保护，失焦或退出不残留暂停状态', async () => {
  const commands = [], contents = { debugger: { sendCommand: async (method, params) => { commands.push({ method, ...params }); return {} } }, isDestroyed: () => false }
  const runtime = new AnnotationRuntime(contents)
  runtime.setActive(true)
  const event = { preventDefault: () => assert.fail('不能阻止原生 Space 周期') }
  const input = { type: 'keyDown', key: ' ', code: 'Space' }
  for (const flag of ['alt', 'control', 'meta', 'shift', 'isComposing']) {
    runtime.key(event, { ...input, [flag]: true }); assert.equal(runtime.paused, false, flag)
  }
  runtime.key(event, input); assert.equal(runtime.paused, true)
  runtime.key(event, { ...input, type: 'keyUp', shift: true }); assert.equal(runtime.paused, false)
  runtime.key(event, input); runtime.blur(); assert.equal(runtime.paused, false)
  runtime.key(event, input); runtime.setActive(false); assert.equal(runtime.paused, false)
  await Promise.resolve()
  assert.ok(commands.some(command => command.expression?.includes('__annotation.suspend(true)')))
})
function surfaceFixture() {
  const { AnnotationSurface } = load('annotation-surface', { electron: { nativeTheme: { shouldUseDarkColors: false } }, '../../platform': {}, './annotation-properties': properties, './annotation-copy': copy })
  const surface = Object.create(AnnotationSurface.prototype), calls = []
  Object.assign(surface, { ready: Promise.resolve(), disposed: false, visibilityGeneration: 0, view: {
    webContents: { setZoomFactor() {} }, setBounds: bounds => calls.push(['bounds',bounds]), setBorderRadius() {}, setVisible: value => calls.push(['visible',value]),
  } })
  return { surface, calls }
}
test('截图提示回传的新高度不被显示前的旧边界覆盖', async () => {
  const { surface, calls } = surfaceFixture()
  const bounds = { x: 10, y: 20, width: 336, height: 62 }
  surface.update = async () => surface.bounds({ ...bounds, height: 110 })
  await surface.show(bounds,{ error: '请先保存或关闭这条批注' })
  assert.equal(calls.filter(call => call[0] === 'bounds').at(-1)[1].height,110)
  assert.deepEqual(calls.at(-1),['visible',true])
})
test('显示准备期间隐藏浮层，迟到更新不得使其重新出现', async () => {
  const { surface, calls } = surfaceFixture()
  let resume
  surface.update = () => new Promise(resolve => { resume = resolve })
  const showing = surface.show({ x: 0, y: 0, width: 336, height: 62 },{})
  await Promise.resolve()
  surface.hide(); resume(); await showing
  assert.equal(calls.some(call => call[0] === 'visible' && call[1] === true),false)
})
function fixture() {
  const calls = [], capture = { id: 'old-capture', point: { x: .2, y: .3 }, rect: { x: .1, y: .2, width: .3, height: .4 } }
  const propertyState = { tag: 'h1', textEditable: true, values: { 'font-size': '38px' }, changes: [{ key: 'font-size', label: '字号', before: '26px', after: '38px' }] }
  const runtime = {
    setActive: value => calls.push(['active', value]), cancelPick() {}, track: async anchor => calls.push(['track', anchor]),
    properties: async () => propertyState, propertyAction: async (action, anchor) => calls.push([action, anchor]),
    pick: (region, number) => { calls.push(['pick', region, number]); return new Promise(() => {}) },
  }
  class Surface {
    constructor(_owner, kind) { this.kind = kind }
    async show(_bounds, state, focus) { this.state = state; calls.push(['show', this.kind, focus]) }
    hide() { calls.push(['hide', this.kind]) }
    bounds() {}
    dispose() {}
  }
  const { BrowserAnnotationSession } = load('annotation-session', {
    './annotation-copy': copy,
    '@monkeyai/protocol': { ErrorCode: require('@monkeyai/protocol').ErrorCode, BROWSER_ANNOTATION_LIMITS: { text: 2000 } },
    '../../platform': { desktopPlatform: () => assert.fail('非截图回归不应写入剪贴板') },
    './annotation-runtime': { annotationRuntime: async () => runtime },
    './annotation-properties': properties,
    './annotation-surface': { AnnotationSurface: Surface },
    './annotations': { captureBrowserAnnotation: async (_contents, rect, point) => ({ ...capture, id: 'new-capture', rect, point }) },
    './annotation-markers': { markBrowserAnnotations: async () => {}, removeBrowserAnnotationMarkers: async () => {} },
  })
  const owner = { id: 1, isFocused: () => true, isDestroyed: () => false, webContents: { getZoomFactor: () => 1, focus() {} } }
  const session = new BrowserAnnotationSession(owner, {}, { focus() { calls.push(['focus']) } }, async value => value, () => {}, () => {}, () => 'zh-CN')
  session.active = true; session.nextNumber = 7; session.current = { capture, anchor: 'old', text: '', number: 7, properties: propertyState }
  return { session, runtime, calls, propertyState }
}
test('纯属性草稿退出撤回预览，重进恢复同一截图、编号和修改', async () => {
  const { session, calls } = fixture()
  await session.initialize()
  const current = session.current
  session.stop()
  assert.equal(session.draft, current)
  assert.ok(calls.some(call => call[0] === 'suspend' && call[1] === 'old'))
  await session.command({ type: 'start' })
  assert.equal(session.current, current)
  assert.equal(session.current.capture.id, 'old-capture')
  assert.equal(session.current.number, 7)
  assert.ok(calls.some(call => call[0] === 'resume'))
  assert.equal(calls.some(call => call[0] === 'pick'), false)
})
test('恢复过程中再次退出，迟到预览回执不能重新打开编辑器', async () => {
  const { session, runtime, calls } = fixture()
  await session.initialize(); session.stop()
  let resume, started
  const restoring = new Promise(resolve => { started = resolve })
  runtime.propertyAction = async action => { if (action === 'resume') { await new Promise(resolve => { resume = resolve; started() }) } }
  const start = session.command({ type: 'start' })
  await restoring
  session.stop(); resume()
  await start
  assert.equal(session.active, false)
  assert.equal(session.current, undefined)
  assert.equal(calls.some(call => call[0] === 'show' && call[1] === 'editor'), false)
})
test('隐藏页面目标消失时不抢焦点，保留待重选文字', async () => {
  const { session, runtime, calls } = fixture()
  await session.initialize(); session.visible = false; session.current.text = '不能丢失'
  runtime.onMissing('old'); await session.editorActions
  assert.match(session.draft.text, /不能丢失/)
  assert.equal(calls.some(call => call[0] === 'focus' || call[0] === 'pick'), false)
})
test('退出等待最后一次属性修改回执，不丢掉刚改的纯属性草稿', async () => {
  const { session, runtime, propertyState } = fixture()
  await session.initialize()
  session.current.properties = undefined
  let resolve
  runtime.properties = () => new Promise(done => { resolve = done })
  session.editorActions = session.editorAction({ type: 'properties-change', anchor: 'old', values: { 'font-size': '38' } })
  const stopping = session.command({ type: 'stop' })
  assert.equal(session.active, true)
  resolve(propertyState)
  await stopping
  assert.equal(session.active, false)
  assert.equal(session.draft.properties, propertyState)
})
test('保存回执未到时仍可立即退出，不被编辑队列卡住', async () => {
  const { session } = fixture()
  await session.initialize()
  let release
  session.editorActions = new Promise(resolve => { release = resolve })
  session.pending = { requestId: 'pending-save', resolve: () => { session.pending = undefined; release() } }
  const stopping = session.command({ type: 'stop' })
  assert.equal(session.active, false)
  await stopping
  assert.equal(session.pending, undefined)
  assert.ok(session.draft)
})
test('目标移出视口不当成删除，原输入仍保留', async () => {
  const { session, runtime, calls } = fixture()
  await session.initialize()
  const current = session.current
  runtime.onPosition(null)
  assert.equal(session.current, current)
  assert.equal(calls.some(call => call[0] === 'pick'), false)
})
test('目标被删除后保留文字和属性说明，允许退出重进后再选择', async () => {
  const { session, runtime, calls } = fixture()
  await session.initialize()
  session.current.text = '保留这段说明'
  runtime.onMissing('old'); await session.editorActions
  assert.equal(session.current, undefined)
  assert.equal(session.draft.needsTarget, true)
  assert.match(session.draft.text, /保留这段说明/)
  assert.match(session.draft.text, /字号：26px → 38px/)
  assert.equal(session.draft.properties, undefined)
  assert.ok(calls.some(call => call[0] === 'pick' && call[2] === 7))
  session.stop(); await session.command({ type: 'start' })
  assert.equal(session.current, undefined)
  const selection = { anchor: 'new', rect: { x: 0, y: 0, width: .2, height: .2 }, point: { x: .1, y: .1 } }
  await session.open(selection, session.generation)
  assert.equal(session.current.anchor, 'new')
  assert.equal(session.current.number, 7)
  assert.equal(session.current.capture.id, 'new-capture')
  assert.match(session.current.text, /保留这段说明/)
  assert.match(session.current.text, /字号：26px → 38px/)
  assert.equal(session.current.properties, undefined, '旧属性不能自动套到新目标')
})
test('独立编号跟随输入条显示，隐藏、空格和对比原页时同步收起', async () => {
  const { session, runtime, calls } = fixture()
  runtime.hide = async () => {}
  runtime.propertyPreview = async () => {}
  runtime.visuals = async () => {}
  await session.initialize()
  await session.showEditor(false)
  assert.equal(session.pin.state.number,7)
  assert.ok(calls.some(call => call[0] === 'show' && call[1] === 'marker'))
  runtime.isPaused = true; runtime.onPause(true)
  assert.deepEqual(calls.at(-1),['hide','marker'])
  const pausedShows = calls.filter(call => call[0] === 'show' && call[1] === 'marker').length
  await session.showEditor(false)
  assert.equal(calls.filter(call => call[0] === 'show' && call[1] === 'marker').length,pausedShows)
  runtime.isPaused = false; runtime.onPause(false)
  await session.toolbarAction({ type: 'visibility' })
  assert.equal(session.hidden,true)
  assert.ok(calls.some(call => call[0] === 'hide' && call[1] === 'marker'))
  await session.toolbarAction({ type: 'visibility' })
  await session.toolbarAction({ type: 'compare-start' })
  const shown = calls.filter(call => call[0] === 'show' && call[1] === 'marker').length
  await session.showEditor(false)
  assert.equal(calls.filter(call => call[0] === 'show' && call[1] === 'marker').length,shown)
  await session.toolbarAction({ type: 'compare-end' })
  assert.ok(calls.filter(call => call[0] === 'show' && call[1] === 'marker').length > shown)
  session.stop()
  assert.deepEqual(calls.at(-2),['hide','marker'])
})
test('目标离开视口时独立编号不被后续输入更新重新显示', async () => {
  const { session, runtime, calls } = fixture()
  await session.initialize(); await session.showEditor(false)
  runtime.onPosition(null)
  const shown = calls.filter(call => call[0] === 'show').length
  await session.showEditor(false)
  assert.equal(calls.filter(call => call[0] === 'show').length,shown)
  assert.ok(calls.some(call => call[0] === 'hide' && call[1] === 'marker'))
})
test('独立编号尚未显示时目标离屏，迟到回执不能重新打开输入条', async () => {
  const { session, runtime, calls } = fixture()
  await session.initialize(); await session.showEditor(false)
  let resume
  session.pin.show = () => new Promise(resolve => { resume = resolve })
  const shown = calls.filter(call => call[0] === 'show' && call[1] === 'editor').length
  const opening = session.showEditor(false)
  runtime.onPosition(null)
  resume(); await opening
  assert.equal(calls.filter(call => call[0] === 'show' && call[1] === 'editor').length,shown)
})
test('已保存条目的目标消失后仍编辑固定截图，不重复创建附件', async () => {
  const { session, runtime, calls } = fixture()
  await session.initialize()
  session.current.itemId = 'saved-item'; session.current.text = '已保存的内容'
  runtime.onMissing('old'); await session.editorActions
  assert.equal(session.current.capture.id, 'old-capture')
  assert.equal(session.current.itemId, 'saved-item')
  assert.deepEqual(session.editor.state.error, { key: 'missingOriginal' })
  assert.equal(calls.some(call => call[0] === 'pick'), false)
})

/**
 * [INPUT]: 生产点选摘要、真实隔离 DOM 和原生会话编排替身。
 * [OUTPUT]: 验证有限采集、表单/编辑区/隐藏内容排除、Shadow DOM 路径及保存和编辑保真。
 * [POS]: 目标信息的独立回归，不访问用户网页或模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
const require = createRequire(import.meta.url), ts = require('typescript')
const { JSDOM } = createRequire(new URL('../../web/package.json', import.meta.url))('jsdom')
const protocol = require('@monkeyai/protocol')
function load(name, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(new URL('../src/main/browser/' + name + '.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}
const { annotationTarget, AnnotationRuntime } = load('annotation-runtime', { './annotation-properties': {}, './debugger-session': { browserDebugger: () => () => {} } })
function fixture(t, html) {
  const dom = new JSDOM(html, { runScripts: 'outside-only' })
  t.after(() => dom.window.close())
  dom.window.limits = protocol.BROWSER_ANNOTATION_LIMITS.target
  vm.runInContext('globalThis.describe = ' + annotationTarget.toString(), dom.getInternalVMContext())
  return { window: dom.window, read: selector => JSON.parse(JSON.stringify(dom.window.describe(selector ? dom.window.document.querySelector(selector) : null, dom.window.limits))) }
}
test('只读点选元素和少量附近文字，保存当时的快照', t => {
  const f = fixture(t, '<main><article>本周已完成<strong id="metric">000</strong></article></main>')
  const html = f.window.document.documentElement.outerHTML, target = f.read('#metric')
  assert.equal(target.kind, 'element')
  assert.equal(target.tag, 'strong')
  assert.equal(target.name, '000')
  assert.equal(target.selector, 'strong#metric')
  assert.equal(target.nearbyText, '本周已完成 000')
  assert.equal(protocol.isBrowserAnnotationTarget(target), true)
  assert.equal(f.window.document.documentElement.outerHTML, html, '采集不修改网页')
  f.window.document.querySelector('#metric').textContent = '999'
  assert.equal(target.name, '000', '之后的网页变化不能改写快照')
})
test('不采集表单值、可编辑正文、隐藏文字或脚本', t => {
  const f = fixture(t, '<section><button id="pick">修改这里</button><input id="password" type="password" value="PASSWORD"><textarea id="text">TEXTAREA</textarea><select><option selected>SELECTED</option></select><div contenteditable="true">EDITABLE</div><span hidden>HIDDEN</span><span style="opacity:0">INVISIBLE</span><script>SCRIPT</script></section>')
  f.window.document.querySelector('#text').value = 'LIVE_VALUE'
  for (const selector of ['#pick', '#password', '#text']) {
    const target = f.read(selector), encoded = JSON.stringify(target)
    for (const privateValue of ['PASSWORD', 'TEXTAREA', 'SELECTED', 'EDITABLE', 'HIDDEN', 'INVISIBLE', 'SCRIPT', 'LIVE_VALUE']) assert.equal(encoded.includes(privateValue), false, selector + ':' + privateValue)
    assert.equal(protocol.isBrowserAnnotationTarget(target), true)
  }
})
test('长文字按码点截断，区域不假造元素，开放 Shadow DOM 保留路径', t => {
  const f = fixture(t, '<x-card id="card"></x-card><button id="long"></button>')
  f.window.document.querySelector('#long').textContent = '😀'.repeat(1000)
  const target = f.read('#long')
  assert.equal(Array.from(target.name).length, protocol.BROWSER_ANNOTATION_LIMITS.target.name)
  assert.deepEqual(f.read(null), { kind: 'region' })
  const shadow = f.window.document.querySelector('#card').attachShadow({ mode: 'open' })
  shadow.innerHTML = '<button id="apply" aria-label="应用修改">应用</button>'
  const nested = f.window.describe(shadow.querySelector('button'), f.window.limits)
  assert.equal(nested.name, '应用修改')
  assert.equal(nested.role, 'button')
  assert.equal(nested.path, 'x-card#card >>> button#apply')
  assert.equal(protocol.isBrowserAnnotationTarget(nested), true)
})
test('隔离世界回执拒绝超长或额外 DOM 字段，但接受有效目标', async () => {
  const contents = { debugger: { sendCommand: async () => ({}) }, isDestroyed: () => false }
  const runtime = new AnnotationRuntime(contents)
  runtime.contextId = 5; runtime.binding = 'binding'
  const selection = { anchor: 'a', rect: { x: .1, y: .1, width: .2, height: .2 }, point: { x: .2, y: .2 }, target: { kind: 'element', tag: 'button', name: '按钮' } }
  let picked
  runtime.pending = value => { picked = value }
  const message = value => runtime.message(null, 'Runtime.bindingCalled', { name: 'binding', executionContextId: 5, payload: JSON.stringify({ type: 'pick', selection: value }) })
  message({ ...selection, target: { ...selection.target, outerHTML: '<button/>' } })
  assert.equal(picked, undefined)
  message({ ...selection, target: { ...selection.target, name: '文'.repeat(161) } })
  assert.equal(picked, undefined)
  message(selection)
  await new Promise(setImmediate)
  assert.deepEqual(picked, selection)
})
function sessionFixture() {
  const target = { kind: 'element', tag: 'strong', name: '000', selector: 'strong#metric' }
  const capture = { id: 'capture', url: 'file:///fixture.html', title: '示例', capturedAt: 1000, width: 100, height: 80, baseUri: 'file:///base.png', rect: { x: .1, y: .2, width: .3, height: .2 }, point: { x: .2, y: .3 }, target }
  const events = []
  const runtime = { setActive() {}, cancelPick() {}, track: async () => {}, propertyAction: async () => {}, pick: () => new Promise(() => {}) }
  class Surface { async show() {} hide() {} bounds() {} }
  const { BrowserAnnotationSession } = load('annotation-session', {
    './annotation-copy': load('annotation-copy'),
    '@monkeyai/protocol': protocol, '../../platform': {}, './annotation-runtime': { annotationRuntime: async () => runtime },
    './annotation-surface': { AnnotationSurface: Surface }, './annotation-properties': { annotationPropertyText: text => text },
    './annotations': { captureBrowserAnnotation: async () => ({ ...capture, target: { kind: 'region' } }), annotationCaptureAnchor: () => 'a' },
    './annotation-markers': { markBrowserAnnotations: async () => {}, removeBrowserAnnotationMarkers: async () => {} },
  })
  const owner = { id: 1, isFocused: () => true, isDestroyed: () => false, webContents: { getZoomFactor: () => 1 } }
  const session = new BrowserAnnotationSession(owner, {}, { focus() {} }, async value => value, event => {
    events.push(event)
    if (event.requestId) queueMicrotask(() => { void session.command({ type: 'result', requestId: event.requestId }) })
  }, () => {}, () => 'zh-CN')
  session.active = true
  return { session, capture, target, events }
}
test('原生点选、保存、从条目编辑保留各自的目标快照', async () => {
  const f = sessionFixture()
  await f.session.initialize()
  await f.session.open({ anchor: 'a', rect: f.capture.rect, point: f.capture.point, target: f.target }, 0)
  assert.deepEqual(f.session.current.capture.target, f.target)
  await f.session.editorAction({ type: 'save', text: '放大数字' })
  const save = f.events.find(event => event.type === 'save')
  assert.deepEqual(save.annotation.items[0].target, f.target)
  const item = save.annotation.items[0]
  f.session.records.get('capture').capture.target = { kind: 'element', tag: 'button', name: '另一个目标' }
  await f.session.command({ type: 'edit', id: 'capture', itemId: item.id })
  assert.deepEqual(f.session.current.capture.target, f.target, '不能误用同一张截图最后一个元素的摘要')
  await f.session.editorAction({ type: 'save', text: '只改文字' })
  assert.deepEqual(f.events.filter(event => event.type === 'save').at(-1).annotation.items[0].target, f.target)
})

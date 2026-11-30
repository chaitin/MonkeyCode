/**
 * [INPUT]: 生产属性预览与隔离装饰层、显式模拟布局的 DOM。
 * [OUTPUT]: 验证清空文本后编号和编辑定位保留、继续输入与回滚、保存后重开，以及真正隐藏、离屏和删除仍收起。
 * [POS]: 空文字目标的独立回归；不修改既有测试，不访问用户网页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
const require = createRequire(import.meta.url), ts = require('typescript')
const { JSDOM } = createRequire(new URL('../../web/package.json', import.meta.url))('jsdom')
function load(name, dependencies = {}, extra = '') {
  const code = ts.transpileModule(readFileSync(new URL('../src/main/browser/' + name + '.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code + extra)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}
const copy = load('annotation-copy')
const propertiesModule = load('annotation-properties', { './annotation-copy': copy })
const { pageRuntime } = load('annotation-runtime', { './annotation-properties': propertiesModule, './debugger-session': {}, '@monkeyai/protocol': {} }, '\nmodule.exports.pageRuntime = pageRuntime;')
function fixture(t) {
  const dom = new JSDOM('<!doctype html><html><body><strong id="target">1</strong></body></html>', { runScripts: 'outside-only' })
  t.after(() => dom.window.close())
  const { window } = dom, { document } = window, element = document.getElementById('target')
  const events = [], frames = [], listeners = new Map()
  let shadow, left = 100, top = 120, hasBox = true
  element.getBoundingClientRect = () => ({ left: left - window.scrollX, top: top - window.scrollY, width: element.textContent.trim() ? 20 : 0, height: 24 })
  element.getClientRects = () => hasBox ? [element.getBoundingClientRect()] : []
  document.elementFromPoint = () => element
  window.requestAnimationFrame = callback => { frames.push(callback); return frames.length }
  window.cancelAnimationFrame = () => {}
  const attach = window.Element.prototype.attachShadow, add = window.Element.prototype.addEventListener
  window.Element.prototype.attachShadow = function(options) { shadow = attach.call(this, options); return shadow }
  window.Element.prototype.addEventListener = function(type, listener, options) {
    if (this.className === 'hit' || this.className === 'marker') listeners.set(this.className + ':' + type, listener)
    return add.call(this, type, listener, options)
  }
  window.testBinding = value => events.push(JSON.parse(value))
  vm.runInContext('(' + pageRuntime.toString() + ')("testBinding",' + propertiesModule.annotationPropertyRuntime.toString() + ',' + JSON.stringify(propertiesModule.ANNOTATION_PROPERTY_FIELDS) + ',()=>undefined,()=>undefined,{})', dom.getInternalVMContext())
  const runtime = window.__annotation, hit = shadow.querySelector('.hit')
  hit.setPointerCapture = () => {}
  runtime.active(true); runtime.mode(true, false, false, 2)
  const point = { clientX: 110, clientY: 132, pointerId: 1, button: 0, isTrusted: true, preventDefault() {}, stopImmediatePropagation() {} }
  listeners.get('hit:pointerdown')(point)
  listeners.get('hit:pointerup')(point)
  const selection = events.find(event => event.type === 'pick').selection
  const frame = () => { const callback = frames.shift(); assert.ok(callback); callback() }
  frame()
  return {
    runtime, element, window, events, shadow, selection, listeners, frame,
    update: text => runtime.properties.update(selection.anchor, { text }),
    position: () => events.filter(event => event.type === 'position').at(-1)?.point,
    pin: shadow.querySelector('.pin'),
    move(x, y) { left = x; top = y },
    removeBox() { hasBox = false },
  }
}
test('清空文字只是预览，仍保留编号和有效编辑位置，继续输入可恢复布局', t => {
  const f = fixture(t), originalNode = f.element.firstChild
  const changes = f.update('')
  f.frame()
  assert.equal(f.element.textContent, '')
  assert.equal(f.element.firstChild, originalNode, '预览不能替换原文本节点')
  assert.ok(f.position(), '零宽文本不等于目标离屏')
  assert.equal(f.pin.hidden, false)
  assert.equal(f.shadow.querySelector('.outline').hidden, false)
  assert.equal(f.shadow.querySelector('.outline').style.width, '20px')
  assert.equal(changes.changes.find(change => change.key === 'text').after, '')
  assert.equal(f.events.some(event => event.type === 'missing'), false)
  assert.equal(f.events.some(event => event.type === 'save' || event.type === 'send'), false)
  f.update('2'); f.frame()
  assert.ok(f.position())
  assert.equal(f.pin.hidden, false)
  f.runtime.properties.rollback(f.selection.anchor); f.frame()
  assert.equal(f.element.textContent, '1')
  assert.equal(f.element.firstChild, originalNode)
})
test('空文字保存后的编号仍可点击重开，取消后回到已保存的空值', t => {
  const f = fixture(t)
  f.update(''); f.runtime.properties.checkpoint(f.selection.anchor)
  f.runtime.marks([{ key: 'capture:item', anchor: f.selection.anchor, number: 2, rect: f.selection.rect }])
  f.runtime.track(null, null)
  const marker = f.shadow.querySelector('button.marker')
  assert.equal(marker.hidden, false)
  f.listeners.get('marker:click')({ isTrusted: true, preventDefault() {}, stopImmediatePropagation() {} })
  assert.equal(f.events.at(-1).type, 'marker')
  f.runtime.track(f.selection.anchor, 2)
  f.update('3'); f.runtime.properties.rollback(f.selection.anchor); f.frame()
  assert.equal(f.element.textContent, '')
  assert.ok(f.position())
  assert.equal(marker.hidden, false)
})
test('空文字和空白文字的保留区域跟随元素移动与滚动，真正离屏仍隐藏', t => {
  const f = fixture(t)
  f.update(' '); f.frame()
  assert.ok(f.position())
  f.move(240, 260); f.window.scrollY = 100; f.frame()
  assert.equal(f.pin.style.left, '250px')
  assert.equal(f.pin.style.top, '172px')
  f.window.scrollY = 900; f.frame()
  assert.equal(f.position(), null)
  assert.equal(f.pin.hidden, true)
  f.window.scrollY = 0; f.frame()
  assert.ok(f.position())
  assert.equal(f.pin.hidden, false)
})
test('网页自行清空文本且没有用户空文本预览时不虚构目标区域', t => {
  const f = fixture(t)
  f.element.textContent = ''; f.frame()
  assert.equal(f.position(), null)
  assert.equal(f.pin.hidden, true)
})
test('空文字目标被 display:none 或 visibility:hidden 隐藏后不使用保留区域', t => {
  for (const kind of ['box', 'visibility']) {
    const f = fixture(t)
    f.update(''); f.frame()
    if (kind === 'box') f.removeBox()
    else f.element.style.visibility = 'hidden'
    f.frame()
    assert.equal(f.position(), null)
    assert.equal(f.pin.hidden, true)
  }
})
test('真正删除空文字目标仍通知失效，不把旧区域永远留在页面', t => {
  const f = fixture(t)
  f.update(''); f.frame()
  f.element.remove(); f.frame()
  assert.equal(f.events.filter(event => event.type === 'missing').length, 1)
  assert.equal(f.pin.hidden, true)
})

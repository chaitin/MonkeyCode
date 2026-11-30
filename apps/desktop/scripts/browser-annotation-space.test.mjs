/**
 * [INPUT]: 生产批注隔离装饰层、运行时回执和会话焦点守卫。
 * [OUTPUT]: 验证真实悬入选取区才接回键盘，编辑中、隐藏及后台窗口不抢焦点。
 * [POS]: 空格快捷键跨工具栏焦点的独立回归；真实键鼠由 --space 冒烟验证。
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
const { AnnotationRuntime, pageRuntime } = load('annotation-runtime', { './annotation-properties': {}, './debugger-session': { browserDebugger: () => () => {} } }, '\nmodule.exports.pageRuntime = pageRuntime;')
test('只有真实指针进入正在选取的网页才请求键盘焦点', t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' })
  t.after(() => dom.window.close())
  const { window } = dom, events = [], listeners = []
  window.requestAnimationFrame = () => 1
  window.cancelAnimationFrame = () => {}
  window.testBinding = value => events.push(JSON.parse(value))
  const add = window.Element.prototype.addEventListener
  window.Element.prototype.addEventListener = function(type, listener, options) {
    if (type === 'pointerenter') listeners.push(listener)
    return add.call(this, type, listener, options)
  }
  vm.runInContext('(' + pageRuntime.toString() + ')("testBinding",()=>({dispose(){}}),[],()=>undefined)', dom.getInternalVMContext())
  assert.equal(listeners.length, 1, '选取层必须监听指针重新进入')
  const enter = isTrusted => listeners[0]({ isTrusted })
  const runtime = window.__annotation
  enter(true)
  assert.equal(events.length, 0, '未开启批注不能抢焦点')
  runtime.active(true); runtime.mode(true)
  enter(false)
  assert.equal(events.length, 0, '网页合成事件不能抢焦点')
  enter(true)
  assert.deepEqual(events, [{ type: 'focus' }])
  events.length = 0
  runtime.mode(false, false, true); enter(true)
  assert.equal(events.length, 0, '正在编辑时不能抢走输入焦点')
})
test('运行时仅在当前有效的选取请求中接收焦点通知', () => {
  const runtime = new AnnotationRuntime({ isDestroyed: () => false })
  runtime.contextId = 5; runtime.binding = 'binding'
  let focused = 0
  runtime.onFocus = () => focused++
  const notify = (executionContextId = 5) => runtime.message(null, 'Runtime.bindingCalled', { name: 'binding', executionContextId, payload: '{"type":"focus"}' })
  notify()
  runtime.active = true; notify()
  runtime.pending = () => {}; notify(6)
  assert.equal(focused, 0)
  notify()
  assert.equal(focused, 1)
  runtime.paused = true; notify()
  runtime.paused = false; runtime.disposed = true; notify()
  assert.equal(focused, 1, '暂停和已销毁的选取不能抢焦点')
})
test('会话只为前台可见且未编辑的选择态接回键盘', async () => {
  const runtime = {}, calls = []
  const { BrowserAnnotationSession } = load('annotation-session', {
    './annotation-copy': load('annotation-copy'),
    '../../platform': {}, './annotation-runtime': { annotationRuntime: async () => runtime },
    './annotation-properties': {}, './annotation-surface': {}, './annotations': {}, './annotation-markers': {},
  })
  let focused = true
  const session = new BrowserAnnotationSession({ isFocused: () => focused }, {}, { focus: () => calls.push('focus') }, async value => value, () => {}, () => {}, () => 'zh-CN')
  await session.initialize()
  assert.equal(typeof runtime.onFocus, 'function')
  runtime.onFocus()
  assert.equal(calls.length, 0)
  session.active = true; runtime.onFocus()
  assert.equal(calls.length, 1)
  for (const [field, value] of [['visible', false], ['current', {}], ['pending', {}], ['disposed', true]]) {
    const previous = session[field]
    session[field] = value; runtime.onFocus(); session[field] = previous
  }
  focused = false; runtime.onFocus()
  assert.equal(calls.length, 1, '隐藏、输入中、提交中、销毁和后台窗口不执行 focus')
})

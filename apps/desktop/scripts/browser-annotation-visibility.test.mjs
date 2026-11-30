/**
 * [INPUT]: 生产网页批注/原生工具条运行时与系统主题替身与暂停逐帧重绘的隔离 DOM。
 * [OUTPUT]: 验证未发送标记同步恢复、主动隐藏优先，以及剪贴板复制成功提示独立消退且不发送批注。
 * [POS]: 不访问用户页面，不调用系统剪贴板；覆盖显示状态而非只检查草稿数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
const require = createRequire(import.meta.url), ts = require('typescript')
const { JSDOM } = createRequire(new URL('../../web/package.json',import.meta.url))('jsdom')
function fixture(t) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>',{runScripts:'outside-only'})
  t.after(() => dom.window.close())
  const { window } = dom, frames = []
  window.requestAnimationFrame = callback => { frames.push(callback); return frames.length }
  window.cancelAnimationFrame = () => {}
  window.testBinding = () => {}
  let shadow
  const attach = window.Element.prototype.attachShadow
  window.Element.prototype.attachShadow = function(options) { shadow = attach.call(this,options); return shadow }
  const code = ts.transpileModule(readFileSync(new URL('../src/main/browser/annotation-runtime.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const module = {exports:{}}
  new Function('require','exports','module',code+'\nmodule.exports.pageRuntime=pageRuntime;')(id => id === 'node:crypto' ? require(id) : {},module.exports,module)
  vm.runInContext('('+module.exports.pageRuntime.toString()+')("testBinding",()=>({dispose(){}}),[],()=>undefined)',dom.getInternalVMContext())
  const runtime = window.__annotation, selection = runtime.viewport()
  runtime.marks([{key:'capture:item',anchor:selection.anchor,number:1,rect:selection.rect}])
  const frame = () => { const callback = frames.shift(); assert.ok(callback); callback() }
  frame()
  return {runtime,frame,window,shadow,marker:shadow.querySelector('.marker:not(.pin)'),box:shadow.querySelector('.box'),selection}
}
test('清洁底图捕获结束后立即恢复编号和选框，不等待下一帧', t => {
  const f = fixture(t)
  assert.equal(f.marker.hidden,false)
  f.runtime.hide(true); f.frame()
  assert.equal(f.marker.hidden,true)
  f.runtime.hide(false)
  assert.equal(f.marker.hidden,false,'恢复显示不能等下一次截图触发重绘')
  assert.equal(f.box.hidden,false)
})
test('新增批注标记立即定位，而非停在左上角等待重绘', t => {
  const f = fixture(t)
  f.runtime.marks([{key:'capture:next',anchor:f.selection.anchor,number:2,rect:f.selection.rect}])
  const marker=f.shadow.querySelector('.marker:not(.pin)')
  assert.equal(marker.style.left,'512px')
  assert.equal(marker.style.top,'384px')
})
test('页面重新激活时同步跟随当前位置，不等截图触发重绘', t => {
  const f = fixture(t)
  f.runtime.active(false)
  f.window.scrollY = 80
  f.runtime.active(true)
  assert.equal(f.marker.hidden,false)
  assert.equal(f.marker.style.top,'304px')
})
test('用户主动隐藏标记后重新激活页面不能擅自显示', t => {
  const f = fixture(t)
  f.runtime.hide(true); f.frame()
  f.runtime.active(false); f.runtime.active(true)
  assert.equal(f.marker.hidden,true)
  assert.equal(f.box.hidden,true)
})
test('目标离屏时恢复装饰层不能把编号强行显示到视口外', t => {
  const f = fixture(t)
  f.window.scrollY = 900
  f.runtime.hide(true)
  f.runtime.hide(false)
  assert.equal(f.marker.hidden,true)
  assert.equal(f.box.hidden,true)
})
test('截图成功提示留在可信工具条，普通更新不清除，定时结束只收起提示', t => {
  const path = new URL('../src/main/browser/annotation-surface.ts',import.meta.url)
  const code = ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const module = {exports:{}}, dependencies = {electron:{nativeTheme:{shouldUseDarkColors:false}},'../../platform':{},'./annotation-properties':{ANNOTATION_PROPERTY_FIELDS:[]},'./annotation-copy':require('../src/main/browser/annotation-copy.ts')}
  new Function('require','exports','module',code+'\nmodule.exports.testSurface={surfaceHtml,surfaceRuntime,surfaceLanguage};')(id => dependencies[id] ?? require(id),module.exports,module)
  const {surfaceHtml,surfaceRuntime,surfaceLanguage} = module.exports.testSurface
  const dom = new JSDOM(surfaceHtml('toolbar'),{runScripts:'outside-only'})
  t.after(() => dom.window.close())
  const {window} = dom, events = [], timers = []
  window.testBinding = value => events.push(JSON.parse(value))
  window.setTimeout = (callback,delay) => { timers.push({callback,delay}); return timers.length }
  window.clearTimeout = () => {}
  window.initialLanguage = surfaceLanguage('zh-CN')
  vm.runInContext('('+surfaceRuntime.toString()+')("testBinding","toolbar",[],initialLanguage)',dom.getInternalVMContext())
  const notice = window.document.getElementById('notice')
  window.__annotationSurface.update({notice:{key:'copied'},busy:false,count:1})
  assert.equal(notice.textContent,'截图已复制到剪贴板')
  assert.equal(notice.hidden,false)
  assert.equal(window.getComputedStyle(notice).display,'block')
  assert.equal(notice.getAttribute('role'),'status')
  window.__annotationSurface.update({busy:false,count:2,error:''})
  assert.equal(notice.hidden,false,'截图完成后的按钮恢复不能立即清掉成功提示')
  window.__annotationSurface.language(surfaceLanguage('ar'))
  assert.equal(notice.textContent,surfaceLanguage('ar').copy.copied)
  assert.equal(window.document.querySelector('#total').textContent,(2).toLocaleString('ar'))
  assert.equal(timers.length,1)
  assert.equal(timers[0].delay,2500)
  timers[0].callback()
  assert.equal(notice.hidden,true)
  assert.equal(window.document.querySelector('.shell').hidden,false)
  assert.equal(window.document.getElementById('total').textContent,(2).toLocaleString('ar'))
  assert.equal(events.some(event => event.type !== 'resize'),false,'提示不得触发隐藏网页或发送批注')
})

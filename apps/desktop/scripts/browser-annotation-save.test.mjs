/**
 * [INPUT]: 生产批注表单、属性字段与隔离 DOM。
 * [OUTPUT]: 验证属性未失焦即上报、评论输入和属性回执更新保存状态，空白、字数和忙碌门禁，以及切换语言时的输入保真。
 * [POS]: 保存按钮的独立回归；可信属性事件在监听器边界注入，不访问用户网页。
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
const { ANNOTATION_PROPERTY_FIELDS: fields } = propertiesModule
const { surfaceHtml, surfaceRuntime, surfaceLanguage } = load('annotation-surface', {
  electron: {}, '../../platform': {}, './annotation-properties': propertiesModule, './annotation-copy': copy,
}, '\nmodule.exports.surfaceLanguage = surfaceLanguage; module.exports.surfaceHtml = surfaceHtml; module.exports.surfaceRuntime = surfaceRuntime;')
function fixture(t) {
  const dom = new JSDOM(surfaceHtml('editor'), { runScripts: 'outside-only' })
  t.after(() => dom.window.close())
  const { window } = dom, { document } = window, events = [], listeners = new Map()
  const propertyFields = document.getElementById('property-fields')
  const add = propertyFields.addEventListener.bind(propertyFields)
  propertyFields.addEventListener = (type, listener, options) => { listeners.set(type, listener); add(type, listener, options) }
  window.testBinding = value => events.push(JSON.parse(value))
  window.initialLanguage = surfaceLanguage('zh-CN')
  window.fields = fields
  vm.runInContext('(' + surfaceRuntime.toString() + ')("testBinding","editor",fields,initialLanguage)', dom.getInternalVMContext())
  const properties = { tag: 'button', textEditable: true, changes: [], values: Object.fromEntries(fields.map(field => [
    field.key, field.key === 'text' ? '开始游戏' : field.kind === 'color' ? 'rgb(4, 18, 26)' : field.kind === 'font' ? 'Arial' : field.kind === 'weight' ? '400' : field.key === 'opacity' ? '1' : '15px',
  ])) }
  const update = state => window.__annotationSurface.update(state)
  update({ anchor: 'target', text: '', busy: false, properties })
  const save = document.querySelector('[data-action="save"]'), input = document.getElementById('text')
  const text = value => { input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })) }
  return { window, document, events, listeners, properties, save, input, update, text }
}
test('评论输入立即启用保存，清空或只留空白后禁用', t => {
  const f = fixture(t)
  assert.equal(f.save.disabled, true)
  f.text('请调整这个按钮')
  assert.equal(f.save.disabled, false)
  f.text('')
  assert.equal(f.save.disabled, true)
  f.text(' \n ')
  assert.equal(f.save.disabled, true)
})
for (const field of fields) {
  test(field.key + '在输入框仍聚焦时上报修改并更新保存状态', t => {
    const f = fixture(t), control = f.document.querySelector('[data-property="' + field.key + '"]')
    control.focus()
    control.value = field.kind === 'font' ? 'serif' : field.kind === 'weight' ? '600' : field.kind === 'color' ? '#123456' : field.key === 'text' ? '开始游戏啊' : '0.5'
    const listener = f.listeners.get('input')
    assert.equal(typeof listener, 'function', '属性修改不能只监听失焦后才触发的 change')
    listener({ isTrusted: true, target: control })
    const event = f.events.filter(event => event.type === 'properties-change').at(-1)
    assert.deepEqual(event.values, { [field.key]: control.value })
    assert.equal(f.document.activeElement, control, '上报修改不应等待或强制失焦')
    f.update({ properties: { ...f.properties, changes: [{ key: field.key, before: f.properties.values[field.key], after: control.value }] } })
    assert.equal(f.save.disabled, false)
    f.update({ properties: f.properties })
    assert.equal(f.save.disabled, true, '属性全部还原且评论为空时禁用')
    f.text('保留评论')
    assert.equal(f.save.disabled, false)
  })
}
test('颜色选择器也在输入时上报，伪造事件和保存中不能修改属性', t => {
  const f = fixture(t), control = f.document.querySelector('[data-color="color"]'), listener = f.listeners.get('input')
  assert.equal(typeof listener, 'function')
  control.value = '#123456'
  control.dispatchEvent(new f.window.Event('input', { bubbles: true }))
  assert.equal(f.events.some(event => event.type === 'properties-change'), false)
  listener({ isTrusted: true, target: control })
  assert.deepEqual(f.events.filter(event => event.type === 'properties-change').at(-1).values, { color: '#123456' })
  const count = f.events.length
  f.update({ busy: true })
  listener({ isTrusted: true, target: control })
  assert.equal(f.events.length, count)
})
test('保存状态和提交共用空白、字数及忙碌限制，属性回执不会覆盖评论', t => {
  const f = fixture(t), submit = () => f.document.querySelector('form').dispatchEvent(new f.window.Event('submit', { cancelable: true }))
  submit()
  assert.equal(f.events.some(event => event.type === 'save'), false)
  f.text('文'.repeat(2001))
  assert.equal(f.save.disabled, true)
  submit()
  assert.equal(f.events.some(event => event.type === 'save'), false)
  f.text('请修改')
  f.update({ properties: { ...f.properties, changes: [{ key: 'text', before: '开始游戏', after: '开始游戏啊' }] }, busy: true })
  assert.equal(f.save.disabled, true)
  assert.equal(f.input.value, '请修改')
  submit()
  assert.equal(f.events.some(event => event.type === 'save'), false)
  f.update({ busy: false })
  assert.equal(f.save.disabled, false)
  submit()
  assert.equal(f.events.filter(event => event.type === 'save').at(-1).text, '请修改')
})

test('切换语言时保留未提交的属性值和评论，并重新显示字段错误', t => {
  const f = fixture(t)
  f.text('Tap here → مرحبًا')
  const width = f.document.querySelector('[data-property="width"]')
  width.focus()
  width.value = '-.'
  f.update({ error: { key: 'invalidProperty', field: 'width' } })
  for (const locale of ['ar', 'ja-JP', 'fr-FR']) {
    const language = surfaceLanguage(locale)
    f.window.__annotationSurface.language(language)
    assert.equal(f.document.activeElement, width)
    assert.equal(width.value, '-.')
    assert.equal(f.input.value, 'Tap here → مرحبًا')
    assert.equal(f.document.getElementById('error').textContent, language.copy.invalidProperty.replace('{{field}}', language.copy.fields.width))
    assert.equal(f.document.querySelector('[data-property="padding-right"]').getAttribute('aria-label'), language.labels['padding-right'])
    assert.equal(f.document.getElementById('element-tag').textContent, '<button>')
    assert.ok(f.events.every(event => ['resize', 'text'].includes(event.type)))
  }
})
test('按保存时的语言生成属性说明，保留原始输入和 CSS 值', () => {
  const draft = { changes: [{ key: 'text', before: 'الاسم', after: 'Your name' }, { key: 'width', before: '', after: '17.5px' }] }
  assert.equal(propertiesModule.annotationPropertyText('Check', draft, 'en-US'), 'Check\n\nProperty changes:\nText: الاسم → Your name\nWidth: (empty) → 17.5px')
  assert.match(propertiesModule.annotationPropertyText('Check', draft, 'ja-JP'), /幅：.* → 17.5px/u)
})

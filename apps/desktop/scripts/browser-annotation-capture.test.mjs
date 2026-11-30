/**
 * [INPUT]: 生产批注会话、原生截图和同步/异步剪贴板替身。
 * [OUTPUT]: 验证图片实际写入后才在原生工具条明确提示已复制到剪贴板、空图及写入失败不报成功、并发去重、迟到截图取消和草稿保留。
 * [POS]: 相机按钮的独立回归，不触碰系统剪贴板，不修改既有测试夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const require = createRequire(import.meta.url), ts = require('typescript')
function fixture({ capture, write } = {}) {
  const png = Buffer.from('截图 PNG'), image = { isEmpty: () => false, toPNG: () => png }, writes = [], events = [], states = []
  const path = new URL('../src/main/browser/annotation-session.ts', import.meta.url)
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const dependencies = {
    './annotation-copy': require('../src/main/browser/annotation-copy.ts'),
    '../../platform': { desktopPlatform: () => ({ writeClipboardImage: value => { writes.push(value); return write?.(value) } }) },
    '@monkeyai/protocol': { BROWSER_ANNOTATION_LIMITS: {} },
    './annotation-runtime': {}, './annotation-surface': {}, './annotation-properties': {}, './annotation-markers': {},
    './annotations': { captureBrowserAnnotation: () => assert.fail('复制画面不能进入创建批注的流程') },
  }
  const module = { exports: {} }
  new Function('require','exports','module',code)(id => id in dependencies ? dependencies[id] : require(id),module.exports,module)
  const owner = { isDestroyed: () => false, webContents: { getZoomFactor: () => 1 } }, scope = { accountId: 'account', sessionId: 'session', tabId: 'main' }
  const session = new module.exports.BrowserAnnotationSession(owner,scope,{ capturePage: () => capture ? capture(image) : Promise.resolve(image) },() => assert.fail('不得保存新批注'),event => events.push(event),() => {},() => 'zh-CN')
  Object.assign(session,{ active: true, toolbar: { show: async (_bounds,state) => states.push(state) } })
  session.toolbarBounds = () => ({})
  const current = session.current = { text: '未保存的文字', number: 2, capture: { id: 'fixed' }, properties: { changes: [{ key: 'color' }] } }
  const record = { annotation: { items: [{ number: 1 }] } }
  session.records.set('saved',record)
  return { session, image, png, writes, events, states, scope, current, record }
}
test('相机复制真实图片，保留文字、属性和已有批注，不创建或发送附件', async () => {
  const f = fixture()
  await f.session.toolbarAction({ type: 'capture' })
  assert.deepEqual(f.writes,[f.png])
  assert.deepEqual(f.events,[{ ...f.scope, type: 'captured' }])
  assert.equal(f.session.current,f.current)
  assert.equal(f.session.current.text,'未保存的文字')
  assert.equal(f.session.records.get('saved'),f.record)
  assert.equal(f.session.generation,0)
  assert.equal(f.states[0].busy,true)
  assert.equal(f.states.at(-1).busy,false)
  assert.ok(f.states.some(state => state.notice?.key === 'copied'))
})
test('异步剪贴板完成之前不显示成功，重复点击不重复采集', async () => {
  let release, started
  const writing = new Promise(resolve => { started = resolve })
  const f = fixture({ write: () => new Promise(resolve => { release = resolve; started() }) })
  const copying = f.session.toolbarAction({ type: 'capture' })
  await writing
  assert.deepEqual(f.events,[])
  assert.equal(f.states.some(state => state.notice),false,'写入完成前不得提前提示成功')
  await f.session.toolbarAction({ type: 'capture' })
  assert.equal(f.writes.length,1)
  release(); await copying
  assert.equal(f.events[0].type,'captured')
  assert.ok(f.states.some(state => state.notice?.key === 'copied'))
})
test('还未选中批注时也能复制画面', async () => {
  const f = fixture()
  f.session.current = undefined
  await f.session.toolbarAction({ type: 'capture' })
  assert.deepEqual(f.writes,[f.png])
  assert.equal(f.events[0].type,'captured')
})
for (const [label,options] of [
  ['空截图',{ capture: async () => ({ isEmpty: () => true }) }],
  ['截图异常',{ capture: async () => { throw new Error('capture failed') } }],
  ['同步写入异常',{ write: () => { throw new Error('write failed') } }],
  ['异步写入异常',{ write: async () => { throw new Error('write failed') } }],
]) test(label+'不显示成功且恢复按钮', async () => {
  const f = fixture(options)
  await assert.rejects(f.session.toolbarAction({ type: 'capture' }),/annotation_clipboard_failed/)
  assert.deepEqual(f.events,[])
  assert.equal(f.states.some(state => state.notice),false)
  assert.equal(f.session.capturing,false)
  assert.equal(f.states.at(-1).busy,false)
  assert.equal(f.session.current,f.current)
})
test('页面已隐藏时迟到的截图不覆盖剪贴板', async () => {
  let release, started
  const capturing = new Promise(resolve => { started = resolve })
  const f = fixture({ capture: image => new Promise(resolve => { release = () => resolve(image); started() }) })
  const copying = f.session.toolbarAction({ type: 'capture' })
  await capturing
  f.session.visible = false
  release(); await copying
  assert.deepEqual(f.writes,[])
  assert.deepEqual(f.events,[])
})

/**
 * [INPUT]: 真实缩放控制器、设备偏好替身与两代 Electron 共有的 WebContents 接口。
 * [OUTPUT]: 验证默认比例、跨工作台和预览同步、导航恢复及监听回收。
 * [POS]: 全局显示缩放的宿主回归；真实内核另由 ui-scale-smoke 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/ui-scale.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture(saved = {}) {
  let prefs = saved
  const listeners = new Set()
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id === './prefs' ? {
    readPrefs: () => prefs,
    onPrefsChanged: listener => { listeners.add(listener); return () => listeners.delete(listener) },
  } : require(id), module.exports, module)
  const page = () => Object.assign(new EventEmitter(), {
    factor: 1, closed: false, calls: [],
    isDestroyed() { return this.closed },
    getZoomFactor() { return this.factor },
    setZoomFactor(value) { this.factor = value; this.calls.push(value) },
  })
  return { ...module.exports, page, listeners, update(patch) { prefs = { ...prefs, ...patch }; for (const listener of listeners) listener(prefs, patch) } }
}

test('new installations and invalid saved values preserve the original 100% size', () => {
  for (const value of [undefined, null, '90', 0, 84, 96, 125, NaN, Infinity]) {
    const f = fixture({ uiScale: value }), page = f.page()
    f.followUiScale(page)
    assert.equal(page.factor, 1)
    assert.deepEqual(page.calls, [])
  }
})

test('all six scales restore and update workbenches and embedded views without touching export windows', () => {
  const f = fixture({ uiScale: 85 }), workbench = f.page(), remote = f.page(), preview = f.page(), exporter = f.page()
  for (const page of [workbench, remote, preview]) { f.followUiScale(page); assert.equal(page.factor, .85) }
  for (const scale of [90, 95, 100, 110, 120, 85]) {
    f.update({ uiScale: scale })
    for (const page of [workbench, remote, preview]) assert.equal(page.factor, scale / 100)
    assert.equal(exporter.factor, 1)
  }
  const newWindow = f.page(); f.followUiScale(newWindow)
  assert.equal(newWindow.factor, .85)
})

test('navigation restores the current preference, unrelated preferences do not reset page zoom', () => {
  const f = fixture({ uiScale: 95 }), page = f.page()
  f.followUiScale(page)
  page.factor = 1
  f.update({ theme: 'dark' })
  assert.equal(page.factor, 1)
  page.emit('did-navigate')
  assert.equal(page.factor, .95)
  f.update({ uiScale: 110 })
  page.factor = 1
  page.emit('did-navigate')
  assert.equal(page.factor, 1.1)
})

test('registration is idempotent and destroyed pages release their preference and navigation listeners', () => {
  const f = fixture(), page = f.page()
  f.followUiScale(page); f.followUiScale(page)
  assert.equal(f.listeners.size, 1)
  assert.equal(page.listenerCount('did-navigate'), 1)
  page.closed = true; page.emit('destroyed')
  assert.equal(f.listeners.size, 0)
  assert.equal(page.listenerCount('did-navigate'), 0)
  f.update({ uiScale: 85 })
  assert.deepEqual(page.calls, [])
})

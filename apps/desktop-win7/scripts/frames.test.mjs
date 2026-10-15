/**
 * [INPUT]: 依赖 frame 适配源码、共享 session 与 WebContents 事件替身。
 * [OUTPUT]: 验证规则合并、默认拒绝、Office 白名单与销毁后的回收。
 * [POS]: Electron 22 导航边界；未知页面身份采用全部现存规则的交集。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url), ts = require('typescript')

test('同一 session 合并各视图规则，未知 frame 身份不绕过保护', () => {
  let listener, registrations = 0
  const isolated = { webRequest: { onBeforeRequest(value) { listener = value; registrations++ } } }
  const destroyed = new Map()
  const contents = new Map([1, 2, 3].map(id => [id, { session: isolated, once(_event, callback) { destroyed.set(id, callback) } }]))
  const code = ts.transpileModule(readFileSync(new URL('../src/adapters/frames.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const policy = {}
  new Function('exports', ts.transpileModule(readFileSync(new URL('../../desktop/src/platform/frame-navigation.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(policy)
  const exports = {}
  new Function('require', 'exports', code)(name => name === 'electron' ? { webContents: { fromId: id => contents.get(id) } } : policy, exports)
  exports.protectFrames(1)
  exports.protectFrames(2, () => false)
  exports.protectFrames(3, url => new URL(url).origin === 'http://127.0.0.1:4321')
  assert.equal(registrations, 1)
  const blocked = (id, url, resourceType = 'subFrame') => { let result; listener({ webContentsId: id, url, resourceType }, value => { result = value.cancel === true }); return result }
  assert.equal(blocked(1, 'about:srcdoc'), false)
  assert.equal(blocked(1, 'https://example.com'), true)
  assert.equal(blocked(2, 'http://127.0.0.1:4321/a'), true)
  assert.equal(blocked(3, 'http://127.0.0.1:4321/a'), false)
  assert.equal(blocked(3, 'http://127.0.0.1:4322/a'), true)
  for (const id of [undefined, 0, -1]) assert.equal(blocked(id, 'http://127.0.0.1:4321/a'), true)
  assert.equal(blocked(2, 'https://example.com', 'image'), false)
  assert.equal(blocked(2, 'https://example.com', 'mainFrame'), false)
  destroyed.get(2)()
  assert.equal(blocked(2, 'https://example.com'), false)
  assert.equal(blocked(1, 'https://example.com'), true)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 托盘菜单文案按 prefs 的 locale 取中英两套；主进程没有 i18n 库，这里核对映射与语言解析。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

const { resolveLocale } = loadModule(join(desktop, 'locale.ts'))
const { trayMenuTemplate } = loadModule(join(desktop, 'tray-menu.ts'), { './locale': { resolveLocale } })

test('locale resolution prefers the saved preference and falls back to the system language', () => {
  assert.equal(resolveLocale('zh-CN', 'en-US'), 'zh-CN')
  assert.equal(resolveLocale('en-US', 'zh-CN'), 'en-US')
  assert.equal(resolveLocale(undefined, 'zh-Hans-CN'), 'zh-CN')
  assert.equal(resolveLocale('', 'zh'), 'zh-CN')
  assert.equal(resolveLocale(undefined, 'fr-FR'), 'en-US')
  assert.equal(resolveLocale(42, 'ja'), 'en-US')
})

test('tray menu labels follow the locale and keep the same actions', () => {
  const calls = []
  const actions = { show: () => calls.push('show'), quit: () => calls.push('quit') }
  const zh = trayMenuTemplate('zh-CN', actions)
  const en = trayMenuTemplate('en-US', actions)
  assert.deepEqual(zh.map((item) => item.label ?? item.type), ['显示 MonkeyAI', 'separator', '退出'])
  assert.deepEqual(en.map((item) => item.label ?? item.type), ['Show MonkeyAI', 'separator', 'Quit'])
  zh[0].click()
  en[2].click()
  assert.deepEqual(calls, ['show', 'quit'])
})

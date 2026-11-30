/**
 * [INPUT]: 依赖原生菜单与启动恢复文案的纯数据模块。
 * [OUTPUT]: 验证十语下载百分数、语言选择、更新入口和安全存储指引动作；安装复检期间不提供重复操作。
 * [POS]: 原生托盘的行为回归；不启动 Electron 窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 托盘菜单按设备偏好切换语言；主进程没有 i18n 库，这里核对映射与语言解析。

const require = createRequire(import.meta.url)
const { DESKTOP_LOCALES } = require('@monkeyai/host-bridge')
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

const { resolveLocale, productName } = loadModule(join(desktop, 'locale.ts'))
const { trayMenuTemplate, trayUpdateItem } = loadModule(join(desktop, 'tray-menu.ts'), { './locale': { resolveLocale } })
const { webPayloadDialog } = loadModule(join(desktop, 'web-payload.ts'), { './locale': { resolveLocale } })

const actions = () => {
  const calls = []
  return { calls, actions: Object.fromEntries(['show', 'quit', 'checkUpdate', 'downloadUpdate', 'installUpdate'].map(name => [name, () => calls.push(name)])) }
}

test('locale resolution prefers the saved preference and falls back to the system language', () => {
  assert.equal(resolveLocale('zh-CN', 'en-US'), 'zh-CN')
  assert.equal(resolveLocale('en-US', 'zh-CN'), 'en-US')
  assert.equal(resolveLocale(undefined, 'zh-Hans-CN'), 'zh-CN')
  assert.equal(resolveLocale('', 'zh'), 'zh-CN')
  assert.equal(resolveLocale(undefined, 'fr-FR'), 'fr-FR')
  assert.equal(resolveLocale(42, 'ja'), 'ja-JP')
})

test('tray menu labels follow the locale and keep the same actions', () => {
  const { calls, actions: handlers } = actions()
  const zh = trayMenuTemplate('zh-CN', handlers)
  const en = trayMenuTemplate('en-US', handlers)
  assert.deepEqual(zh.map((item) => item.label ?? item.type), ['显示百智办公', 'separator', '退出'])
  assert.deepEqual(en.map((item) => item.label ?? item.type), ['Show MonkeyAI', 'separator', 'Quit'])
  zh[0].click()
  en[2].click()
  assert.deepEqual(calls, ['show', 'quit'])
})

test('tray downloads show the device locale percentage from start to finish', () => {
  const { actions: handlers } = actions()
  for (const { value: locale } of DESKTOP_LOCALES) {
    for (const percent of [0, 41.6, 100]) {
      const item = trayUpdateItem(locale, handlers, { state: 'downloading', progress: { percent } })
      const label = (percent / 100).toLocaleString(locale, { style: 'percent' })
      assert.ok(item.label.includes(label), item.label)
      assert.equal(item.enabled, false)
    }
  }
})

test('secure storage help appears only when the host supplies the action and remains available without updates', () => {
  const { calls, actions: handlers } = actions()
  handlers.secureStorageHelp = () => calls.push('secureStorageHelp')
  for (const [locale, label] of [['zh-CN', '安全存储设置…'], ['en-US', 'Secure Storage Settings…']]) {
    const menu = trayMenuTemplate(locale, handlers)
    const help = menu.find(item => item.label === label)
    assert.ok(help)
    help.click()
  }
  assert.deepEqual(calls, ['secureStorageHelp', 'secureStorageHelp'])
})

// 渲染进程挂掉（前端产物损坏白屏）时托盘是唯一的更新入口，每个状态都必须给出下一步动作。
test('the tray exposes the whole update flow without the renderer', () => {
  const { calls, actions: handlers } = actions()
  const item = (status) => trayUpdateItem('zh-CN', handlers, status)
  assert.deepEqual(item({ state: 'idle' }), { label: '检查更新…', click: handlers.checkUpdate })
  assert.equal(item({ state: 'checking' }).label, '正在检查更新…')
  assert.equal(item({ state: 'checking' }).enabled, false)
  assert.equal(item({ state: 'available', version: '26.917.4', canDownload: true }).label, '下载更新 26.917.4')
  assert.equal(item({ state: 'downloading', progress: { percent: 41.6 } }).label, '正在下载更新 42%')
  assert.equal(item({ state: 'downloading' }).enabled, false)
  assert.equal(item({ state: 'downloaded', version: '26.917.4' }).label, '重启并安装 26.917.4')
  assert.equal(item({ state: 'installing' }).enabled, false)
  for (const state of ['checking', 'downloaded', 'available', 'error']) {
    assert.deepEqual(item({ state, version: '26.917.4', installPending: true }), { label: '正在安装更新…', enabled: false })
  }
  assert.equal(item({ state: 'error', message: 'network' }).label, '检查更新…')
  item({ state: 'idle' }).click()
  item({ state: 'available', version: '26.917.4', canDownload: true }).click()
  item({ state: 'downloaded', version: '26.917.4' }).click()
  assert.deepEqual(calls, ['checkUpdate', 'downloadUpdate', 'installUpdate'])
  assert.equal(trayUpdateItem('en-US', handlers, { state: 'downloaded', version: '26.917.4' }).label, 'Restart and Install 26.917.4')
})

test('the update entry stays out of the menu when updating cannot work, and skipped versions fall back to checking', () => {
  const { actions: handlers } = actions()
  for (const state of ['unsupported', 'unconfigured']) {
    assert.equal(trayUpdateItem('zh-CN', handlers, { state }), null)
    assert.deepEqual(trayMenuTemplate('zh-CN', handlers, { state }).map((item) => item.label ?? item.type), ['显示百智办公', 'separator', '退出'])
  }
  assert.equal(trayUpdateItem('zh-CN', handlers, undefined), null)
  // 跳过或稍后提醒的版本 canDownload 为 false，不能给出一个点了就报错的下载项
  assert.equal(trayUpdateItem('zh-CN', handlers, { state: 'available', version: '26.917.4', canDownload: false }).label, '检查更新…')
  assert.equal(trayUpdateItem('zh-CN', handlers, { state: 'downloaded' }).label, '检查更新…')
  const menu = trayMenuTemplate('zh-CN', handlers, { state: 'idle' })
  assert.deepEqual(menu.map((item) => item.label ?? item.type), ['显示百智办公', 'separator', '检查更新…', 'separator', '退出'])
})

test('the blank-window dialog always allows reloading and offers only usable update actions', () => {
  const recoverable = webPayloadDialog('zh-CN', true)
  assert.deepEqual(recoverable.buttons, ['重新加载', '检查更新', '退出'])
  assert.equal(recoverable.retryIndex, 0)
  assert.equal(recoverable.updateIndex, 1)
  assert.equal(recoverable.cancelId, 2)
  assert.match(recoverable.detail, /托盘/)
  const terminal = webPayloadDialog('zh-CN', false)
  assert.deepEqual(terminal.buttons, ['重新加载', '退出'])
  assert.equal(terminal.retryIndex, 0)
  assert.equal(terminal.updateIndex, -1, '没有可用的更新通道时，不能给一个点了没反应的按钮')
  assert.equal(terminal.cancelId, 1)
  assert.match(terminal.detail, /重新下载/)
  assert.deepEqual(webPayloadDialog('en-US', true).buttons, ['Reload', 'Check for Updates', 'Quit'])
  assert.equal(webPayloadDialog('en-US', false).updateIndex, -1)
})

test('产品名按文案语言取：中文叫百智办公，英文叫 MonkeyAI；繁体系统也归中文', () => {
  assert.equal(productName('zh-CN'), '百智办公')
  assert.equal(productName('en-US'), 'MonkeyAI')
  assert.equal(productName(resolveLocale(undefined, 'zh-TW')), '百智办公')
  assert.equal(productName(resolveLocale('en-US', 'zh-CN')), 'MonkeyAI')
})

test('鸿蒙不自己放退出项：系统托盘会追加一个', () => {
  const { actions: handlers } = actions()
  const menu = trayMenuTemplate('zh-CN', handlers, undefined, false)
  assert.deepEqual(menu.map((item) => item.label ?? item.type), ['显示百智办公'])
  // 其他平台保持原样
  assert.deepEqual(trayMenuTemplate('zh-CN', handlers, undefined, true).map((item) => item.label ?? item.type), ['显示百智办公', 'separator', '退出'])
})

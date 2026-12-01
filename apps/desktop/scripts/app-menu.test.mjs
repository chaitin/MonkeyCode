/**
 * [INPUT]: 依赖 app-menu 与 locale 源码、Electron 替身。
 * [OUTPUT]: 验证应用菜单结构、原生 role、全选先交焦点页面限定范围、未处理时才原生全选、缩放快捷键写入设备偏好、语言装配和官网回调。
 * [POS]: 核对桌面菜单十语映射和平台结构，防止 Electron 按系统语言补回未标注的角色。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

const built = []
const opened = []
let prefs = {}
const electron = { Menu: { buildFromTemplate: template => ({ template }), setApplicationMenu: menu => built.push(menu.template) }, shell: { openExternal: async url => { opened.push(url) } }, webContents: { getFocusedWebContents: () => null } }
const { applicationMenuTemplate, applyApplicationMenu, selectAllTarget } = loadModule(join(desktop, 'app-menu.ts'), { electron, './locale': loadModule(join(desktop, 'locale.ts')), './prefs': { readPrefs: () => prefs, writePrefsPatch: patch => { prefs = { ...prefs, ...patch } } } })

test('zoom shortcuts use the shared settings steps, persist globally and reset to 100%', () => {
  prefs = {}
  const menu = applicationMenuTemplate('zh-CN', 'win32').find(item => item.role === 'viewMenu').submenu
  const invoke = accelerator => menu.find(item => item.accelerator === accelerator).click()
  for (const scale of [95, 90, 85, 85]) { invoke('CommandOrControl+-'); assert.equal(prefs.uiScale, scale) }
  for (const scale of [90, 95, 100, 110, 120, 120]) { invoke('CommandOrControl+Plus'); assert.equal(prefs.uiScale, scale) }
  invoke('CommandOrControl+0')
  assert.equal(prefs.uiScale, 100)
})

const labels = items => items.map(item => item.label ?? item.type)

test('macOS 应用菜单：结构和 role 与 Electron 默认一致，带产品名的项按语言换文案', () => {
  const zh = applicationMenuTemplate('zh-CN', 'darwin')
  assert.equal(zh[0].label, '百智办公')
  assert.deepEqual(zh.map(item => item.role), ['appMenu', 'fileMenu', 'editMenu', 'viewMenu', 'windowMenu', 'help'])
  assert.deepEqual(labels(zh[0].submenu), ['关于百智办公', 'separator', '服务', 'separator', '隐藏百智办公', '隐藏其他', '显示全部', 'separator', '退出百智办公'])
  assert.deepEqual(zh[0].submenu.filter(item => item.role).map(item => item.role), ['about', 'services', 'hide', 'hideOthers', 'unhide', 'quit'], 'role 不动，Cmd+Q 和系统行为照旧')
  // Help 换掉 Electron 官网链接，改为产品官网；系统的搜索框由 role 自带
  assert.deepEqual(labels(zh.at(-1).submenu), ['百智办公官网'])
  assert.equal(typeof zh.at(-1).submenu[0].click, 'function', '官网入口必须可点击')

  const en = applicationMenuTemplate('en-US', 'darwin')
  assert.equal(en[0].label, 'MonkeyAI')
  assert.deepEqual(labels(en[0].submenu), ['About MonkeyAI', 'separator', 'Services', 'separator', 'Hide MonkeyAI', 'Hide Others', 'Show All', 'separator', 'Quit MonkeyAI'])
  assert.deepEqual(labels(en.at(-1).submenu), ['MonkeyAI Website'])
})

test('Windows / Linux 只要带快捷键的那几组 role，没有应用菜单和 Help', () => {
  for (const platform of ['win32', 'linux']) {
    assert.deepEqual(applicationMenuTemplate('zh-CN', platform).map(item => item.role), ['fileMenu', 'editMenu', 'viewMenu', 'windowMenu'], platform)
  }
})

test('十语菜单明确命名每个动作，文件和窗口保留各平台原生行为', () => {
  const { DESKTOP_LOCALES } = require('@monkeyai/protocol/desktop-locale')
  const expected = {
    'zh-CN': ['文件', '撤销'], 'en-US': ['File', 'Undo'], 'zh-TW': ['檔案', '還原'],
    'ja-JP': ['ファイル', '取り消す'], 'ko-KR': ['파일', '실행 취소'], 'es-419': ['Archivo', 'Deshacer'],
    'fr-FR': ['Fichier', 'Annuler'], 'de-DE': ['Datei', 'Rückgängig'], 'ru-RU': ['Файл', 'Отменить'], ar: ['ملف', 'تراجع'],
  }
  const checkLabels = items => {
    for (const item of items) {
      if (item.type === 'separator') continue
      assert.ok(item.label?.trim(), item.role)
      if (item.submenu) checkLabels(item.submenu)
    }
  }
  for (const { value } of DESKTOP_LOCALES) {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const menu = applicationMenuTemplate(value, platform)
      checkLabels(menu)
      const file = menu.find(item => item.role === 'fileMenu')
      const edit = menu.find(item => item.role === 'editMenu')
      const window = menu.find(item => item.role === 'windowMenu')
      const view = menu.find(item => item.role === 'viewMenu')
      const zoomOut = view.submenu.find(item => item.accelerator === 'CommandOrControl+-')
      const minimize = window.submenu.find(item => item.role === 'minimize')
      assert.notEqual(zoomOut.label, minimize.label, value + ' 界面缩小与窗口最小化应能区分')
      assert.deepEqual([file.label, edit.submenu.find(item => item.role === 'undo').label], expected[value])
      assert.deepEqual(file.submenu.map(item => item.role), [platform === 'darwin' ? 'close' : 'quit'])
      assert.deepEqual(window.submenu.filter(item => item.role).map(item => item.role),
        ['minimize', 'zoom', platform === 'darwin' ? 'front' : 'close'])
    }
  }
})

test('定制版不生成 Help 官网菜单', () => {
  const custom = loadModule(join(desktop, 'app-menu.ts'), {
    electron,
    './locale': { productName: () => '国事通 2.0', oemBrand: () => ({ id: 'government' }) },
    './prefs': { readPrefs: () => ({}), writePrefsPatch: () => {} },
  })
  assert.deepEqual(
    custom.applicationMenuTemplate('zh-CN', 'darwin').map(item => item.role),
    ['appMenu', 'fileMenu', 'editMenu', 'viewMenu', 'windowMenu'],
  )
})

test('全选走当前焦点页面，不退回主窗口把对话一起选中', async () => {
  const calls = []
  const preview = { executeJavaScript: async () => false, selectAll() { calls.push('preview') }, isDestroyed: () => false }
  const host = { selectAll() { calls.push('host') }, isDestroyed: () => false }
  assert.equal(selectAllTarget(preview, host), preview)
  assert.equal(selectAllTarget(null, host), host)
  assert.equal(selectAllTarget({ isDestroyed: () => true }, host), host)
  const item = applicationMenuTemplate('zh-CN', 'darwin').find(entry => entry.role === 'editMenu').submenu.find(entry => entry.accelerator === 'CommandOrControl+A')
  assert.equal(item.role, undefined, '不能再用默认 role，否则全选固定打到主窗口')
  assert.equal(item.label, '全选')
  electron.webContents.getFocusedWebContents = () => preview
  item.click(null, { webContents: host })
  await Promise.resolve()
  assert.deepEqual(calls, ['preview'])
  electron.webContents.getFocusedWebContents = () => null
})

test('正文已处理时不再原生全选，页面关闭或执行失败不重放', async () => {
  const item = applicationMenuTemplate('zh-CN', 'darwin').find(entry => entry.role === 'editMenu').submenu.find(entry => entry.accelerator === 'CommandOrControl+A')
  const calls = []
  for (const mode of ['handled', 'native', 'closed', 'failed']) {
    const target = {
      isDestroyed: () => mode === 'closed',
      executeJavaScript: async code => {
        assert.match(code, /monkeyai:select-all/)
        if (mode === 'failed') throw new Error('页面已导航')
        return mode === 'handled'
      },
      selectAll() { calls.push(mode) },
    }
    item.click(null, { webContents: target })
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.deepEqual(calls, ['native'])
})

test('官网菜单使用 shell 打开带 Help 来源的产品官网', () => {
  for (const locale of ['zh-CN', 'en-US']) {
    applicationMenuTemplate(locale, 'darwin').at(-1).submenu[0].click()
  }
  assert.deepEqual(opened, Array(2).fill('https://work.baizhi.cloud/?utm_source=monkeyai-desktop&utm_medium=app&utm_content=help-menu'))
})

test('装配时按当前语言和当前平台建菜单', () => {
  applyApplicationMenu('zh-CN')
  assert.equal(built.length, 1)
  // Help 里的官网项带 click 回调。deepStrictEqual 比较函数时要求引用相等，两次独立构造必然不等，
  // 比对当前平台的菜单结构和回调类型。
  const plain = items => JSON.parse(JSON.stringify(items, (_key, value) => typeof value === 'function' ? '[function]' : value))
  assert.deepEqual(plain(built[0]), plain(applicationMenuTemplate('zh-CN', process.platform)))
})

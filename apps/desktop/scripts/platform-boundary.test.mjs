/**
 * [INPUT]: 依赖 TypeScript 符号解析、桌面源码与平台安装接口。
 * [OUTPUT]: 验证平台调用边界、安装顺序，以及两版工作台预览的归属、移动和回收；
 *           现代平台在 Windows 上默认用自带 ConPTY 并可回退，被主进程 fork 出来的实例不装配平台直接退出，深链等正常启动不受影响。
 * [POS]: 平台边界门禁；通过真实类型区分 NativeView 与 Electron 原生视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { loadPlatformModule } from './modern-platform-fixture.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = resolve(fileURLToPath(new URL('..', import.meta.url))).replaceAll('\\', '/')
const config = ts.readConfigFile(desktop + '/tsconfig.json', ts.sys.readFile)
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, desktop)
const fixture = desktop + '/src/main/__platform-boundary.ts'
const source = `
import { WebContentsView as View, net as network, protocol, webUtils } from 'electron'
import type { BrowserWindow } from 'electron'
import type { NativeView } from '../platform'
declare const owner: BrowserWindow
declare const wrapped: NativeView
const view = new View()
owner.contentView.addChildView(view)
owner.contentView.removeChildView(view)
owner.webContents.mainFrame.isDestroyed()
view.setVisible(true)
view.webContents.navigationHistory.goBack()
view.webContents.on('will-frame-navigate', () => {})
protocol.handle('x', () => new Response())
network.fetch('https://example.com')
const { fetch: aliasedFetch } = network
network['fetch']('https://example.com')
webUtils.getPathForFile({} as File)
wrapped.setVisible(true)
`
const compilerHost = ts.createCompilerHost(parsed.options)
const getSourceFile = compilerHost.getSourceFile.bind(compilerHost)
compilerHost.getSourceFile = (file, ...args) => file === fixture ? ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true) : getSourceFile(file, ...args)
const program = ts.createProgram([...parsed.fileNames, fixture], parsed.options, compilerHost)
const checker = program.getTypeChecker()
const always = new Set(['WebContentsView', 'contentView', 'addChildView', 'removeChildView', 'setVisible', 'navigationHistory', 'getPathForFile'])

function violations(file) {
  const found = new Set()
  function visit(node) {
    if (ts.isStringLiteralLike(node) && node.text === 'will-frame-navigate') found.add(node.text)
    let symbol = checker.getSymbolAtLocation(node)
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    if (symbol?.declarations?.some(decl => /[/\\]electron[/\\]electron\.d\.ts$/.test(decl.getSourceFile().fileName))) {
      const name = symbol.getName()
      if (always.has(name)) found.add(name)
      if (name === 'isDestroyed' && symbol.declarations.some(decl => decl.parent.name?.getText() === 'WebFrameMain')) found.add('WebFrameMain.isDestroyed')
      if (name === 'fetch' || name === 'handle') {
        for (const decl of symbol.declarations) {
          let parent = decl.parent
          while (parent && !ts.isSourceFile(parent)) {
            if ((name === 'fetch' ? ['net', 'Net', 'Session'] : ['Protocol']).includes(parent.name?.getText())) found.add(name === 'fetch' ? 'net.fetch' : 'protocol.handle')
            parent = parent.parent
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return [...found].sort()
}

test('main 与 preload 只能经平台调用版本敏感 API', () => {
  const found = program.getSourceFiles().filter(file => file.fileName !== fixture && /[/\\]src[/\\](main|preload)[/\\]/.test(file.fileName))
    .flatMap(file => violations(file).map(api => `${file.fileName}: ${api}`))
  assert.deepEqual(found, [])
})

test('门禁识别别名、解构与下标访问，允许 NativeView 的同名方法', () => {
  assert.deepEqual(violations(program.getSourceFile(fixture)), [...always, 'will-frame-navigate', 'net.fetch', 'protocol.handle', 'WebFrameMain.isDestroyed'].sort())
})

test('现代入口先安装平台，未安装和重复安装均报错', () => {
  const registry = loadPlatformModule('index')
  assert.throws(() => registry.desktopPlatform(), /not been installed/)
  const platform = {}
  const entry = ts.transpileModule(readFileSync(new URL('../src/main-entry.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  let businessLoaded = false
  new Function('require', 'exports', entry)(id => {
    if (id === './platform/install-modern') return loadPlatformModule('install-modern', { './index': registry, './modern': { modernPlatform: platform }, '@monkeyai/design-provider?modulePath': 'design-fixture' })
    assert.equal(id, './main/index')
    assert.deepEqual(registry.desktopPlatform(), { ...platform, designProviderEntry: 'design-fixture' })
    businessLoaded = true
  }, {})
  assert.equal(businessLoaded, true)
  assert.throws(() => registry.installDesktopPlatform(platform), /already installed/)
})

for (const backend of ['modern', 'legacy']) test(`${backend} 工作台按逻辑身份挂载预览，隐藏和移动保留页面，释放回收全部视图`, () => {
  const windows = new Map(), pages = []
  class View {
    children = []; visible = true
    addChildView(view) { this.children.push(view); view.parent = this }
    removeChildView(view) { this.children = this.children.filter(value => value !== view); view.parent = null }
    setBounds(bounds) { this.bounds = bounds }
    setVisible(visible) { this.visible = visible }
    setBorderRadius() {}
  }
  class Page extends View {
    constructor(options) {
      super(); this.preferences = options.webPreferences; pages.push(this)
      const contents = this.webContents = { dead: false, isDestroyed: () => contents.dead, close: () => { contents.dead = true }, destroy: () => { contents.dead = true } }
    }
  }
  const window = id => {
    const owner = { id, contentView: new View(), dead: false, isDestroyed() { return this.dead },
      addBrowserView(view) { this.contentView.addChildView(view) }, removeBrowserView(view) { this.contentView.removeChildView(view) } }
    windows.set(id, owner); return owner
  }
  const electron = { View, WebContentsView: Page, BrowserView: Page, BrowserWindow: { fromId: id => windows.get(id) } }
  let platform
  if (backend === 'modern') platform = loadPlatformModule('modern', { electron, './frame-navigation': {} }).modernPlatform
  else {
    const source = readFileSync(new URL('../../desktop-win7/src/adapters/platform.ts', import.meta.url), 'utf8')
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const exports = {}
    new Function('require', 'exports', code)(id => id === 'electron' ? electron : id === '../features' ? { features: {} } : {}, exports)
    platform = exports.platform
  }
  const main = window(1), popup = window(2)
  const workbench = platform.createWorkbench(-2, main.id, { partition: 'persist:device-a', preload: '/trusted/preload.js' })
  const preview = platform.createView(-2, 'preview', { detachWhenHidden: true })
  preview.setBounds({ x: 100, y: 50, width: 200, height: 150 })
  preview.setVisible(true)
  const visible = page => { for (let node = page; node; node = node.parent) { if (!node.visible) return false; if (node === main.contentView || node === popup.contentView) return true } return false }
  assert.equal(visible(pages[1]), false, 'a hidden workbench cannot expose a newly loaded preview')
  workbench.setVisible(true)
  assert.equal(visible(pages[0]), true)
  assert.equal(visible(pages[1]), true)
  assert.equal(workbench.webContents, pages[0].webContents)
  assert.equal(pages[0].preferences.partition, 'persist:device-a')
  workbench.setVisible(false)
  preview.setVisible(true)
  assert.equal(visible(pages[1]), false)
  workbench.move(popup.id)
  workbench.setVisible(true)
  assert.equal(main.contentView.children.length, 0)
  assert.equal(visible(pages[1]), true)
  assert.deepEqual(pages[1].bounds, { x: 100, y: 50, width: 200, height: 150 })
  assert.equal(pages.length, 2, 'moving a workbench does not recreate its pages')
  workbench.dispose()
  workbench.dispose()
  assert.ok(pages.every(page => page.webContents.dead))
  assert.equal(popup.contentView.children.length, 0)
  assert.throws(() => platform.createView(-2, 'orphan'), /owner no longer exists/)
})

/** 临时换掉 process 的平台与环境变量，载入模块后还原 */
function withProcess({ platform, env = {} }, run) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  const saved = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]))
  Object.defineProperty(process, 'platform', { ...descriptor, value: platform })
  for (const [name, value] of Object.entries(env)) value === undefined ? delete process.env[name] : process.env[name] = value
  try { return run() } finally {
    Object.defineProperty(process, 'platform', descriptor)
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : process.env[name] = value
  }
}

test('现代平台在 Windows 上默认用 node-pty 自带的 ConPTY，MONKEYAI_CONPTY_DLL=0 时退回系统 ConPTY', () => {
  const load = () => loadPlatformModule('modern', { electron: {}, './frame-navigation': loadPlatformModule('frame-navigation') }).modernPlatform
  assert.deepEqual(withProcess({ platform: 'win32', env: { MONKEYAI_CONPTY_DLL: undefined } }, load).terminalOptions, { useConptyDll: true })
  assert.equal(withProcess({ platform: 'win32', env: { MONKEYAI_CONPTY_DLL: '0' } }, load).terminalOptions, undefined)
  assert.equal(withProcess({ platform: 'darwin', env: { MONKEYAI_CONPTY_DLL: undefined } }, load).terminalOptions, undefined)
})

test('被主进程 fork 出来的实例（带 IPC 通道和 ELECTRON_RUN_AS_NODE）不安装平台、不求值业务，直接退出；深链等正常启动不受影响', t => {
  const exits = []
  t.mock.method(process, 'exit', code => { exits.push(code); throw new Error('exited') })
  const load = registry => loadPlatformModule('install-modern', { './index': registry, './modern': { modernPlatform: {} }, '@monkeyai/design-provider?modulePath': 'design-fixture' })
  // Electron 44 关闭 RunAsNode 后实测：fork 出来的实例是完整的主进程，带着 process.send 与 ELECTRON_RUN_AS_NODE=1
  const { forkedChild } = load(loadPlatformModule('index'))
  assert.equal(forkedChild({ ELECTRON_RUN_AS_NODE: '1' }, () => {}), true)
  assert.equal(forkedChild({}, () => {}), false, '只有 IPC 通道：别的程序带 IPC 启动的正常实例')
  assert.equal(forkedChild({ ELECTRON_RUN_AS_NODE: '1' }, undefined), false, '只有环境变量：用户全局设了它')
  const env = process.env.ELECTRON_RUN_AS_NODE
  const send = Object.getOwnPropertyDescriptor(process, 'send')
  const argv = process.argv
  try {
    process.env.ELECTRON_RUN_AS_NODE = '1'
    Object.defineProperty(process, 'send', { value: () => true, configurable: true, writable: true })
    process.argv = [argv[0], 'C:\\Program Files\\MonkeyAI\\resources\\app.asar.unpacked\\node_modules\\node-pty\\lib\\conpty_console_list_agent', '1234']
    const forked = loadPlatformModule('index')
    assert.throws(() => load(forked), /exited/)
    assert.throws(() => forked.desktopPlatform(), /not been installed/)
    assert.deepEqual(exits, [0])
  } finally {
    if (env === undefined) delete process.env.ELECTRON_RUN_AS_NODE
    else process.env.ELECTRON_RUN_AS_NODE = env
    if (send) Object.defineProperty(process, 'send', send)
    else delete process.send
    process.argv = argv
  }
  // 以这个名字结尾的深链没有 IPC 通道：照常安装
  const registry = loadPlatformModule('index')
  process.argv = [argv[0], 'monkeyai://open/conpty_console_list_agent']
  try {
    load(registry)
  } finally {
    process.argv = argv
  }
  assert.equal(registry.desktopPlatform().designProviderEntry, 'design-fixture')
  assert.deepEqual(exits, [0])
})
